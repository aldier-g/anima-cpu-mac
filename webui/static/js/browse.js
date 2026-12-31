// The library: a wall of pictures in their own shapes. Only the rows in sight exist on the page.
import { h, effect, signal, computed, icon, t, clamp, dayKey, dayName, stored, later, typing, lang, calm } from './core.js';
import { pictures, changedAt, albums, view, favourite, discard, albumAct, scanning, api, failed, toast } from './store.js';
import { query, place, shape, made, span, sort, took, found, facets, totals, filtered, clearFilters } from './search.js';
import { button, iconButton, menu, ask } from './controls.js';
import { get, pictureMenu, albumMenu, download, purge, again, reuse } from './actions.js';
import { openViewer, viewing } from './viewer.js';
import { openCompare } from './compare.js';
import { groupDisplay, galleryEntries, familyRoot, countBadge, groupToggle } from './families.js';
import { galleryLayout } from './gallery-layout.js';

export const tall = signal(stored('tall') || 230);   // the height rows aim for
effect(() => stored('tall', tall.v));
export const selected = signal(new Set());
const selecting=signal(false);
const selectionActive=computed(()=>selecting.v||selected.v.size>0);
const grouping=computed(()=>groupDisplay.v&&!selectionActive.v&&place.v!=='trash');
const familySelection=computed(()=>groupDisplay.v&&selectionActive.v&&place.v!=='trash');
const entries=computed(()=>galleryEntries(found.v,{collapsed:grouping.v,expanded:familySelection.v,ordering:sort.v}));
const displayed=computed(()=>entries.v.map(e=>e.pic));
const shownEntries=computed(()=>new Map(entries.v.map(e=>[e.pic.uid,e])));
let selectionOrigin=null,pendingReveal=null,rangeAnchor=null;
let clearGridCursor=()=>{},currentGridCursor=()=>null;
const contextKey=()=>`${query.peek()}|${place.peek()}|${shape.peek()}|${made.peek()}|${span.peek()}|${sort.peek()}`;
function beginSelection(uid,focus=null){
  if(!selectionActive.peek()){
    const grid=document.querySelector('.grid');
    rangeAnchor=null;selectionOrigin={uid,scroll:grid?.scrollTop||0,context:contextKey()};
    // Entering grouped selection from either a stack or a singleton changes
    // the list. Keep the tapped UID visible, rather than the prior row index.
    if(grouping.peek()&&uid)pendingReveal={uid:focus||uid,focus:!!grid?.contains(document.activeElement)};
    else if(focus)pendingReveal={uid:focus,focus:!!grid?.contains(document.activeElement)};
  }
  selecting.v=true;
}
function endSelection(){
  if(!selectionActive.peek())return;
  pendingReveal=familySelection.peek()&&selectionOrigin?.context===contextKey()?{...selectionOrigin,restore:true}:null;
  rangeAnchor=null;selectionOrigin=null;selecting.v=false;selected.v=new Set();
}
function discardSelected(targets){
  endSelection();pendingReveal=null;rangeAnchor=null;clearGridCursor();
  return discard(targets);
}
function eligibleSelection(){const allowed=new Set(found.peek().map(p=>p.uid));return [...selected.peek()].filter(uid=>allowed.has(uid));}

const closeRail = () => document.body.classList.remove('rail-open');
effect(() => { if (view.v !== 'browse') closeRail(); });
export function browse() {
  return h('div.browse', h('button.rail-scrim', { type: 'button', 'aria-label': t('絞り込みを閉じる'), onclick: closeRail }), rail(), h('main.wall', topbar(), grid(), selectionBar()));
}

