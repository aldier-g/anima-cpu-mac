// The prompt field: suggestions while typing (Japanese or English), Ctrl+Up/Down for emphasis.
import { h, effect, t, clamp, lang } from './core.js';
import { loadTags, suggest, japanese, tags } from './tags.js';

const BREAKS = /[,\n{}|()<>]/;

export function promptBox({ value, placeholder, label, small = false }) {
  const area = h('textarea.prompt', {
    placeholder: () => t(placeholder), 'aria-label': () => t(label), rows: small ? 2 : 4, spellcheck: false, autocomplete: 'off',
    autocapitalize: 'off', class: small ? 'prompt small' : 'prompt',
  });
  const sized = CSS.supports('field-sizing', 'content');
  effect(() => { if (area.value !== value.v) { area.value = value.v; fit(); } });
  function fit() {
    if (sized) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight + 2, innerHeight * 0.45)}px`;
  }

  let list = null;
  let items = [];
  let at = 0;
  let moved = false;
  const close = () => { list?.remove(); list = null; items = []; };

  function token() {
    const end = area.selectionStart;
    if (end !== area.selectionEnd) return null;
    const before = area.value.slice(0, end);
    let start = before.length;
    while (start > 0 && !BREAKS.test(before[start - 1])) start--;
    while (before[start] === ' ') start++;
    return { start, end, text: before.slice(start) };
  }
  function put(start, end, text) { // through the browser's own editing, so that Ctrl+Z works
    area.focus();
    area.setSelectionRange(start, end);
    if (!document.execCommand('insertText', false, text)) area.setRangeText(text, start, end, 'end');
    value.v = area.value;
    fit();
  }
  function accept(i) {
    const k = token();
    const item = items[i];
    if (!k || !item) return close();
    const rest = area.value.slice(k.end);
    const cut = rest.match(/^[^,\n{}|()<>]*/)[0].length;
    const end = k.end + (rest.slice(0, cut).trim() ? 0 : cut);
    let tag = item.tag;
    if (tag.includes(',')) {
      const existing = words(area.value.slice(0, k.start) + ',' + area.value.slice(end));
      tag = words(tag).filter((part) => !existing.includes(part)).join(', ');
    }
    const insert = tag && tag + (/^\s*[,|})]/.test(rest) ? '' : ', ');
    const next = area.value.slice(0, k.start) + insert + area.value.slice(end);
    const replaced = replaceSignature(next, tag);
    if (replaced === next) put(k.start, end, insert);
    else put(0, area.value.length, replaced);
    return close();
  }
  async function offer() {
    const k = token();
    if (!k || !k.text || (!japanese(k.text) && k.text.length < 2)) return close();
    await loadTags();
    items = suggest(k.text);
    if (!items.length || (items.length === 1 && items[0].tag === k.text.toLowerCase())) return close();
    at = 0;
    moved = japanese(k.text);
    show(k.start);
    return null;
  }
  function show(index) {
    if (!list) document.body.append(list = h('div.suggest', { role: 'listbox', onmousedown: (e) => e.preventDefault() }));
    list.replaceChildren(...items.map((item, i) => h('button', { role: 'option', type: 'button', class: i === at ? 'on' : '', 'aria-selected': i === at ? 'true' : 'false', onclick: () => accept(i) },
      h('b', item.tag), h('span', !item.ja.length ? t('よく使う言葉') : lang === 'ja' ? item.ja[0] : ''))));
    const p = caret(area, index);
    list.style.left = `${clamp(p.x, 8, innerWidth - list.offsetWidth - 8)}px`;
    list.style.top = `${p.y + 6 + list.offsetHeight > innerHeight ? p.y - p.line - list.offsetHeight - 4 : p.y + 6}px`;
  }

  area.addEventListener('input', () => { value.v = area.value; fit(); offer(); });
  area.addEventListener('blur', () => setTimeout(close, 120));
  area.addEventListener('scroll', close, { passive: true });
  area.addEventListener('click', close);
  area.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      close();
      emphasize(e.key === 'ArrowUp' ? 0.1 : -0.1);
      return;
    }
    if (!list) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      at = (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      moved = true;
      [...list.children].forEach((b, i) => { b.className = i === at ? 'on' : ''; });
    } else if (e.key === 'Tab' || (e.key === 'Enter' && moved && !e.ctrlKey && !e.metaKey)) {
      e.preventDefault();
      accept(at);
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });

  function emphasize(by) {
    let { selectionStart: a, selectionEnd: b } = area;
    const text = area.value;
    if (a === b) {
      while (a > 0 && !/[,\n]/.test(text[a - 1])) a--;
      while (b < text.length && !/[,\n]/.test(text[b])) b++;
    }
    while (text[a] === ' ' && a < b) a++;
    while (text[b - 1] === ' ' && b > a) b--;
    if (a === b) return;
    let part = text.slice(a, b);
    let weight = 1;
    const m = part.match(/^\((.*):([\d.]+)\)$/s);
    if (m) { part = m[1]; weight = Number(m[2]); }
    weight = clamp(Math.round((weight + by) * 10) / 10, 0.1, 2);
    const next = weight === 1 ? part : `(${part}:${weight})`;
    put(a, b, next);
    area.setSelectionRange(a, a + next.length);
  }
  setTimeout(fit);
  return Object.assign(area, { insertTag: (tag) => toggleTag(value, tag) });
}

// where a character is on the screen: a copy of the field, up to that character
let mirror = null;
function caret(area, index) {
  mirror ||= document.body.appendChild(h('div.mirror', { 'aria-hidden': 'true' }));
  const s = getComputedStyle(area);
  for (const k of ['font', 'letterSpacing', 'padding', 'border', 'lineHeight', 'boxSizing']) mirror.style[k] = s[k];
  mirror.style.width = `${area.offsetWidth}px`;
  const mark = h('span', '\u200b');
  mirror.replaceChildren(area.value.slice(0, index), mark);
  const box = area.getBoundingClientRect();
  return { x: box.left + mark.offsetLeft, y: box.top + mark.offsetTop - area.scrollTop + mark.offsetHeight, line: mark.offsetHeight };
}

// --- tags in a prompt ---
function word(raw) {
  let tag = raw.trim().toLowerCase();
  // Strip emphasis, preserving dictionary suffixes such as "watercolor (medium)".
  while (tag.startsWith('(') && tag.endsWith(')')) tag = tag.slice(1, -1).replace(/:[\d.]+$/, '').trim();
  return tag;
}
export const words = (text) => text.split(/[,\n]/).map(word).filter(Boolean);
export const hasTag = (list, tag) => words(tag).every((part) => list.includes(part));
export function toggleTag(value, tag) {
  const text = value.peek();
  const list = words(text);
  const parts = new Set(words(tag));
  if (!parts.size) return;
  const missing = [...parts].filter((part) => !list.includes(part));
  if (missing.length) {
    const base = (parts.size === 1 ? replaceSignature(text, missing[0]) : text).replace(/[\s,]+$/, '');
    value.v = [base, ...missing].filter(Boolean).join(', ');
    return;
  }
  // Keep shared words while another complete set is still selected.
  if (parts.size > 1) {
    for (const item of tags.list) {
      if (item.tag !== tag && item.group.endsWith('束') && hasTag(list, item.tag)) {
        for (const part of words(item.tag)) parts.delete(part);
      }
    }
  }
  value.v = withoutTags(text, parts);
}

// Only replace a signature belonging to a complete character set.
const SIGNATURE = new Set(['wavy hair', 'crown braid', 'hime cut', 'high ponytail', 'twin buns', 'medium hair']);
const HAIRSTYLE = new Set([
  ...SIGNATURE, 'long hair', 'very long hair', 'short hair', 'straight hair', 'curly hair', 'drill hair', 'messy hair',
  'bob cut', 'wolf cut', 'ponytail', 'side ponytail', 'twintails', 'low twintails', 'braid', 'twin braids', 'single braid',
  'french braid', 'hair bun', 'double bun', 'half updo', 'updo', 'undercut', 'afro', 'mohawk',
]);
function replaceSignature(text, tag) {
  if (!HAIRSTYLE.has(tag)) return text;
  const list = words(text);
  const remove = new Set();
  for (const item of tags.groups.find((g) => g.name === 'キャラセット')?.list || []) {
    if (!hasTag(list, item.tag)) continue;
    for (const part of words(item.tag)) {
      if (part !== tag && SIGNATURE.has(part)) remove.add(part);
    }
  }
  return remove.size ? withoutTags(text, remove) : text;
}

function withoutTags(text, parts) {
  return text.split('\n').flatMap((line) => {
    const kept = line.split(',').filter((w) => !parts.has(word(w))).join(',');
    if (kept === line) return [line];
    return /[^,\s]/.test(kept) ? [kept.trimStart()] : [];
  }).join('\n');
}
