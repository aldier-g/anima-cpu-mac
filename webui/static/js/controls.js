// Controls used all over the page. Each follows a signal and writes to it.
import { h, effect, icon, t, clamp, signal, onClose } from './core.js';

export const button = (name, text, onclick, extra = {}) => h('button', { type: 'button', title: extra.title ?? '', ...extra, onclick, class: extra.class || 'btn' }, name && icon(name, extra.size), text);
export const iconButton = (name, title, onclick, extra = {}) => h('button', { type: 'button', class: 'ib', 'aria-label': title, title, ...extra, onclick }, icon(name));

export function segmented(value, options, { label, onpick } = {}) {
  const pick = (v) => (onpick ? onpick(v) : (value.v = v));
  return h('div.seg', { role: 'radiogroup', 'aria-label': label || '' }, options.map(([v, text, title]) => h('button', {
    type: 'button', role: 'radio', title: title || '', 'aria-checked': () => (value.v === v ? 'true' : 'false'), onclick: () => pick(v),
  }, text)));
}

export function slider(value, { min, max, step = 1, label, digits, onset, auto }) { // auto: [value, its name]
  const places = digits ?? (step < 1 ? String(step).split('.')[1].length : 0);
  const round = (x) => Number(clamp(Math.round(x / step) * step, min, max).toFixed(4));
  const show = (v) => (auto && v === auto[0] ? auto[1] : v.toFixed(places));
  const write = (x) => { if (!Number.isNaN(x)) { value.v = round(x); onset?.(value.peek()); } };
  const range = h('input', { type: 'range', min, max, step, 'aria-label': label || '', oninput: () => write(Number(range.value)),
    onwheel: (e) => { if (document.activeElement === range) { e.preventDefault(); write(value.peek() - Math.sign(e.deltaY) * step); } } });
  const number = h('input.num', { type: 'text', inputMode: 'decimal', 'aria-label': label || '',
    onfocus: () => number.select(), onchange: () => { write(parseFloat(number.value)); number.value = show(value.peek()); },
    onkeydown: (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); write(value.peek() + (e.key === 'ArrowUp' ? step : -step) * (e.shiftKey ? 10 : 1)); }
      if (e.key === 'Enter') number.blur();
    } });
  effect(() => {
    const v = value.v;
    range.value = v;
    range.style.setProperty('--p', `${clamp((v - min) / (max - min), 0, 1) * 100}%`);
    if (document.activeElement !== number || Number(number.value) !== v) number.value = show(v);
  });
  return h('div.slider', range, number);
}

export const toggle = (value, label) => h('button.switch', { type: 'button', role: 'switch', 'aria-label': label || '', 'aria-checked': () => (value.v ? 'true' : 'false'), onclick: () => { value.v = !value.peek(); } }, h('i'));

export function select(value, options, label) {
  const el = h('select', { 'aria-label': label || '', onchange: () => { value.v = options.find(([v]) => String(v) === el.value)[0]; } },
    options.map(([v, text]) => h('option', { value: String(v) }, text)));
  effect(() => { el.value = String(value.v); });
  return h('div.select', el, icon('chevron', 16));
}

export function textField(value, { label, placeholder = '', onset } = {}) {
  const el = h('input.text', { type: 'text', 'aria-label': label || '', placeholder, onchange: () => { value.v = el.value.trim(); onset?.(value.peek()); } });
  effect(() => { el.value = value.v; });
  return el;
}