// --- the side: where to look ---
function rail() {
  const item = (name, text, value, n, extra) => h('div.item-line', h('button.item', { type: 'button', 'aria-current': () => (place.v === value ? 'true' : 'false'), onclick: () => { place.v = value; } }, icon(name), h('span', text), h('em', n)), extra);
  const choice = (sig, value, text, n) => h('button.item.sub', { type: 'button', 'aria-pressed': () => (sig.v === value ? 'true' : 'false'), onclick: () => { sig.v = sig.peek() === value ? null : value; } }, h('span', text), h('em', n));
  const names = { tall: t('縦長'), square: t('正方形'), wide: t('横長') };
  return h('aside.rail', { 'aria-label': t('絞り込み') },
    h('div.rail-head', h('h3', t('絞り込み')), iconButton('x', t('絞り込みを閉じる'), closeRail)),
    h('nav',
      item('image', t('すべて'), 'all', () => totals.v.all.toLocaleString()),
      item('heart', t('お気に入り'), 'fav', () => totals.v.fav.toLocaleString()),
      item('trash', t('ゴミ箱'), 'trash', () => totals.v.trash.toLocaleString())),
    h('section', h('div.sec', h('h3', t('アルバム')), iconButton('plus', t('新しいアルバム'), async () => { const name = await ask(t('新しいアルバム'), { value: '', ok: t('つくる') }); if (name) albumAct('create', [], null, name); }, { class: 'ib tiny' })),
      () => (albums.v.length ? albums.v.map((a) => item('folder', a.name, a.id, () => (totals.v.albums.get(a.id) || 0).toLocaleString(), iconButton('more', t('アルバムの操作'), (e) => menu(e.currentTarget, [
        { icon: 'pencil', text: t('名前を変える'), act: async () => { const name = await ask(t('名前を変える'), { value: a.name, ok: t('変える') }); if (name) albumAct('rename', [], a.id, name); } },
        { icon: 'trash', text: t('アルバムを消す(絵は残ります)'), danger: true, act: async () => { if (await ask(t('「{x}」を消しますか?', { x: a.name }), { text: t('アルバムだけを消します。中の絵は残ります。'), ok: t('消す'), danger: true })) { if (place.peek() === a.id) place.v = 'all'; albumAct('delete', [], a.id); } } }]), { class: 'ib tiny' }))) : h('p.none', t('選んだ絵をまとめておけます')))),
    h('section', h('div.sec', h('h3', t('時期')), () => (span.v ? h('button.clear', { type: 'button', onclick: () => { span.v = null; } }, t('解除')) : null)), timeline),
    h('section', h('div.sec', h('h3', t('形'))), () => ['tall', 'square', 'wide'].map((s) => choice(shape, s, names[s], (facets.v.shapes.get(s) || 0).toLocaleString()))),
    () => {
      const ways = [...facets.v.ways].sort((a, b) => b[1] - a[1]);
      if (made.v && !facets.v.ways.has(made.v)) ways.unshift([made.v, 0]);
      const label = (k) => (k === 'ref' ? t('参照画像から') : k === 'init' ? t('下絵から') : k.startsWith('batch:') ? t('この比較表') : k.replace(/^(lora|model):/, ''));
      const group = (test) => ways.filter(([k]) => test(k)).slice(0, 14).map(([k, n]) => choice(made, k, label(k), n.toLocaleString()));
      const models = ways.filter(([k]) => k.startsWith('model:'));
      const lorasUsed = group((k) => k.startsWith('lora:'));
      if (!ways.some(([k]) => !k.startsWith('model:')) && models.length < 2) return null;
      return h('section', h('div.sec', h('h3', t('作り方'))), group((k) => !/^(lora|model):/.test(k)), lorasUsed.length ? [h('h4', 'LoRA'), lorasUsed] : null, models.length > 1 ? [h('h4', t('モデル')), group((k) => k.startsWith('model:'))] : null);
    });
}

function timeline() {
  const all = facets.v.bars;
  if (all.length < 2) return h('p.none', t('日付がたまると、ここから時期を選べます'));
  const most = Math.max(...all.map((b) => b.n));
  const name = (b) => new Date(b.from).toLocaleDateString(lang === 'ja' ? 'ja-JP' : undefined, b.unit === 'month' ? { year: 'numeric', month: 'long' } : { month: 'short', day: 'numeric' }) + (b.unit === 'week' ? t(' からの週') : '');
  return h('div.bars', { role: 'group', 'aria-label': t('時期') }, all.slice(-60).map((b) => h('button', { type: 'button', title: `${name(b)}: ${t('{n}枚', { n: b.n })}`, disabled: !b.n,
    'aria-pressed': () => (span.v && span.v[0] === b.from ? 'true' : 'false'), onclick: () => { span.v = span.peek()?.[0] === b.from ? null : [b.from, b.to]; } }, h('i', { style: { height: `${b.n ? 8 + 92 * b.n / most : 0}%` } }))));
}

