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
  let composing = false;                   // an IME is converting: its own window is open at the caret
  let turn = 0;                            // closing also calls off an offer still waiting for the dictionary
  const close = () => { turn++; if (list) { follow(false); list.remove(); } list = null; items = []; };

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
    put(k.start, end, tag && tag + (/^\s*[,|})]/.test(rest) ? '' : ', '));
    if (item.tag.includes(',')) remember(value, words(tag));
    return close();
  }
  async function offer() {
    if (composing) return close();
    const k = token();
    if (!k || !k.text || (!japanese(k.text) && k.text.length < 2)) return close();
    const mine = ++turn;
    await loadTags();
    if (mine !== turn) return null;
    items = suggest(k.text);
    if (!items.length || (items.length === 1 && items[0].tag === k.text.toLowerCase())) return close();
    at = 0;
    moved = japanese(k.text);
    show(k.start, japanese(k.text));
    return null;
  }
  function show(index, above) { // above the line for Japanese: IME windows open below it
    if (!list) document.body.append(list = h('div.suggest', { role: 'listbox', onmousedown: (e) => e.preventDefault() }));
    list.replaceChildren(...items.map((item, i) => h('button', { role: 'option', type: 'button', class: i === at ? 'on' : '', 'aria-selected': i === at ? 'true' : 'false', onclick: () => accept(i) },
      h('b', item.tag), h('span', !item.ja.length ? t('よく使う言葉') : lang === 'ja' ? item.ja[0] : ''))));
    list.style.maxHeight = list.style.width = '';
    if (phone()) {
      tall = list.offsetHeight;
      list.scrollTop = 0;
      follow(true);
      makeRoom();
      return dock();
    }
    follow(false);
    const p = caret(area, index);
    list.style.left = `${clamp(p.x, 8, innerWidth - list.offsetWidth - 8)}px`;
    const over = p.y - p.line - list.offsetHeight - 4;
    list.style.top = `${(above && over >= 8) || p.y + 6 + list.offsetHeight > innerHeight ? over : p.y + 6}px`;
    return undefined;
  }

  // On a phone the list lies right below the field, or, without room there, right above the keyboard.
  let tall = 0;                            // the height of the whole list, before it is cut to the room there is
  const phone = () => matchMedia('(max-width: 860px)').matches;
  function seen() {                        // the part of the page that the keyboard leaves free
    const v = window.visualViewport;
    return v ? { top: v.offsetTop, bottom: v.offsetTop + v.height, left: v.offsetLeft, width: v.width } : { top: 0, bottom: innerHeight, left: 0, width: innerWidth };
  }
  function makeRoom() {                    // scroll the form up, as far as the line being written stays in sight
    const see = seen();
    const short = area.getBoundingClientRect().bottom + 6 + Math.min(tall, 180) - (see.bottom - 8);
    const p = caret(area, area.selectionStart);
    const by = Math.min(short, p.y - p.line - see.top - 56); // 56: the bar at the top
    if (by > 0) area.closest('.drawing')?.scrollBy({ top: by, behavior: 'instant' });
  }
  function dock() {
    if (!list) return;
    if (!phone()) return close();
    const see = seen();
    const box = area.getBoundingClientRect();
    const end = see.bottom - 8;
    let top = Math.max(box.bottom + 6, see.top + 8);
    if (end - top < Math.min(tall, 120)) { // above the keyboard, and below the line being written where it can be
      const line = caret(area, area.selectionStart).y + 6;
      top = end - Math.min(tall, Math.max(end - line, 88));
    }
    const width = Math.min(box.width, see.width - 16);
    list.style.width = `${width}px`;
    list.style.left = `${clamp(box.left, see.left + 8, see.left + see.width - width - 8)}px`;
    list.style.top = `${top}px`;
    list.style.maxHeight = `${end - top}px`;
  }
  const scrolled = (e) => { if (e.target !== list) dock(); };
  function follow(on) {                    // the keyboard opens and closes, the page scrolls: the list goes along
    const act = on ? 'addEventListener' : 'removeEventListener';
    window.visualViewport?.[act]('resize', dock);
    window.visualViewport?.[act]('scroll', dock);
    window[act]('resize', dock);
    document[act]('scroll', scrolled, true);
  }

  area.addEventListener('input', () => { value.v = area.value; fit(); offer(); });
  area.addEventListener('compositionstart', () => { composing = true; close(); });
  area.addEventListener('compositionend', () => { composing = false; value.v = area.value; fit(); offer(); });
  area.addEventListener('blur', () => setTimeout(close, 120));
  area.addEventListener('scroll', () => { if (!phone()) close(); }, { passive: true }); // on a phone the list goes along (dock)
  area.addEventListener('click', close);
  area.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 229: Safari sends the confirming Enter after compositionend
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
// The prompt as it is written, cut at its commas: a list of pieces for each line. What a pair of brackets
// holds together, "(a, b:1.2)", is one piece; a bracket without its partner, or in a face like ":(", is only a character.
const PARTNER = { ')': '(', ']': '[', '}': '{' };
function pieces(text) {
  const open = [];
  const ends = new Map();                  // where a bracket opens: where it closes
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (text[i - 1] === ':') continue;
    else if ('([{'.includes(c)) open.push(i);
    else if (PARTNER[c]) {
      const k = open.findLastIndex((at) => text[at] === PARTNER[c]);
      if (k >= 0) { ends.set(open[k], i); open.length = k; }
    }
  }
  const lines = [[]];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (ends.has(i)) i = ends.get(i);
    else if (text[i] === '\\') i++;
    else if (text[i] === ',' || text[i] === '\n') {
      lines.at(-1).push(text.slice(start, i));
      if (text[i] === '\n') lines.push([]);
      start = i + 1;
    }
  }
  lines.at(-1).push(text.slice(start));
  return lines;
}
const joined = (lines) => lines.map((line) => line.join(',')).join('\n');