// Titles alone do not open on touch screens. Use a real button and the same
// native light-dismiss popover as menus, hosted inside the active modal.
let activeHint = null, nextHintId = 0;
export function closeHint() {
  const active = activeHint;
  if (!active) return;
  activeHint = null;
  active.button.setAttribute('aria-expanded', 'false');
  active.button.removeAttribute('aria-controls');
  active.cleanup();
  if (active.popup.el.matches(':popover-open')) active.popup.close();
}
export function hintButton(text) {
  let pressedOpen = false;
  const id = 'hint-' + ++nextHintId;
  const el = h('button.hint', {type:'button', title:text, 'aria-label':text, 'aria-expanded':'false',
    onpointerdown:()=>{pressedOpen=activeHint?.button===el&&activeHint.popup.el.matches(':popover-open');},
    onpointercancel:()=>{pressedOpen=false;},
    onclick:e=>{
      const toggleOff=activeHint?.button===el&&activeHint.popup.el.matches(':popover-open');
      if ((e.detail>0&&pressedOpen)||toggleOff) { pressedOpen=false;closeHint();return; }
      pressedOpen=false;closeHint();
      const content=h('div.hint-content',{id,role:'note'},text);
      let current;
      const popup=popover(el,content,{cls:'hint-pop',safe:true,onclose:()=>{
        current?.cleanup();
        if(activeHint===current){activeHint=null;el.setAttribute('aria-expanded','false');el.removeAttribute('aria-controls');}
      }});
      const observer=new MutationObserver(()=>{if(!el.isConnected&&activeHint===current)closeHint();});
      const scrolled=e=>{if(e.target!==popup.el&&!popup.el.contains(e.target)&&activeHint===current)closeHint();};
      const resized=()=>{if(activeHint===current)closeHint();};
      const cleanup=()=>{observer.disconnect();document.removeEventListener('scroll',scrolled,true);window.removeEventListener('resize',resized);};
      current={button:el,popup,cleanup};activeHint=current;
      observer.observe(document.body,{childList:true,subtree:true});
      document.addEventListener('scroll',scrolled,true);window.addEventListener('resize',resized);
      el.setAttribute('aria-expanded','true');el.setAttribute('aria-controls',id);
    },
    onkeydown:e=>{if(e.key==='Enter'||e.key===' ')e.stopPropagation();if(e.key==='Escape'&&activeHint?.button===el){e.preventDefault();e.stopPropagation();closeHint();}}},h('span',{'aria-hidden':'true'},'?'));
  return el;
}
// a line of settings: a dot marks what differs from the standard, and puts it back
export function row(label, control, { hint, changed, reset, wide } = {}) {
  return h('div', { class: wide ? 'row wide' : 'row' },
    h('div.row-label', h('span', { title: hint || '' }, label),
      hint && hintButton(hint),
      changed && (() => (changed() ? h('button.dot', { type: 'button', title: t('標準に戻す'), 'aria-label': t('標準に戻す'), onclick: reset }) : null))),
    control);
}

