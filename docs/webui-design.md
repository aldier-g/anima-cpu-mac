# WebUI design contract

Use the CSS `--ui-*` sizing variables rather than independent per-screen values. Retain desktop density while providing adequate touch controls and visible keyboard focus.

| Role | Desktop (fine pointer) | Phone / coarse pointer |
| --- | --- | --- |
| Body / supporting text | 13.5px / 12px | 15px / 13px |
| Inputs | existing desktop sizing | at least 16px to avoid unintended iOS zoom |
| Primary controls | 32px by default | 44px minimum; wrap instead of clipping |
| Icons | 18px default | 20px default, 22px primary toolbar |
| Spacing | 4 / 8 / 12 / 16px | same scale |

- Tags: dock only at 1500px+ viewport width, with a 440–500px tag column and 168px category rail; smaller windows use the overlay. Keep category labels and badges on one line.
- Generator: aspect pictograms align in a fixed-height track; labels align independently. Narrow widths wrap ratios; the width/height swap and seed controls keep independent touch targets.
- Gallery: use displayed entries for layout, stable row height, clipped but visible controls only, and selected outlines painted in front of the artwork. In grouping mode, selection expands to eligible individual images; no action silently acts on unseen stack members. Keep selection cancel visible. Respect reduced motion and protect against accidental clicks during reflow.
- Home and Viewer: share thumbnail geometry and grouping controls. Stack count and operation label sit outside the artwork. The front thumbnail has the same size regardless of group size. Preserve selection, scroll and zoom across explicit navigation; don't guess older ancestry. Keep progress independent of the currently viewed image.
- Viewer: controls stay within the viewport; intermediate previews correlate with the submitted operation and completed results update the filmstrip. Keep the previous decoded image visible until the next is ready and bound the image cache. Comparison pan and zoom are synchronized in image coordinates.
- Settings: fixed dialog shell, compact tab navigation, independently scrolling body. Secondary inline help buttons open actual accessible, light-dismiss popovers. Modal popovers belong to the interactive dialog. Use safe-area variables and allow native user zoom.
- Floating Tags, History, Presets and Engine: match opener toggle, open-state indication, 44px explicit close, Escape and input-safe outside dismissal. Consume only the outside gesture, including touch range drags; never swallow the next deliberate press or keyboard activation. Keep modal inertness and a scrollable Engine body.
- Glass material: restrict the 87% opaque surface and 8px backdrop blur to those floating panels and Settings. Use shared glass surface/field/hover/selected tokens; do not lower the opacity of text, focus or primary/destructive actions. Keep the dock and native option backgrounds opaque and restore opaque surfaces for reduced transparency or unsupported CSS.
- Safety: permanent deletion has explicit confirmation, path validation and index/thumbnail cleanup. Waiting-list cancel must never stop running work. Only report 4× progress from actual tile output and completion after save.
- Personal data: runtime settings, tags, generated pictures, models, credentials and history are not source files. Use artificial fixtures for screenshots/tests, never personal data.

Validation: run the Python WebUI tests and Node tests for tags, lineage, gallery layout and shortcut guards. For UI checks use synthetic pictures and browser viewport/touch emulation at narrow phone, tablet/landscape and desktop widths. Chromium emulation is not proof of real iPhone Safari, native keyboard layout or touch feel. Real model inference is not required for visual layout tests.