// --- above the wall ---
function topbar() {
  const input = h('input', { type: 'search', id: 'search', placeholder: t('言葉で探す(例: 夕焼け -制服 lora:名前)'), 'aria-label': t('絵を探す'), autocomplete: 'off', spellcheck: false, oninput: () => { query.v = input.value; },
    onkeydown: (e) => { if (e.key === 'Escape') { if (input.value) { e.stopPropagation(); query.v = ''; } else input.blur(); } if (e.key === 'ArrowDown') { input.blur(); document.querySelector('.grid').focus(); } } });
  effect(() => { if (input.value !== query.v) input.value = query.v; });
  const names = { new: t('新しい順'), old: t('古い順'), mix: t('ばらばら'), big: t('大きい順') };
  const countText=()=>grouping.v ? t('{n}組・{m}枚', {n:entries.v.length.toLocaleString(),m:found.v.length.toLocaleString()}) : t('{n}枚', { n: found.v.length.toLocaleString() });
  const scanText=()=>scanning.v ? t('読み込み中 {a}/{b}',{a:scanning.v.done,b:scanning.v.total}) : query.v.trim() ? `${took.v < 1 ? took.v.toFixed(1) : Math.round(took.v)} ms` : '';
  return h('header.topbar',
    h('div.gallery-search-row',
      iconButton('sliders', t('絞り込み'), () => document.body.classList.toggle('rail-open'), { class: () => (filtered.v ? 'ib rail-toggle on' : 'ib rail-toggle') }),
      h('div.search', icon('search'), input, h('kbd', '/')),
      h('div.gallery-count', { 'aria-live':'polite' },
        h('span.count', {title:countText}, countText),
        h('small.gallery-scan', {title:scanText}, scanText)),
      iconButton('x', t('絞り込みを解除'), clearFilters,{class:'ib gallery-clear',hidden:()=>!filtered.v})),
    h('div.gallery-control-row',
      groupToggle({class:'btn quiet group-toggle', disabled:()=>place.v==='trash'||selectionActive.v}),
      h('button.btn.quiet.gallery-sort', { type: 'button', onclick: (e) => menu(e.currentTarget, Object.entries(names).map(([k, text]) => ({ icon: sort.peek() === k ? 'check' : '', text, act: () => { sort.v = k; } })), { align: 'end' }) }, icon('sort'), () => names[sort.v]),
      h('input.zoom', { type: 'range', min: 110, max: 480, step: 10, value: tall.peek(), 'aria-label': t('絵の大きさ'), title: t('絵の大きさ'), oninput: (e) => { tall.v = Number(e.target.value); } })),
    () => (place.v === 'trash' && totals.v.trash ? button('trash', t('ゴミ箱を空にする'), () => purge(pictures.all.filter((p) => p.trashed).map((p) => p.uid)), { class: 'btn gallery-trash' }) : null));

}