function word(raw) {
  const whole = raw.trim().toLowerCase();
  let tag = whole;
  // Strip emphasis, preserving dictionary suffixes such as "watercolor (medium)".
  while (tag.startsWith('(') && tag.endsWith(')')) tag = tag.slice(1, -1).replace(/:[\d.]+$/, '').trim();
  return /[,\n]/.test(tag) ? whole : tag;  // several words under one emphasis keep their brackets
}
export const words = (text) => pieces(text).flat().map(word).filter(Boolean);
export const hasTag = (list, tag) => words(tag).every((part) => list.includes(part));

// The words that a set, not the user, put into a prompt. One that was edited, weighted, repeated
// or taken out since belongs to the user from then on, also when it is written again.
const SIGNATURE = ['wavy hair', 'crown braid', 'hime cut', 'high ponytail', 'twin buns', 'medium hair'];
const HAIR = /ponytail|twin ?tails|short hair|bob|braid|bun|hime cut|straight hair|curly|wavy hair|afro|mohawk/;
const bySets = new WeakMap();              // the signal of a prompt: a Set of words
function forget(value) {
  const mine = bySets.get(value);
  for (const w of mine || []) if (written(value.peek(), w) !== w) mine.delete(w);
  return mine || new Set();
}
function remember(value, added) {
  if (!added.length) return;
  if (!bySets.has(value)) {
    bySets.set(value, new Set());
    effect(() => { value.v; forget(value); });
  }
  for (const w of added) bySets.get(value).add(w);
}

export function toggleTag(value, tag) {
  const text = value.peek();
  const list = words(text);
  const parts = new Set(words(tag));
  if (!parts.size) return;
  const mine = forget(value);
  const missing = [...parts].filter((part) => !list.includes(part));
  if (missing.length) {
    // A chosen hairstyle replaces the signature hairstyle of a set, never one the user wrote.
    let base = text.replace(/[\s,]+$/, '');
    if (parts.size === 1 && HAIR.test(missing[0])) base = without(base, new Set(SIGNATURE.filter((w) => mine.has(w)))).replace(/[\s,]+$/, '');
    value.v = [base, ...missing].filter(Boolean).join(', ');
    if (parts.size > 1) remember(value, missing);
    return;
  }
  // Keep shared words while another complete set is still selected. A set is an entry of several words;
  // one that lies wholly inside this set was not necessarily chosen, and goes with it.
  if (parts.size > 1) {
    const whole = new Set(parts);
    for (const item of tags.list) {
      const other = words(item.tag);
      if (other.length > 1 && other.some((part) => !whole.has(part)) && hasTag(list, item.tag)) {
        for (const part of other) parts.delete(part);
      }
    }
    // Only what sets added goes, the user's own words stay. Where no set added any of it
    // (all written by hand, or the page was loaded anew) the whole set goes. Shared words count here, too:
    // they may be all that was added, and then nothing goes yet.
    if ([...whole].some((part) => mine.has(part))) {
      value.v = without(text, new Set([...parts].filter((part) => mine.has(part))));
      return;
    }
  }
  value.v = without(text, parts);
}
// The text without some words; everything else stays as it was written.
export function without(text, parts) {
  return pieces(text).flatMap((line) => {
    const rest = line.filter((w) => !parts.has(word(w)));
    const kept = rest.join(',');
    if (rest.length === line.length) return [kept];
    return /[^,\s]/.test(kept) ? [kept.trimStart()] : [];
  }).join('\n');
}
// A word as it stands in the text, emphasis and capitals included; and the way back: behind another word, or in front.
export const written = (text, tag) => pieces(text).flat().filter((w) => word(w) === tag).map((w) => w.trim()).join(', ');
export function putBack(text, raw, after) {
  const lines = pieces(text);
  for (const line of lines) {
    const i = after ? line.findLastIndex((w) => word(w) === after) : -1;
    if (i >= 0) { line.splice(i + 1, 0, ` ${raw}`); return joined(lines); }
  }
  if (lines[0].every((w) => !w.trim())) lines[0] = [raw];
  else lines[0].splice(0, 1, raw, ` ${lines[0][0].trimStart()}`);
  return joined(lines);
}
