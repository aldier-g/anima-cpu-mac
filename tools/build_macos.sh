#!/usr/bin/env bash
# Build the pinned Anima engine for Apple Silicon (no global install).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${ANIMA_HOME:-$HOME/anima}"
CACHE="${ANIMA_BUILD_ROOT:-$HOME/Library/Caches/anima-cpu-macos}"
CMAKE="${CMAKE_BIN:-cmake}"
JOBS="${ANIMA_BUILD_JOBS:-2}"
SD_COMMIT=c449be7456c99cf9799ea38de7a3931758d34505
GGML_COMMIT=5db9ef67837ac4595b7d1470ef8070bf6c69b0f3
WEBP_COMMIT=0c9546f7efc61eac7f79ae115c3f99c91c21c443
SD_REPO="${ANIMA_SD_REPO:-https://github.com/sepiablue-ai/stable-diffusion.cpp.git}"
GGML_REPO="${ANIMA_GGML_REPO:-https://github.com/leejet/ggml.git}"
WEBP_REPO="${ANIMA_WEBP_REPO:-https://github.com/webmproject/libwebp.git}"
fail() { printf 'build_macos: %s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)" = Darwin && "$(uname -m)" = arm64 ]] || fail "requires Apple Silicon macOS"
command -v git >/dev/null || fail "git is required"
command -v "$CMAKE" >/dev/null || fail "CMake is required; set CMAKE_BIN to its executable path if needed"
xcrun --find clang++ >/dev/null 2>&1 || fail "install Xcode Command Line Tools first"
[[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || fail "ANIMA_BUILD_JOBS must be a positive integer"
mkdir -p "$CACHE" "$DEST"
WORK="$(mktemp -d "$CACHE/build.XXXXXX")"
printf 'Build directory: %s\n' "$WORK" >&2
fetch() {
  git init -q "$1"
  git -C "$1" fetch -q --depth 1 "$2" "$3"
  git -C "$1" -c advice.detachedHead=false checkout -q --detach "$3"
  [[ "$(git -C "$1" rev-parse HEAD)" == "$3" ]] || fail "unexpected source revision"
}
fetch "$WORK/src" "$SD_REPO" "$SD_COMMIT"
[[ "$(git -C "$WORK/src" ls-tree HEAD ggml | awk '{print $3}')" == "$GGML_COMMIT" ]] || fail "unexpected ggml revision"
fetch "$WORK/src/ggml" "$GGML_REPO" "$GGML_COMMIT"
[[ "$(git -C "$WORK/src" ls-tree HEAD thirdparty/libwebp | awk '{print $3}')" == "$WEBP_COMMIT" ]] || fail "unexpected libwebp revision"
fetch "$WORK/src/thirdparty/libwebp" "$WEBP_REPO" "$WEBP_COMMIT"
for patch in anima_lowmem tae_skip_frames modulate_simd; do git -C "$WORK/src" apply "$ROOT/patches/$patch.patch"; done
git -C "$WORK/src/ggml" apply "$ROOT/patches/ggml_attention.patch"
for patch in snapref_cache tae_bands trim_text; do git -C "$WORK/src" apply "$ROOT/patches/$patch.patch"; done
git -C "$WORK/src/ggml" apply "$ROOT/patches/ggml_cpu_opt.patch"
git -C "$WORK/src/ggml" apply "$ROOT/patches/macos-metal-wide-mm.patch"
git -C "$WORK/src/ggml" apply "$ROOT/patches/macos-metal-wide-tail.patch"
git -C "$WORK/src/ggml" apply "$ROOT/patches/macos-metal-fa-q16.patch"
git -C "$WORK/src/ggml" apply "$ROOT/patches/macos-metal-auto-profile.patch"
git -C "$WORK/src" apply "$ROOT/patches/macos-metal.patch"
git -C "$WORK/src" apply "$ROOT/patches/macos-metal-tae-bands.patch"
git -C "$WORK/src" apply "$ROOT/patches/macos-metal-phase-mmap.patch"
git -C "$WORK/src" apply "$ROOT/patches/macos-metal-esrgan-bands.patch"
git -C "$WORK/src" apply "$ROOT/patches/macos-metal-tae-hires.patch"
git -C "$WORK/src" apply "$ROOT/patches/macos-metal-tae-stem-once.patch"
"$CMAKE" -S "$WORK/src" -B "$WORK/build" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES=arm64 -DSD_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON \
  -DSD_OPENSSL=OFF -DSD_SERVER_BUILD_FRONTEND=OFF -DSD_WEBP=ON -DSD_USE_SYSTEM_WEBP=OFF -DSD_WEBM=OFF \
  -DSD_BUILD_PCH=OFF -DGGML_OPENMP=OFF -DGGML_LLAMAFILE=ON \
  -DBUILD_SHARED_LIBS=OFF > "$WORK/cmake.log" 2>&1 || { tail -n 30 "$WORK/cmake.log" >&2; fail "configure failed"; }
"$CMAKE" --build "$WORK/build" --target sd-cli sd-server -j "$JOBS" > "$WORK/build.log" 2>&1 || { tail -n 30 "$WORK/build.log" >&2; fail "build failed"; }
NEW="$(mktemp -d "$DEST/.bin-lowmem.XXXXXX")"
for b in sd-cli sd-server; do cp "$WORK/build/bin/$b" "$NEW/$b"; done
"$NEW/sd-cli" --version >/dev/null 2>&1 || fail "sd-cli failed to start"
"$NEW/sd-server" --version >/dev/null 2>&1 || fail "sd-server failed to start"
cp "$WORK/src/LICENSE" "$NEW/LICENSE"
cp "$WORK/src/LICENSE-SnapRef" "$NEW/LICENSE-SnapRef"
cp "$WORK/src/ggml/LICENSE" "$NEW/ggml-LICENSE"
cp "$WORK/src/thirdparty/libwebp/COPYING" "$NEW/libwebp-COPYING"
cp "$WORK/src/thirdparty/libwebp/PATENTS" "$NEW/libwebp-PATENTS"
printf '%s\n' "$SD_COMMIT" > "$NEW/.source-revision"
# v1.3 WebUI uses this marker to detect a newly installed engine.
printf 'mac-metal-%s-%s\n' "${SD_COMMIT:0:12}" "$(date +%Y%m%d%H%M%S)" > "$NEW/.sd-tag"
# Swap only the built engines; never remove models or generated media. Keep a rollback copy.
BACKUP=""
if [[ -e "$DEST/bin-lowmem" ]]; then
  BACKUP="$DEST/bin-lowmem.backup.$(date +%Y%m%d-%H%M%S).$$"
  mv "$DEST/bin-lowmem" "$BACKUP"
fi
if ! mv "$NEW" "$DEST/bin-lowmem"; then
  [[ -z "$BACKUP" ]] || mv "$BACKUP" "$DEST/bin-lowmem"
  fail "could not install binaries"
fi
printf 'Built native Apple Silicon binaries: %s/bin-lowmem\n' "$DEST"
[[ -z "$BACKUP" ]] || printf 'Previous binaries: %s\n' "$BACKUP"