// --- the wall ---
let scrollToPicture = null,stopGridMotion=null;
function grid() {
  const field = h('div.field');
  const box = h('div.grid', { tabIndex: 0, role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': t('絵の一覧') }, field);
  const width = signal(0);
  const cursor=signal(null),returnCursor=signal(null);
  clearGridCursor=()=>{cursor.v=null;returnCursor.v=null;};currentGridCursor=()=>cursor.peek();
  const tiles = new Map();
  let rows = [];
  let height = 0;
  let fast = false;
  let lastTop = 0;
  let lastTime = 0;

  function lay(list, wide, aim, dated) {
    const shown=shownEntries.peek();
    const section=familySelection.peek()?p=>{
      const f=shown.get(p.uid)?.family;
      return f?{key:'family:'+f.key,kind:'family',family:f}:{key:dated?'day:'+dayKey(p.created):'plain',kind:dated?'day':'plain',day:dayKey(p.created)};
    }:null;
    const result=galleryLayout(list,wide,aim,dated,dayKey,p=>(shown.get(p.uid)?.count||1)>1,{label:p=>shown.get(p.uid)?.label,section});
    rows=result.rows;height=result.height;
    field.style.height=`${height}px`;
  }

  const first = (top) => { let a = 0; let b = rows.length; while (a < b) { const m = (a + b) >> 1; if (rows[m].y + rows[m].h < top) a = m + 1; else b = m; } return a; };
  function paint() {
    const list = displayed.peek();
    const top = box.scrollTop;
    const seen = box.clientHeight;
    const margin = fast ? 100 : 500;
    const wanted = new Set();
    for (let r = first(top - margin); r < rows.length && rows[r].y < top + seen + margin; r++) {
      const row = rows[r];
      if (row.head) {
        for (const d of row.head) {
          const id=d.kind==='family'?'f'+d.family.key:`d${d.day}:${list[d.a]?.uid}`;
          wanted.add(id);
          let el = tiles.get(id);
          if(d.kind==='family'){
            if(!el){tiles.set(id,el=h('div.day.family-head',icon('stack'),h('b'),h('span')));field.append(el);}
            el.children[1].textContent=t(d.family.status);
            el.children[2].textContent=t('{n}枚',{n:d.family.count})+(Number.isFinite(d.family.newest)?' · '+dayName(dayKey(d.family.newest)):'');el.children[2].title=el.children[2].textContent;
          }else{
            if(!el){tiles.set(id,el=h('div.day',h('b',dayName(d.day)),h('span'),h('button',{type:'button','data-day':d.day},t('選ぶ'))));field.append(el);}
            el.children[1].textContent=d.w>120?t(grouping.peek()?'{n}組':'{n}枚',{n:d.b-d.a}):'';
            el.children[2].hidden=grouping.peek()||familySelection.peek();
          }
          el.style.cssText = `transform:translate(${d.x.toFixed(1)}px,${row.y}px);width:${d.w.toFixed(1)}px`;
        }
        continue;
      }
      for (let i = row.a; i < row.b; i++) {
        const p = list[i];
        const card = row.cards[i-row.a];
        const {x,w,h:hgt,dy}=card, y=row.y+dy;
        wanted.add(p.uid);
        let el = tiles.get(p.uid);
        if (!el) { tiles.set(p.uid, el = tile(p)); field.append(el); }
        const geometry=`${x},${y},${w},${hgt},${card?.aw},${card?.ah},${card?.right},${card?.top},${card?.rail},${card?.caption}`;
        if (el.at !== geometry) {
          el.at = geometry;
          el.classList.toggle('narrow', w < 96);
          el.classList.toggle('micro', (card?.aw??w)<44 || (card?.ah??hgt)<44);
          el.style.cssText = `transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px);width:${w.toFixed(1)}px;height:${hgt.toFixed(1)}px;background:#${p.color || '2a2e33'}`;
          if(card){for(const [key,value] of Object.entries({aw:card.aw,ah:card.ah,'stack-top':card.top,'stack-right':card.right,'count-rail':card.rail,'lineage-rail':card.caption}))el.style.setProperty('--'+key,value.toFixed(1)+'px');}
        }
        if (!fast && !el.img.src) el.img.src = `/thumb/${p.uid}`;
        mark(el, p);
      }
    }
    for (const [id, el] of tiles) if (!wanted.has(id)) { el.remove(); tiles.delete(id); }
  }
  function tile(p) {
    const img = h('img', { alt: p.prompt.slice(0, 100), decoding: 'async', draggable: false, onload: () => img.classList.add('in'), onerror: () => img.classList.add('in') });
    const el = h('div.tile', { role: 'option', 'data-uid': p.uid }, h('span.stack-deck',{'aria-hidden':'true'}), img, h('span.stack-front',{'aria-hidden':'true'}), h('span.shade'), h('span.group-count', {hidden:true,'aria-hidden':'true'}),h('span.lineage-caption',{hidden:true,'aria-hidden':'true'}), h('button.sel', { type: 'button', tabIndex: -1, 'aria-label': t('選ぶ') }, icon('check', 15)), h('button.hrt', { type: 'button', tabIndex: -1, 'aria-label': t('お気に入り') }, icon('heart', 17)));
    el.img = img;
    if (img.complete && img.naturalWidth) img.classList.add('in');
    return el;
  }
  function mark(el, p) {
    const entry = shownEntries.peek().get(p.uid), n = entry?.count ?? 1;
    const label=entry?.label||null;
    const state=`${n}:${label||''}:${entry?.derived?'d':''}:${selected.peek().has(p.uid)?'s':''}${p.fav?'f':''}${cursor.peek()===p.uid?'c':''}${returnCursor.peek()===p.uid?'r':''}`;
    if(el.state===state)return;
    const badge=el.querySelector('.group-count'), caption=el.querySelector('.lineage-caption'), select=el.querySelector('.sel');
    badge.hidden=n<2;badge.textContent=n>1?t('{n}枚',{n:countBadge(n)}):'';
    caption.hidden=!label||n>1;caption.textContent=label?(entry.derived?'↳ ':'')+t(label):'';
    caption.title=label?t(label):'';
    el.classList.toggle('group-stack',n>1);el.classList.toggle('stack-many',n>2);
    el.classList.toggle('lineage',!!label&&n===1);el.classList.toggle('derived',!!entry?.derived);
    const symbol=n>1?'plus':'check';
    if(select.dataset.symbol!==symbol){select.replaceChildren(icon(symbol,16));select.dataset.symbol=symbol;}
    select.setAttribute('aria-label',t(n>1?'展開して選ぶ':'選ぶ'));select.title=t(n>1?'展開して選ぶ':'選ぶ');
    el.setAttribute('aria-label',n>1?t('派生を展開')+' '+n:(label?t(label)+' · ':'')+p.prompt.slice(0,100));
    el.state=state;
    el.classList.toggle('on',selected.peek().has(p.uid));el.classList.toggle('fav',!!p.fav);el.classList.toggle('cursor',cursor.peek()===p.uid);el.classList.toggle('return-cursor',returnCursor.peek()===p.uid);
    el.setAttribute('aria-selected',String(selected.peek().has(p.uid)));
  }

  // FLIP only the virtualized cards that are actually in the viewport.
  // All cards move together; new family members originate near their stack.
  const motions=new Set();
  let highlight=null,highlightTimer=0,expectedScroll=null,pressed=null,blockTileUntil=0;
  const visibleRect=(el,bounds)=>{
    if(!el?.classList.contains('tile'))return null;
    const r=el.getBoundingClientRect();
    return r.bottom>bounds.top&&r.top<bounds.bottom&&r.right>bounds.left&&r.left<bounds.right?r:null;
  };
  function cancelMotion(){
    for(const motion of motions)motion.cancel();
    motions.clear();
    if(highlight){highlight.classList.remove('reflow-anchor');highlight=null;}
    clearTimeout(highlightTimer);highlightTimer=0;
  }
  function capturePositions(){
    const bounds=box.getBoundingClientRect(),positions=new Map(),roots=new Map();
    for(const [uid,el] of tiles){
      const r=visibleRect(el,bounds);if(!r)continue;
      positions.set(uid,r);
      if(el.classList.contains('group-stack'))roots.set(familyRoot(uid)||uid,r);
    }
    return {positions,roots};
  }
  function animateReflow(old,anchorUid,opening){
    if(calm.matches)return;
    const bounds=box.getBoundingClientRect();
    for(const [uid,el] of tiles){
      const final=visibleRect(el,bounds);if(!final||!el.animate)continue;
      const prior=old.positions.get(uid);
      const from=prior||(opening?old.roots.get(familyRoot(uid)||uid):null);
      if(!from)continue;
      // Never drag a newly virtualized tile across the entire page.
      const dx=from.left-final.left,dy=from.top-final.top;
      if(prior&&(Math.abs(dx)>bounds.width||Math.abs(dy)>bounds.height))continue;
      const tx=prior?dx:clamp(dx,-120,120),ty=prior?dy:clamp(dy,-160,160);
      if(Math.abs(tx)+Math.abs(ty)<1&&prior)continue;
      const transform=el.style.transform;
      const motion=el.animate([{transform:`${transform} translate(${tx}px,${ty}px)`,opacity:prior?1:.35},{transform,opacity:1}],
        {duration:220,easing:'cubic-bezier(.22,.8,.3,1)',fill:'none'});
      motions.add(motion);motion.finished.catch(()=>{}).finally(()=>motions.delete(motion));
    }
    if(opening&&anchorUid){
      highlight=tiles.get(anchorUid)||null;
      if(highlight){highlight.classList.add('reflow-anchor');highlightTimer=setTimeout(()=>{highlight?.classList.remove('reflow-anchor');highlight=null;},450);}
    }
  }
  // A tap that starts during a reflow may land on a different tile once the
  // animation finishes. Accept it only if the exact tile/control still match.
  stopGridMotion=()=>{if(motions.size)cancelMotion();};
  const pressKey=e=>{
    const tile=e.target.closest('.tile'),day=e.target.closest('[data-day]');
    return tile?tile.dataset.uid+':'+(e.target.closest('.sel')?'sel':e.target.closest('.hrt')?'hrt':'art'):day?'day:'+day.dataset.day:null;
  };
  box.addEventListener('pointerdown',e=>{if(e.isPrimary!==false)pressed={key:pressKey(e),moving:motions.size>0,id:e.pointerId};},{passive:true});
  box.addEventListener('pointercancel',e=>{if(pressed?.id===e.pointerId)pressed={...pressed,cancelled:true};},{passive:true});
  let asked = false;
  const soon = () => { if (!asked) { asked = true; requestAnimationFrame(() => { asked = false; paint(); }); } };
  const settle = later(() => { fast = false; paint(); }, 90);
  box.addEventListener('scroll', () => {
    const now = performance.now();
    if(expectedScroll!==null&&Math.abs(box.scrollTop-expectedScroll)<1){expectedScroll=null;lastTop=box.scrollTop;lastTime=now;soon();return;}
    expectedScroll=null;cancelMotion();
    const v = Math.abs(box.scrollTop - lastTop) / Math.max(1, now - lastTime);
    lastTop = box.scrollTop; lastTime = now;
    fast = v > 5;            // flying past: colours only, the pictures when it slows down
    soon();
    settle();
  }, { passive: true });

  new ResizeObserver(() => { const w = field.clientWidth; if(w&&w!==width.peek()){cancelMotion();width.v=w;}else soon(); }).observe(box);
  let shown=null,previousFamily=familySelection.peek(),previousWidth=0,previousAim=0;
  effect(() => {
    const list = displayed.v;
    if (!width.v) return;
    const same = shown === `${query.v}|${place.v}|${shape.v}|${made.v}|${span.v}|${sort.v}`;
    const expanded=familySelection.peek(),transition=same&&previousWidth===width.v&&previousAim===tall.v&&expanded!==previousFamily;
    const old=transition&&!calm.matches?capturePositions():null;
    // The second tap of a double-tap must not select a newly reflowed card.
    if(transition)blockTileUntil=performance.now()+300;
    const intended=pendingReveal?.uid||null;
    cancelMotion();
    previousFamily=expanded;previousWidth=width.v;previousAim=tall.v;
    // keep what is in the middle of the screen where it is when the size of the pictures changes
    const keep = same && box.scrollTop > 200 ? rows[first(box.scrollTop + 40)] : null;
    const kept = keep && before[keep.a];
    const dated=sort.v==='new'||sort.v==='old';
    lay(list,width.v,tall.v,dated);
    if(!same){box.scrollTop=0;returnCursor.v=null;}
    else if (kept) { let i = list.findIndex(p=>p.uid===kept.uid); if (i<0 && grouping.peek()) { const root=familyRoot(kept.uid); i=entries.peek().findIndex(e=>e.root===root); } const r = rows.find((x) => !x.head && x.a <= i && i < x.b); if (r) box.scrollTop = r.y - 40; }
    shown = `${query.v}|${place.v}|${shape.v}|${made.v}|${span.v}|${sort.v}`;
    if(pendingReveal){
      const request=pendingReveal;pendingReveal=null;
      let i=list.findIndex(p=>p.uid===request.uid);
      if(i<0&&get(request.uid)&&!get(request.uid).trashed){const root=familyRoot(request.uid);i=entries.peek().findIndex(e=>e.root===root);}
      const row=rows.find(r=>!r.head&&r.a<=i&&i<r.b);
      if(request.restore)box.scrollTop=request.scroll;
      else if(row)box.scrollTop=Math.max(0,Math.min(row.y,row.y+row.h/2-box.clientHeight*.45));
      if(i>=0)cursor.v=list[i].uid;
      if(request.focus)box.focus({preventScroll:true});
    }
    before=list;
    fast=false;expectedScroll=box.scrollTop;
    paint();
    if(old)animateReflow(old,intended,expanded);
  });
  // selected itself must be a dependency: the mode can remain active with
  // zero checked pictures, so observing only selectionActive leaves stale marks.
  effect(() => { box.classList.toggle('picking',selectionActive.v); selected.v;cursor.v;returnCursor.v;changedAt.v;soon(); });
  effect(() => { const live = selected.peek(); found.v; if (live.size) { const allowed=new Set(found.peek().map(p=>p.uid));const next = new Set([...live].filter(u=>allowed.has(u))); if (next.size !== live.size) selected.v = next; } });

  const toggle = (uid) => { if(!found.peek().some(p=>p.uid===uid))return;beginSelection(uid);const s = new Set(eligibleSelection()); if (!s.delete(uid)) s.add(uid); selected.v = s; rangeAnchor = uid; };
  function expandForSelection(entry){
    beginSelection(entry.pic.uid,entry.pic.uid);
  }
  function reach(uid,from=null) {
    beginSelection(uid);rangeAnchor??=from;
    const list = displayed.peek();
    const a = list.findIndex((p) => p.uid === rangeAnchor);
    const b = list.findIndex((p) => p.uid === uid);
    if (a < 0 || b < 0) return toggle(uid);
    selected.v = new Set([...eligibleSelection(), ...list.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.uid)]);
    return null;
  }
  scrollToPicture = (uid) => {
    const i = displayed.peek().findIndex((p) => p.uid === uid);
    const r = rows.find((x) => !x.head && x.a <= i && i < x.b);
    if (r && (r.y < box.scrollTop + 10 || r.y + r.h > box.scrollTop + box.clientHeight - 10)) box.scrollTop = r.y - (box.clientHeight - r.h) / 2;
    paint();
    return tiles.get(uid);
  };
  box.addEventListener('click', (e) => {
    const p=pressed;pressed=null;
    if(e.detail>0&&(performance.now()<blockTileUntil||p?.cancelled||(p&&p.key!==pressKey(e))||((p?.moving||motions.size)&&!p?.key))){e.preventDefault();return;}
    returnCursor.v=null;
    const day = e.target.closest('[data-day]');
    if (day) { if (grouping.peek()||familySelection.peek()) return; const list = displayed.peek().filter((p) => dayKey(p.created) === Number(day.dataset.day)).map((p) => p.uid); beginSelection(list[0]);const s = new Set(eligibleSelection()); const all = list.every((u) => s.has(u)); for (const u of list) { if (all) s.delete(u); else s.add(u); } selected.v = s; return; }
    const el = e.target.closest('.tile');
    if (!el) { if (e.target === box || e.target === field) endSelection(); return; }
    const { uid } = el.dataset;
    cursor.v = uid;
    const entry = shownEntries.peek().get(uid);
    if(entry?.count>1&&(e.ctrlKey||e.metaKey||e.shiftKey||e.target.closest('.sel'))){expandForSelection(entry);return;}
    if(grouping.peek()&&e.shiftKey){beginSelection(uid,uid);return;}
    if(selectionActive.peek()&&e.target.closest('.hrt')){toggle(uid);return;}
    if (e.target.closest('.hrt')) {
      if (entry?.count > 1) return;
      const p = get(uid); favourite([uid], !p.fav);
    } else if (e.shiftKey) reach(uid);
    else if (e.target.closest('.sel') || e.ctrlKey || e.metaKey || selectionActive.peek()) toggle(uid);
    else openViewer(found.peek(), uid, el, "browse", entry);
  });
  box.addEventListener('contextmenu', (e) => { if(motions.size||performance.now()<blockTileUntil){e.preventDefault();return;}const el = e.target.closest('.tile'); if (el) { e.preventDefault(); cursor.v = el.dataset.uid;if(selectionActive.peek())return;const entry=shownEntries.peek().get(el.dataset.uid); if(entry?.count>1){menu(el,[{icon:'stack',text:t('派生を展開'),act:()=>openViewer(found.peek(),el.dataset.uid,el,'browse',entry)},{icon:'check',text:t('展開して選ぶ'),act:()=>expandForSelection(entry)}]);} else pictureMenu(el, get(el.dataset.uid), { pick: () => toggle(el.dataset.uid) }); } });
  box.addEventListener('keydown', (e) => {
    if (typing(e.target)) return;
    if(motions.size)cancelMotion();
    if(['ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Enter',' '].includes(e.key))returnCursor.v=null;
    const list = displayed.peek();
    const i = list.findIndex((p) => p.uid === cursor.peek());
    const row = rows.findIndex((r) => !r.head && r.a <= i && i < r.b);
    let next = null;
    if (e.key === 'ArrowRight') next = i + 1;
    else if (e.key === 'ArrowLeft') next = i - 1;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (i < 0) next = 0;
      else {
        let r = row + (e.key === 'ArrowDown' ? 1 : -1);
        while (rows[r]?.head) r += e.key === 'ArrowDown' ? 1 : -1;
        if (rows[r]) {
          const card=rows[row].cards[i-rows[row].a],x=card.x+card.aw/2;
          let nearest=Infinity;
          rows[r].cards.forEach((c,k)=>{const d=Math.abs(c.x+c.aw/2-x);if(d<nearest){nearest=d;next=rows[r].a+k;}});
        }
      }
    } else if (e.key === 'Enter' && i >= 0) { openViewer(found.peek(), list[i].uid, tiles.get(list[i].uid), "browse", shownEntries.peek().get(list[i].uid)); return; } else if (e.key === ' ' && i >= 0) { e.preventDefault(); const entry=shownEntries.peek().get(list[i].uid);if(entry?.count>1)expandForSelection(entry);else toggle(list[i].uid); return; } else return;
    e.preventDefault();
    if (next !== null && list[next]) { cursor.v = list[next].uid; scrollToPicture(list[next].uid); if (e.shiftKey && !grouping.peek()) { reach(list[next].uid,list[i]?.uid); } }
  });
  // On return, pin the white indicator to the exact displayed representative,
  // even when the close button was touched and focus-visible is absent.
  let lastViewing=null;
  effect(()=>{
    const opened=viewing.v,uid=opened||cursor.peek(),current=shownEntries.v;
    const returned=!!lastViewing&&!opened&&view.peek()==='browse';
    lastViewing=opened;
    if(!uid)return;
    const prior=get(uid);if(!prior||!!prior.trashed!==(place.peek()==='trash')){clearGridCursor();return;}
    let target=current.has(uid)?uid:null;
    if(!target&&grouping.peek()){
      const root=familyRoot(uid);
      target=entries.peek().find(e=>e.root===root)?.pic.uid||null;
    }
    cursor.v=target;
    if(returned)returnCursor.v=target;
  });
  return h('div.gridbox', box, () => (found.v.length ? null : h('div.empty', icon('image', 40), h('p', () => (place.v === 'trash' ? t('ゴミ箱は空です') : filtered.v ? t('当てはまる絵がありません') : place.v === 'fav' ? t('ハートを付けた絵がここに並びます') : place.v !== 'all' ? t('このアルバムはまだ空です') : t('まだ絵がありません。描くとここに並びます'))),
    () => (filtered.v ? button('x', t('絞り込みを解除'), clearFilters) : place.v === 'all' ? button('pencil', t('描いてみる'), () => { view.v = 'draw'; }, { class: 'btn primary' }) : null))));
}
let before = [];
export const reveal = (uid) => scrollToPicture?.(uid);