// On touch browsers the native light-dismiss may close at pointerup and
// retarget the synthetic click to the form below. Swallow only that gesture,
// not a new deliberate press, keyboard activation, or a dock interaction.
let outsidePress = null;
document.addEventListener('pointerdown', (e) => {
  outsidePress = null;
  const el = document.querySelector('.tagpop:popover-open,.histpop:popover-open,.presetpop:popover-open,.meterpop:popover-open');
  if (!el?.matches(':popover-open')) return;
  const r = el.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
    outsidePress = { id:e.pointerId, x:e.clientX, y:e.clientY, el };
    // Old engines can target the underlying control directly instead of the
    // top-layer backdrop. Prevent focus/range/select default actions too.
    if (!el.contains(e.target)) { e.preventDefault();e.stopImmediatePropagation(); }
  }
}, true);
// Touch range controls may update on touchstart even when pointerdown was
// canceled. Cancel that same outside touch gesture before its native action.
document.addEventListener('touchstart', (e) => {
  const p=outsidePress,t=e.changedTouches[0];
  if (p&&t&&Math.abs(t.clientX-p.x)<=16&&Math.abs(t.clientY-p.y)<=16) {
    p.touch=true;e.preventDefault();e.stopImmediatePropagation();
  }
}, {capture:true,passive:false});
document.addEventListener('touchmove', (e) => {
  if (outsidePress?.touch) {e.preventDefault();e.stopImmediatePropagation();}
}, {capture:true,passive:false});
document.addEventListener('touchend', (e) => {
  if (outsidePress?.touch) {e.preventDefault();e.stopImmediatePropagation();}
}, {capture:true,passive:false});
document.addEventListener('mousedown', (e) => {
  if (!outsidePress) return;
  if (Math.abs(e.clientX-outsidePress.x)<=16 && Math.abs(e.clientY-outsidePress.y)<=16) {
    e.preventDefault();e.stopImmediatePropagation();
  }
}, true);
document.addEventListener('pointermove', (e) => {
  if (outsidePress?.id===e.pointerId && !outsidePress.el.contains(e.target)) {
    e.preventDefault();e.stopImmediatePropagation();
  }
}, true);
document.addEventListener('pointerup', (e) => {
  const p=outsidePress;
  if (!p || p.id!==e.pointerId) return;
  if(p.el.matches(':popover-open')) {
    const r=p.el.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) p.el.hidePopover();
  }
  e.preventDefault();e.stopImmediatePropagation();
}, true);
document.addEventListener('mouseup', e=> {
  if(outsidePress){e.preventDefault();e.stopImmediatePropagation();}
},true);
document.addEventListener('pointercancel', (e) => { if (outsidePress?.id === e.pointerId) outsidePress = null; }, true);
document.addEventListener('click', (e) => {
  if (!outsidePress || e.detail === 0) return;
  outsidePress = null;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

// a panel beside the thing that opens it; the browser closes it on Esc and on clicks elsewhere
export function popover(anchor, content, { side = 'below', align = 'start', cls = '', onclose, safe = false } = {}) {
  const el = h('div', { class: `pop ${cls}`, popover: 'auto' }, content);
  const end = onClose();
  // A modal makes body siblings inert even when their popovers are visible on top.
  // Keep a popup invoked from a modal within that dialog's interactive subtree.
  const host = anchor.closest?.('dialog[open]') || document.body;
  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    host.removeEventListener('close', finish);
    el.remove(); end(); onclose?.();
  };
  host.append(el);
  if (host !== document.body) host.addEventListener('close', finish, { once: true });
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed') finish(); });
  el.showPopover();
  const place = () => {
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const tall = el.offsetHeight;
    let x = side === 'right' ? a.right + 10 : align === 'end' ? a.right - w : a.left;
    let y = side === 'right' ? a.top + 14 : side === 'above' ? a.top - tall - 8 : a.bottom + 8;
    const css=safe?getComputedStyle(document.documentElement):null;
    const inset=side=>8+(parseFloat(css?.getPropertyValue('--safe-'+side))||0);
    const left=inset('left'),right=innerWidth-inset('right'),top=inset('top'),bottom=innerHeight-inset('bottom');
    if (side === 'below' && y + tall > bottom && a.top - tall - 8 > top) y = a.top - tall - 8;
    x = clamp(x, left, Math.max(left, right - w));
    y = clamp(y, top, Math.max(top, bottom - tall));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  };
  place();
  return { el, place, close: () => { if (el.isConnected) el.hidePopover(); } };
}

export function menu(anchor, items, options) {
  const p = popover(anchor, h('div.menu', { role: 'menu' }, items.filter(Boolean).map((i) => (i === '-' ? h('hr')
    : h('button', { type: 'button', role: 'menuitem', class: i.danger ? 'danger' : '', disabled: !!i.disabled, onclick: () => { p.close(); i.act(); } }, i.icon ? icon(i.icon) : h('span.gap'), h('span', i.text), i.key && h('kbd', i.key))))), options);
  p.el.querySelector('button')?.focus({ focusVisible: false });
  p.el.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...p.el.querySelectorAll('button:not(:disabled)')];
    all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  });
  return p;
}

export function dialog(title, content, { cls = '', onclose, foot } = {}) {
  const el = h('dialog', { class: `dlg ${cls}`, 'aria-label': title, onclick: (e) => { if (e.target === el) el.close(); } },
    h('div.dlg-in', h('header', h('h2', title), iconButton('x', t('閉じる'), () => el.close())), h('div.dlg-body', content), foot && h('footer', foot)));
  const end = onClose();
  el.addEventListener('close', () => { el.remove(); end(); onclose?.(); });
  document.body.append(el);
  el.showModal();
  return el;
}

export function ask(title, { text = '', value = null, ok = 'OK', danger = false, placeholder = '' } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const name = signal(value ?? '');
    const field = value !== null ? h('input.text.big', { type: 'text', value, placeholder, autofocus: true, oninput: (e) => { name.v = e.target.value; } }) : null;
    const el = dialog(title, h('form', { onsubmit: (e) => { e.preventDefault(); answer = value !== null ? name.peek().trim() : true; if (answer) el.close(); } },
      text && h('p.say', text), field,
      h('div.actions', button(null, t('キャンセル'), () => el.close()), h('button', { type: 'submit', class: danger ? 'btn danger' : 'btn primary' }, ok))), { cls: 'small', onclose: () => resolve(answer) });
    field?.select();
  });
}

export async function choose(accept, multiple = false) {
  return new Promise((resolve) => {
    const el = h('input', { type: 'file', accept, multiple, onchange: () => resolve([...el.files]) });
    el.addEventListener('cancel', () => resolve([]));
    el.click();
  });
}