// --- what to do with the chosen ones ---
function selectionBar() {
  const uids=eligibleSelection;
  const none=endSelection;
  return h('div.selbar', { on: () => ({ open: selectionActive.v }) },
    h('div.selbar-actions',
      h('b', () => t('{n}枚を選択中', { n: selected.v.size })),
      () => (!selected.v.size ? h('span.selbar-hint',t('絵を選んでください')) : place.v === 'trash' ? [button('undo', t('元に戻す'), () => { api('/api/images/restore', { uids: uids() }).catch(failed); none(); }), button('trash', t('完全に消す…'), () => purge(uids()).then(none), { class: 'btn danger' })] : [
      iconButton('heart', t('お気に入り (F)'), () => { const all = uids().every((u) => get(u)?.fav); favourite(uids(), !all); }),
      iconButton('folder', t('アルバムに入れる'), (e) => albumMenu(e.currentTarget, uids(), { side: 'above' })),
      () => (selected.v.size === 2 ? button('compare', t('比べる'), () => { const [a,b]=uids();if(a&&b)openCompare(get(a),get(b)); }) : null),
      iconButton('down', t('まとめて保存(ZIP)'), (e) => menu(e.currentTarget, [{ icon: 'down', text: t('そのまま保存'), act: () => download(uids()) }, { icon: 'down', text: t('設定情報を外して保存'), act: () => download(uids(), true) }], { side: 'above' })),
      iconButton('trash', t('ゴミ箱へ (Del)'), () => { const targets=uids();discardSelected(targets); })]),
      button(null, t('すべて選ぶ'), () => { beginSelection(found.peek()[0]?.uid);selected.v = new Set(found.peek().map((p) => p.uid)); }, { class: 'btn quiet' })),
    iconButton('x', t('選択をやめる (Esc)'), none, { class: 'ib selbar-close' }));
}

// keys that work on the chosen pictures, or on the one under the cursor
export function browseKey(e) {
  stopGridMotion?.();
  const cursor=currentGridCursor();
  const at=cursor&&[...document.querySelectorAll('.tile.cursor')].some(el=>el.dataset.uid===cursor)?cursor:null;
  const uids=selectionActive.peek()?eligibleSelection():at&&found.peek().some(p=>p.uid===at)?[at]:[];
  const k = e.key.toLowerCase();
  if(e.isComposing||e.keyCode===229)return false;
  if(e.repeat&&['delete','backspace'].includes(k))return true;
  if ((e.ctrlKey || e.metaKey) && k === 'a') { if(!displayed.peek().length)return true;if(grouping.peek()){const uid=at||displayed.peek()[0]?.uid;if(uid)beginSelection(uid,uid);return true;} beginSelection(displayed.peek()[0]?.uid);selected.v = new Set(displayed.peek().map((p) => p.uid)); return true; }
  if (e.key==='Escape'&&selectionActive.peek()){endSelection();return true;}
  if (e.ctrlKey || e.metaKey || e.altKey || !uids.length) return false;
  if (!selected.peek().size && (shownEntries.peek().get(at)?.count || 0) > 1) return false;
  if (k === 'f') favourite(uids, !uids.every((u) => get(u)?.fav));
  else if ((e.key === 'Delete' || e.key === 'Backspace') && place.peek() !== 'trash') { discardSelected(uids); } else if (k === 'c' && uids.length === 2) openCompare(get(uids[0]), get(uids[1]));
  else if (k === 's') download(uids);
  else if (k === 'r' && uids.length === 1) reuse(get(uids[0]));
  else if (k === 'g' && uids.length === 1) again(get(uids[0]));
  else return false;
  return true;
}
