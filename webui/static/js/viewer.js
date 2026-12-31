// One picture as large as the window: flick through, zoom, read how it was made, reuse it.
import { h, effect, computed, signal, icon, t, clamp, when, bytes, stored, calm, untracked, duration, panel, onClose, lang, singleShortcut } from './core.js';
import { changedAt, queue, progress, pictures, live, favourite, discard, view, albums, toast, api, failed } from './store.js';
import { iconButton, button } from './controls.js';
import { get, reuse, again, upscale, canUpscale, esrgan, canEsrgan, vary, pictureMenu, albumMenu, download, copyText, detailsOf, purge, pictureBusy, pictureRequests } from './actions.js';
import { usePicture } from './pickers.js';
import { openCompare } from './compare.js';
import { query, place, clearFilters, found, sort } from './search.js';
import { tags } from './tags.js';
import { viewerQueueStatus, sketch, copySketch, queueShortcut } from './stage.js';
import { familyRoot, newest as byNewest, countBadge, groupDisplay, familyMemberLabel, recentFamilyControls, fanFamily } from './families.js';

export const viewing = signal(null);
const info = signal(stored('info') ?? true);
effect(() => stored('info', info.v));
let list = [];
let scope = 'library', trashScope = false, directGroup = null, scopeUids=[];
const listChanged = signal(0);
const expandedRoot = signal(null);
let filmEntries = [];


let el = null;
let playing = 0;

const loaded = new Map();                  // small decoded LRU around the current picture
const PRELOAD_PIXELS=4*1024*1024, CACHE_BYTES=64*1024*1024;
const pixelCount=p=>(p?.w||1024)*(p?.h||1024);
function fetchPicture(uid) {
  if (loaded.has(uid)) {
    const img=loaded.get(uid);loaded.delete(uid);loaded.set(uid,img);return img;
  }
  const img = new Image();
  img.alt = '';img.draggable = false;img.cost=pixelCount(get(uid))*4;
  img.ready = new Promise(resolve=>{
    let settled=false, decoding=false;
    const finish=ok=>{
      if(settled)return;settled=true;img.settled=true;img.done=ok;
      if(!ok&&loaded.get(uid)===img)loaded.delete(uid);
      resolve(ok);
    };
    img.abort=()=>{if(!settled){finish(false);img.removeAttribute('src');}};
    const decode=()=>{
      if(decoding||settled)return;decoding=true;
      // Some WebKit versions reject decode on successfully loaded images.
      // A completed image with nonzero intrinsic width is a safe fallback.
      Promise.resolve().then(()=>img.decode?.()).catch(()=>{}).then(()=>finish(img.complete&&img.naturalWidth>0));
    };
    img.addEventListener('load',decode,{once:true});
    img.addEventListener('error',()=>finish(false),{once:true});
    img.src=`/img/${uid}`;
    if(img.complete){if(img.naturalWidth>0)decode();else queueMicrotask(()=>finish(false));}
  });
  loaded.set(uid,img);
  let total=[...loaded.values()].reduce((sum,x)=>sum+x.cost,0);
  while(loaded.size>1&&(loaded.size>6||total>CACHE_BYTES)){const key=loaded.keys().next().value,old=loaded.get(key);total-=old.cost;loaded.delete(key);old.abort?.();}
  return img;
}

export function openViewer(from, uid, source, fromScope = 'library', entry = null) {
  scope = fromScope; scopeUids=fromScope==='custom'?from.map(p=>p.uid):[]; trashScope = !!get(uid)?.trashed;
  directGroup = entry?.count > 1 ? entry.root : null;
  expandedRoot.v = directGroup;
  list = [...from];
  filmEntries = list.map(p => ({root:p.uid, pic:p, count:1}));
  listChanged.v++;
  const show = () => { if (!el) build(); viewing.v = uid; };
  if (!source || !document.startViewTransition || calm.matches || el) { show(); return; }
  source.style.viewTransitionName = 'picture';
  document.startViewTransition(async () => {
    source.style.viewTransitionName = '';
    show();
    await new Promise((r) => { setTimeout(r); });
    const pic = el?.querySelector('.v-pic');
    if (pic) { pic.style.viewTransitionName = 'picture'; setTimeout(() => { pic.style.viewTransitionName = ''; }, 400); }
  }).ready.catch(() => {});
}
export function closeViewer() { el?.close(); }
addEventListener('popstate', () => closeViewer());        // the back button of a phone
const index = () => list.findIndex((p) => p.uid === viewing.peek());
export function step(by) {
  const i = index();
  const next = list[clamp(i + by, 0, list.length - 1)];
  if (next && next.uid !== viewing.peek()) viewing.v = next.uid;
  return next;
}

const build = panel(() => {
  const end = onClose();
  const picture = computed(() => { changedAt.v; return get(viewing.v) || null; });
  const loading=signal(false), loadError=signal(false), retry=signal(0), shownUid=signal(null), shownConfirmed=signal(false);
  const unsafe=()=>loading.v||!picture.v||shownUid.v!==viewing.v||!shownConfirmed.v;
  const fullUnsafe=()=>unsafe()||loadError.v;
  const loadingNote=h('div.v-load-note',{'data-loading':()=>String(loading.v),hidden:()=>!loading.v&&!loadError.v},h('span',{'role':'status','aria-live':'polite'},()=>loadError.v?t('画像を開けませんでした'):loading.v?t('画像を読み込み中…'):''),button('refresh',t('再試行'),()=>retry.v++,{class:'btn v-load-retry',hidden:()=>!loadError.v}));
  const pane = h('div.v-pane',loadingNote);
  const zoomText = signal('');
  let z = { k: 1, x: 0, y: 0 };
  let fit = 1;
  let returnZoom=null;
  let box = null;
  let size = { w: 1, h: 1 };

  const area = () => pane.getBoundingClientRect();
  function apply(smooth) {
    if (!box) return;
    const a = area();
    const w = size.w * z.k;
    const hgt = size.h * z.k;
    z.x = w <= a.width ? 0 : clamp(z.x, (a.width - w) / 2, (w - a.width) / 2);
    z.y = hgt <= a.height ? 0 : clamp(z.y, (a.height - hgt) / 2, (hgt - a.height) / 2);
    box.style.transition = smooth && !calm.matches ? 'transform .18s ease-out' : 'none';
    box.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.k / fit})`;
    pane.classList.toggle('zoomed', z.k > fit * 1.01);
    zoomText.v = Math.abs(z.k - fit) < 0.001 ? '' : `${Math.round(z.k * devicePixelRatio * 100)}%`;
  }
  function resetZoom() {
    const a = area();
    fit = Math.min(a.width / size.w, a.height / size.h, 2.5);
    z = { k: fit, x: 0, y: 0 };
    if (box) Object.assign(box.style, { width: `${size.w * fit}px`, height: `${size.h * fit}px`, transform: 'none' });
    apply();
  }
  function zoomAt(k, cx, cy, smooth) {
    const a = area();
    const px = cx - a.left - a.width / 2;
    const py = cy - a.top - a.height / 2;
    const next = clamp(k, fit, Math.max(8, fit * 2));
    z = { k: next, x: px - (px - z.x) * next / z.k, y: py - (py - z.y) * next / z.k };
    apply(smooth);
  }
  const full = () => 1 / devicePixelRatio;
  const toggleZoom = (cx, cy) => (z.k > fit * 1.01 ? (z = { k: fit, x: 0, y: 0 }, apply(true)) : zoomAt(Math.max(full(), fit * 2), cx, cy, true));

  pane.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(z.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0018)), e.clientX, e.clientY); }, { passive: false });
  const fingers = new Map();
  let drag = null;
  let pinch = null;
  pane.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('button')) return;
    pane.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, e);
    drag = { x: e.clientX, y: e.clientY, zx: z.x, zy: z.y, moved: false, at: performance.now() };
    if (fingers.size === 2) { const [a, b] = [...fingers.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), k: z.k }; }
  });
  pane.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, e);
    if (pinch && fingers.size === 2) {
      const [a, b] = [...fingers.values()];
      zoomAt(pinch.k * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      drag.moved = true;
      return;
    }
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 5) drag.moved = true;
    if (drag.moved && z.k > fit * 1.01) { z.x = drag.zx + dx; z.y = drag.zy + dy; apply(); }
  });
  const up = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (pinch) { pinch = null; return; }
    if (z.k <= fit * 1.01 && drag.moved && e.pointerType === 'touch') {
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
      else if (dy > 90) closeViewer();
    } else if (!drag.moved && performance.now() - drag.at < 400) {
      if (e.target === pane && e.pointerType !== 'touch') closeViewer(); else toggleZoom(e.clientX, e.clientY);
    }
  };
  pane.addEventListener('pointerup', up);
  pane.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); pinch = null; });

  const { row: queueRow, announcement: queueLive, feedback } = viewerQueueStatus();
  // Keep the source and its zoom in place. Only the matching source's operation
  // is previewed here; unrelated work remains in the queue status.
  const related = (origin, uid) => origin?.startsWith(uid + ':');
  const job = computed(() => {
    const q = queue.v;
    return related(q.current?.origin, viewing.v) ? q.current : null;
  });
  const liveImage = h('div.v-result-image');
  effect(() => {
    const current = job.v, frame = sketch.v;
    if (current && frame?.job === current.id) liveImage.replaceChildren(copySketch(frame.canvas)); else liveImage.replaceChildren();
  });
  const relatedPending = computed(() => {
    const uid = viewing.v;
    return [...pictureRequests.v].some(key => related(key, uid)) ||
      Object.keys(queue.v.operations || {}).some(key => related(key, uid));
  });
  let backState = null, pendingScroll = null;
  const consumeScroll = () => { const x = pendingScroll; pendingScroll = null; return x; };
  const groups = computed(() => {
    changedAt.v;
    const grouped = new Map();
    for (const p of pictures.all) {
      if (p.trashed) continue;
      const key = familyRoot(p.uid) || p.uid;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(p);
    }
    for (const members of grouped.values()) members.sort(byNewest);
    return grouped;
  });
  effect(() => {
    changedAt.v;
    const uid = viewing.v, group = expandedRoot.v, all = groups.v, grouped = groupDisplay.v && !trashScope;
    if (!uid) return;
    const selected = get(uid);
    if (!selected || (!!selected.trashed !== trashScope)) return;
    const base = scope === 'browse' ? found.v : scope==='custom'?scopeUids.map(get).filter(p=>p&&!!p.trashed===trashScope):live();
    const keyOf = p => p.trashed ? p.uid : familyRoot(p.uid) || p.uid;
    let entries = [];
    if (group) {
      let members = all.get(group) || [], allowed = null;
      if (directGroup && scope === 'browse' || scope==='custom') {
        allowed = new Set(base.map(p => p.uid));
        members = members.filter(p => allowed.has(p.uid));
        // A favorite/album change may remove the image currently on screen
        // from the filter. Keep that exact selected UID until explicit navigation;
        // repeated keyboard operations must never silently target its neighbour.
        if (!members.some(p=>p.uid===uid) && selected && !selected.trashed) {
          members=[...members,selected].sort(byNewest);
        }
      }
      entries = members.map(p => ({root: group, pic:p, count:1, outside:!!allowed && !allowed.has(p.uid)}));
    } else if (!grouped) {
      const items=[...base],outside=!items.some(p=>p.uid===uid);if(outside)items.splice(clamp(index(),0,items.length),0,selected);
      entries=items.map(p=>({root:p.uid,pic:p,count:1,members:[p],outside:outside&&p.uid===uid}));
    } else {
      const seen = new Set(), eligible = new Set(base.map(p => p.uid));
      for (const p of [...base, ...(selected ? [selected] : [])]) {
        const root = keyOf(p);
        if (seen.has(root)) continue;
        seen.add(root);
        const family=!p.trashed && all.get(root) || [p];
        const members=scope==='custom'?family.filter(m=>eligible.has(m.uid)||m.uid===uid):family;
        const pic = scope === 'browse' && root !== familyRoot(uid) ? members.find(m => eligible.has(m.uid)) || p : members[0];
        entries.push({root, pic, count:members.length, members});
      }
      if (scope === 'library' || scope==='browse'&&sort.v === 'new') entries.sort((a,b) => byNewest(a.pic,b.pic));
      else if (scope==='browse'&&sort.v === 'old') entries.sort((a,b) => byNewest(b.pic,a.pic));
    }
    const next = entries.map(e => !group && e.members?.some(p => p.uid === uid) ? selected : e.pic);
    if (entries.length !== filmEntries.length || entries.some((e,i) => e.pic.uid !== filmEntries[i]?.pic.uid || e.count !== filmEntries[i]?.count || e.outside !== filmEntries[i]?.outside) || next.some((p,i) => p?.uid !== list[i]?.uid)) {
      list = next; filmEntries = entries;
      untracked(() => listChanged.v++);
    }
  });
  function openStack(entry, scroll) {
    if (entry.count < 2 || expandedRoot.peek()) {
      if(viewing.peek()===entry.pic.uid&&loadError.peek())retry.v++;
      else viewing.v = entry.pic.uid;
      return;
    }
    backState = {uid:viewing.peek(), z:{...z}, zoomed:box?.dataset.uid===viewing.peek()&&z.k > fit * 1.01, scroll};
    const uid = entry.members.some(p => p.uid === viewing.peek()) ? viewing.peek() : entry.pic.uid;
    expandedRoot.v = entry.root;
    viewing.v = uid;
  }
  function toggleGrouping() {
    if (trashScope) return;
    if (groupDisplay.peek()) { directGroup=null; backState=null; expandedRoot.v=null; }
    groupDisplay.v=!groupDisplay.peek();
  }
  function backStack() {
    if (directGroup) { closeViewer(); return; }
    const was = backState; backState = null;
    if (was) pendingScroll = was.scroll;
    expandedRoot.v = null;
    if (was && get(was.uid) && !get(was.uid).trashed) {
      returnZoom=was;
      viewing.v=was.uid;
      requestAnimationFrame(()=>{if(!loading.peek()&&box?.dataset.uid===was.uid)restoreReturnZoom(was.uid);});

    }
  }
  const resultCard = h('div.v-result', { hidden: () => !job.v && !relatedPending.v },
    () => job.v ? h('div.v-result-live', liveImage, h('span', t('作成中')), h('small', () => job.v?.origin?.includes(':esrgan:') ? t('拡大中（途中画像なし）') : sketch.v?.job === job.v?.id ? t('プレビュー') : t('プレビューを待っています')))
      : relatedPending.v ? h('div.v-result-live', t('作成待ち・保存中')) : null);

  el = h('dialog.viewer', { 'aria-label': t('絵を見る'), tabIndex: -1, autofocus: true },
    h('div.v-main', pane,
      h('div.v-top',
        h('div.v-position', h('span.v-count', () => { viewing.v; listChanged.v; return `${index() + 1} / ${list.length.toLocaleString()} ${expandedRoot.v || !groupDisplay.v || trashScope ? t('枚') : t('組')}`; }), h('span.v-zoom', () => zoomText.v)),
        h('div.v-tools', () => (picture.v?.trashed ? [button('undo', t('元に戻す'), async () => { const uid = viewing.peek(); try { await api('/api/images/restore', { uids: [uid] }); toast(t('元に戻しました')); if (viewing.peek() === uid) closeViewer(); } catch (e) { failed(e); } },{disabled:unsafe}), iconButton('trash', t('完全削除…'), bin,{disabled:unsafe})] : [
          iconButton('heart', t('お気に入り (F)'), () => favourite([viewing.peek()], !picture.peek().fav), { class: () => (picture.v?.fav ? 'ib fav on' : 'ib fav'),disabled:unsafe }),
          iconButton('compare', t('ひとつ前の絵と比べる (C)'), compare,{disabled:fullUnsafe}),
          iconButton('down', t('保存 (S)'), () => download([viewing.peek()]),{disabled:fullUnsafe}),
          iconButton('trash', t('ゴミ箱へ (Del)'), bin,{disabled:unsafe})]),
        iconButton('more', t('そのほか'), (e) => pictureMenu(e.currentTarget, picture.peek(), { after: () => { if (view.peek() === 'draw') closeViewer(); } }), { class: 'ib v-more',disabled:unsafe }),
        iconButton('info', t('情報 (I)'), () => { info.v = !info.peek(); }, { 'aria-pressed': () => (info.v ? 'true' : 'false') }),
        iconButton('x', t('閉じる (Esc)'), closeViewer))),
      h('button.v-side.prev', { type: 'button', 'aria-label': t('前の絵'), onclick: () => step(-1) }, icon('left', 26)),
      h('button.v-side.next', { type: 'button', 'aria-label': t('次の絵'), onclick: () => step(1) }, icon('right', 26)),
      film(openStack, backStack, consumeScroll, toggleGrouping), queueRow, queueLive, feedback, resultCard),
    () => (info.v ? untracked(() => sidebar(picture,unsafe)) : null));
  el.addEventListener('close', () => { resize.disconnect(); removeEventListener('keydown', keys, true); el.remove(); el = null; if (history.state?.viewer) history.back(); clearInterval(playing); playing = 0; end(); viewing.v = null; for(const img of loaded.values())img.abort?.();loaded.clear(); });
  addEventListener('keydown', keys, true);   // on the window: the focus may be anywhere after a transition
  document.body.append(el);
  el.showModal();
  el.focus();
  history.pushState({ viewer: true }, '');
  const resize = new ResizeObserver(() => {
    if (box && z.k > fit * 1.01) {
      const a = area();
      const oldFit = fit;
      fit = Math.min(a.width / size.w, a.height / size.h, 2.5);
      const ratio = oldFit > 0 ? fit / oldFit : 1;
      z.k = Math.max(fit, z.k * ratio);
      z.x *= ratio; z.y *= ratio;
      Object.assign(box.style, { width: `${size.w * fit}px`, height: `${size.h * fit}px` });
      apply(false);
    } else resetZoom();
  });
  resize.observe(pane);

  let imageGeneration=0;
  const dialog=el;
  function restoreReturnZoom(uid){
    const was=returnZoom;
    if(!was||was.uid!==uid||viewing.peek()!==uid||expandedRoot.peek())return;
    returnZoom=null;
    if(was.zoomed){z={...was.z,k:Math.max(fit,was.z.k)};apply(false);}else resetZoom();
  }
  function commit(uid,p,img,full) {
    img.classList.add('in');
    const same=box?.dataset.uid===uid;
    if(same)box.replaceChildren(img);
    else {
      // A pointer that started on the previous image must not finish as a
      // swipe or zoom gesture on this new image.
      for(const id of fingers.keys())if(pane.hasPointerCapture(id))pane.releasePointerCapture(id);
      fingers.clear();drag=null;pinch=null;
      size={w:p.w,h:p.h};
      const next=h('div.v-pic',{'data-uid':uid,style:{background:`#${p.color||'222'}`}},img);
      if(box)box.replaceWith(next);else pane.insertBefore(next,loadingNote);
      box=next;resetZoom();
    }
    shownUid.v=uid;shownConfirmed.v=full||!!(img.complete&&img.naturalWidth>0);
    if(full){
      restoreReturnZoom(uid);
      const i=index();
      if(pixelCount(p)<=PRELOAD_PIXELS)for(const d of [1,-1]){const near=list[i+d];if(near&&pixelCount(near)<=PRELOAD_PIXELS)fetchPicture(near.uid);}
    }
  }
  function thumb(uid,p) {
    const confirm=()=>{if(el===dialog&&dialog.open&&box?.dataset.uid===uid&&box.firstChild===img){shownConfirmed.v=!!(img.complete&&img.naturalWidth>0);}};
    const img=h('img',{src:`/thumb/${uid}`,alt:'',draggable:false,onload:confirm,onerror:()=>{img.style.visibility='hidden';confirm();}});
    commit(uid,p,img,false);
  }
  effect(() => {
    const uid=viewing.v, p=untracked(()=>get(uid));retry.v;
    if(returnZoom&&returnZoom.uid!==uid)returnZoom=null;
    const generation=++imageGeneration;
    if(!p)return;
    const img=fetchPicture(uid);
    const valid=()=>el===dialog&&dialog.open&&viewing.peek()===uid&&generation===imageGeneration;
    loadError.v=false;
    if(img.done&&!img.decode){loading.v=false;commit(uid,p,img,true);return;}
    loading.v=true;
    // On the first view show its thumbnail; on later requests keep the old
    // decoded picture until the new one is ready. All image-specific actions
    // are disabled meanwhile, so the visible old art cannot be mis-targeted.
    if(!box)thumb(uid,p);
    const ready=img.done?Promise.resolve().then(()=>img.decode()).catch(()=>{}).then(()=>img.complete&&img.naturalWidth>0):img.ready;
    ready.then(ok=>{
      if(!valid())return;
      if(ok)commit(uid,p,img,true);
      else{thumb(uid,p);loadError.v=true;}
      loading.v=false;
    });
  });
  effect(() => { changedAt.v; const p = get(viewing.v); if (viewing.v && (!p || (!!p.trashed !== trashScope))) untracked(gone); });

  function gone() {
    const i = Math.max(0,index());
    const group = expandedRoot.peek(), uid = viewing.peek();
    const next = list.filter(p => p.uid !== uid && get(p.uid) && !!get(p.uid).trashed === trashScope);
    if (next.length) { viewing.v = next[clamp(i,0,next.length-1)].uid; return; }
    if (!group && !trashScope&&scope!=='custom') {
      const same = groups.peek().get(familyRoot(uid));
      if (same?.length) { viewing.v = same[0].uid; return; }
    }
    if (group) {
      if (directGroup) { closeViewer(); return; }
      expandedRoot.v = null;
      const fallback = backState?.uid && get(backState.uid);
      backState = null;
      const remaining = scope==='browse'?found.peek():scope==='custom'?scopeUids.map(get).filter(p=>p&&!p.trashed):live();
      if (fallback && !fallback.trashed && fallback.uid !== uid) { viewing.v = fallback.uid; return; }
      if (remaining.length) { viewing.v = remaining[0].uid; return; }
    }
    closeViewer();
  }
  function bin() { const p = picture.peek(); if (!p) return; if (p.trashed) purge([p.uid]); else discard([p.uid]); }
  let last = null;
  effect(() => { const now = viewing.v; return () => { last = now; }; });
  function compare() {
    const other = get(last) || list[index() + 1] || list[index() - 1];
    if (other && other.uid !== viewing.peek()) openCompare(other, picture.peek()); else toast(t('比べる相手がありません'));
  }
  function keys(e) {
    if (e.isComposing||e.keyCode===229||e.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('button') && (e.key === ' ' || e.key === 'Enter')) return;
    const k = e.key.toLowerCase();
    if ([...document.querySelectorAll('dialog[open]')].at(-1) !== el) return; // something is open above
    if(singleShortcut(e)&&k==='q'&&el.querySelector('.queuepop:popover-open')){
      if(queueShortcut(el)){e.preventDefault();e.stopPropagation();return;}
    }
    if(document.querySelector('.pop:popover-open'))return;
    if(singleShortcut(e)){
      let handled=false;
      if(k==='m'&&!trashScope){el.querySelector('.film-group-toggle')?.click();handled=true;}
      else if(k==='b'&&expandedRoot.peek()){el.querySelector('.film-family')?.click();handled=true;}
      else if(k==='enter'&&!unsafe()&&groupDisplay.peek()&&!expandedRoot.peek()&&!trashScope){
        const entry=filmEntries.find(e=>e.count>1&&e.members?.some(p=>p.uid===viewing.peek()));
        const film=el.querySelector('.film');
        if(entry&&film){
          const current=[...film.querySelectorAll('.film-stack')].find(b=>b.dataset.uid===entry.pic.uid);
          if(current)current.click();
          else {const aw=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--recent-aw'))||54;openStack(entry,{px:film.scrollLeft,aw,width:film.clientWidth});}
          handled=true;
        }
      } else if(k==='q')handled=queueShortcut(el);
      if(handled){e.preventDefault();e.stopPropagation();return;}
    }
    const p = picture.peek();
    if((unsafe()&&['f','r','g','delete','backspace','c','s'].includes(k))||(fullUnsafe()&&['c','s'].includes(k))||(e.repeat&&['delete','backspace'].includes(k))){e.preventDefault();e.stopPropagation();return;}
    const act = { arrowright: () => step(1), arrowleft: () => step(-1), home: () => step(-1e9), end: () => step(1e9), f: () => favourite([p.uid], !p.fav), i: () => { info.v = !info.peek(); }, c: compare, s: () => download([p.uid]),
      delete: bin, backspace: bin, r: () => { reuse(p); closeViewer(); }, g: () => again(p), z: () => { const a = area(); toggleZoom(a.left + a.width / 2, a.top + a.height / 2); }, ' ': play }[k];
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
  }
  function play() {
    if (playing) { clearInterval(playing); playing = 0; toast(t('スライドショーを止めました'), { ms: 1200 }); return; }
    toast(t('スライドショー(スペースで停止)'), { ms: 1800 });
    playing = setInterval(() => { if(loading.peek())return; if (index() >= list.length - 1) { clearInterval(playing); playing = 0; } else step(1); }, 3500);
  }
});

// the neighbours, along the bottom
function film(openStack, backStack, consumeScroll, toggleGrouping) {
  let W=58,STACK_W=64,artWidth=54;
  let offsets = [0], offsetVersion = -1;
  const recalc = () => {
    const version=listChanged.peek(),css=getComputedStyle(document.documentElement);
    const aw=parseFloat(css.getPropertyValue('--recent-aw'))||54,gap=parseFloat(css.getPropertyValue('--recent-gap'))||4,right=parseFloat(css.getPropertyValue('--recent-right'))||6;
    const metricsChanged=aw!==artWidth||W!==aw+gap||STACK_W!==aw+gap+right;
    if(version===offsetVersion&&!metricsChanged)return false;
    artWidth=aw;W=aw+gap;STACK_W=aw+gap+right;offsetVersion=version;
    offsets = [0];
    for (const entry of filmEntries) offsets.push(offsets.at(-1) + (entry.count > 1 ? STACK_W : W));
    return metricsChanged;
  };
  const slotAt = x => {
    let a=0,b=offsets.length-1;
    while(a<b){const m=(a+b+1)>>1;if(offsets[m]<=x)a=m;else b=m-1;}
    return a;
  };
  const inner = h('div.film-in');
  let pendingFan=null,blockUntil=0,pressed=null,scrollIntent=0;
  const animations = new Set();
  function cancelFan() {
    pendingFan = null;
    for (const animation of animations) animation.cancel();
    animations.clear();
  }
  const box = h('div.film', { onclick: (e) => {
    const b=e.target.closest('[data-uid]'),p=pressed;pressed=null;
    if(e.detail>0&&(performance.now()<blockUntil||p?.cancelled||(p&&p.uid!==b?.dataset.uid)))return;
    const entry=b&&filmEntries.find(e=>e.pic.uid===b.dataset.uid);
    if (!entry) return;
    cancelFan();
    if(entry.count>1&&!expandedRoot.peek())blockUntil=performance.now()+280;
    if (entry.count > 1 && !expandedRoot.peek() && !calm.matches) {
      const rect = b.getBoundingClientRect();
      pendingFan = {root:entry.root, x:rect.left + rect.width/2};
    }
    openStack(entry,{px:box.scrollLeft,aw:artWidth,width:box.clientWidth});
  } }, inner);
  const cells = new Map();
  let previous = new Set(filmEntries.map(e => e.pic.uid));
  let previousSelection = viewing.peek(), previousGroup = expandedRoot.peek();
  let freshUid = null;
  let freshTimer = 0, renderVersion = 0;
  const paint = () => {
    const a = Math.max(0, slotAt(box.scrollLeft) - 6);
    const b = Math.min(list.length, slotAt(box.scrollLeft + box.clientWidth) + 7);
    const keep = new Set();
    for (let i = a; i < b; i++) {
      const entry = filmEntries[i], p = entry.pic;
      const cellKey = p.uid + ":" + entry.count + ":" + Boolean(expandedRoot.peek()) + ":" + Boolean(entry.outside);
      keep.add(cellKey);
      let c = cells.get(cellKey);
      if (!c) { cells.set(cellKey, c = h('button', { type: 'button', tabIndex: -1, 'data-uid': p.uid, 'aria-label': entry.outside ? t('絞り込み外（表示中）') : entry.count > 1 ? t('派生を展開') + ' ' + entry.count : expandedRoot.peek()?t(familyMemberLabel(p,expandedRoot.peek())):p.source_operation?t(familyMemberLabel(p,familyRoot(p.uid))):t('絵を見る'), title: entry.outside ? t('絞り込み外（表示中）') : entry.count > 1 ? t('派生を展開') + ' ' + entry.count : expandedRoot.peek()?t(familyMemberLabel(p,expandedRoot.peek())):p.source_operation?t(familyMemberLabel(p,familyRoot(p.uid))):t('絵を見る'), style: { background: `#${p.color || '333'}` } }, entry.count > 1 ? h('span.stack-deck',{'aria-hidden':'true'}) : null, h('img', { src: `/thumb/${p.uid}`, alt: '', decoding: 'async', draggable: false }), entry.count > 1 || expandedRoot.peek() ? h('span.stack-front',{'aria-hidden':'true'}) : null, entry.count > 1 ? h('span.film-count', {'aria-hidden':'true'}, countBadge(entry.count)) : expandedRoot.peek() ? h('span.film-kind', entry.outside ? t('対象外') : t(familyMemberLabel(p,expandedRoot.peek()))) : null)); if (entry.count > 1) c.classList.add('film-stack'); if (entry.count > 2) c.classList.add('stack-many'); inner.append(c); }
      c.style.transform = `translateX(${offsets[i]}px)`;
      c.classList.toggle('on', list[i]?.uid === viewing.peek());
      c.classList.toggle('film-new', p.uid === freshUid);
    }
    for (const [uid, c] of cells) if (!keep.has(uid)) { c.remove(); cells.delete(uid); }
  };
  function scrollAndPaint(x,done=()=>{},attempt=0,version=renderVersion,intent=scrollIntent){
    // Virtual overflow can update one frame late, or browser resize can
    // clamp scroll after our first assignment. Verify after layout. A real
    // pointer/wheel or a new render invalidates the retry, not the browser's
    // automatic scroll event.
    const target=()=>clamp(Math.max(0,typeof x==='function'?x():x),0,Math.max(0,offsets.at(-1)-box.clientWidth));
    if(Math.abs(target()-box.scrollLeft)>2)box.scrollLeft=target();
    paint();
    if(attempt>=3){done();return;}
    requestAnimationFrame(()=>{
      if(version!==renderVersion||intent!==scrollIntent||touchStart)return;
      if(Math.abs(target()-box.scrollLeft)>2)scrollAndPaint(x,done,attempt+1,version,intent);
      else done();
    });
  }
  function fan() {
    const origin = pendingFan;
    if (!origin || origin.root !== expandedRoot.peek()) return;
    pendingFan = null;
    if (calm.matches) return;
    for(const a of fanFamily(cells.values(),origin.x,box.getBoundingClientRect())){
      animations.add(a);a.finished.catch(()=>{}).finally(()=>animations.delete(a));
    }
  }
  let touchStart = null;
  box.addEventListener('pointerdown', e => { scrollIntent++;if(pendingFan)cancelFan();touchStart={x:e.clientX,y:e.clientY};if(e.isPrimary!==false)pressed={uid:e.target.closest('[data-uid]')?.dataset.uid,id:e.pointerId}; }, {passive:true});
  box.addEventListener('pointermove', e => {
    if (touchStart && Math.hypot(e.clientX-touchStart.x,e.clientY-touchStart.y) > 8) { touchStart = null; cancelFan(); }
  }, {passive:true});
  for (const name of ['pointerup','pointercancel']) box.addEventListener(name, e=>{touchStart=null;if(name==='pointercancel'&&pressed?.id===e.pointerId)pressed={...pressed,cancelled:true};}, {passive:true});

  box.addEventListener('scroll', () => requestAnimationFrame(paint), { passive: true });
  box.addEventListener('wheel', (e) => { scrollIntent++;cancelFan(); e.preventDefault(); box.scrollLeft += e.deltaY + e.deltaX; }, { passive: false });
  const stacked = computed(() => { listChanged.v;return filmEntries.some(e=>e.count>1); });
  effect(() => {
    viewing.v; listChanged.v;
    recalc();
    inner.style.width = `${offsets.at(-1)}px`;
    const uid = viewing.peek(), root = familyRoot(uid);
    const added = uid === previousSelection && previousGroup === expandedRoot.peek() && root ? filmEntries.find(e => !previous.has(e.pic.uid) && e.pic.source_uid && familyRoot(e.pic.uid) === root)?.pic : null;
    previous = new Set(filmEntries.map(e => e.pic.uid)); previousSelection = uid; previousGroup = expandedRoot.peek();
    if (added) {
      freshUid = added.uid; clearTimeout(freshTimer);
      freshTimer = setTimeout(() => { freshUid = null; paint(); }, 5000);
    }
    const version = ++renderVersion;
    requestAnimationFrame(() => {
      if (version !== renderVersion) return;
      const saved=consumeScroll();
      const restored=saved&&saved.aw===artWidth&&Math.abs(saved.width-box.clientWidth)<1?saved.px:null;
      const i = added ? filmEntries.findIndex(e => e.pic.uid === added.uid) : index();
      const position = offsets[Math.max(0,i)] || 0;
      const x = restored ?? (added ? position : position - box.clientWidth / 2 + artWidth/2);
      scrollAndPaint(x,fan);
    });
  });
  let lastWidth=0,lastRoot=expandedRoot.peek(),lastWindowW=innerWidth,lastWindowH=innerHeight;
  const centerCurrent=()=> (offsets[Math.max(0,index())]||0)-box.clientWidth/2+artWidth/2;
  const resize=new ResizeObserver(()=>{
    const root=expandedRoot.peek(),w=box.clientWidth,windowChanged=lastWindowW!==innerWidth||lastWindowH!==innerHeight;
    const stableScopeWidthChanged=!!lastWidth&&w!==lastWidth&&root===lastRoot;
    lastWidth=w;lastRoot=root;lastWindowW=innerWidth;lastWindowH=innerHeight;
    if(recalc()||windowChanged||stableScopeWidthChanged){
      renderVersion++;cancelFan();inner.style.width=`${offsets.at(-1)}px`;
      scrollAndPaint(centerCurrent);
    }else paint();
  });resize.observe(box);effect(()=>()=>{renderVersion++;resize.disconnect();cancelFan();clearTimeout(freshTimer);});
  return h('div.film-row', {class:()=>stacked.v?'film-row has-stacks':expandedRoot.v?'film-row has-labels':'film-row'},
    recentFamilyControls({toggleClass:'film-group-toggle',backClass:'film-family',hidden:trashScope,
      toggle:e=>{if(e?.detail>0&&performance.now()<blockUntil)return;cancelFan();toggleGrouping();},
      back:e=>{if(e?.detail>0&&performance.now()<blockUntil)return;cancelFan();blockUntil=performance.now()+280;backStack();},
      count:()=>{listChanged.v;return filmEntries.length;},expanded:()=>!!expandedRoot.v}),
    box);
}

// every tag leads to the other pictures that have it, and says what it means
function tagsOf(prompt) {
  return prompt.split(/([,\n]+)/).map((part) => {
    const w = part.trim();
    if (!w || /^[,\n]+$/.test(part) || w.length > 60) return part;
    const plain = w.replace(/^\(+|(:[\d.]+)?\)+$/g, '').toLowerCase();
    const name = lang === 'ja' ? tags.byTag.get(plain)?.ja[0] : '';
    return [part.match(/^\s*/)[0], h('button', { type: 'button', title: name ? `${name} ・ ${t('このタグの絵を探す')}` : t('このタグの絵を探す'), onclick: () => { clearFilters(); place.v = 'all'; query.v = `"${plain}"`; view.v = 'browse'; closeViewer(); } }, w)];
  });
}

function sidebar(picture,unsafe) {
  const more = signal(null);
  effect(() => { const uid = viewing.v; more.v = null; if (uid) detailsOf(uid).then((d) => { if (viewing.peek() === uid) more.v = d; }).catch(() => {}); });
  const line = (name, value, copy) => (value === null || value === undefined || value === '' ? null : h('div.fact', h('dt', name), h('dd', copy ? h('button', { type: 'button', title: t('コピー'), onclick: () => copyText(String(copy)) }, value) : value)));
  return h('aside.v-info', { 'aria-label': t('情報'),inert:unsafe }, () => {
    const p = picture.v;
    if (!p) return null;
    const d = more.v;
    const m = d?.params || {};
    return [
      p.trashed ? null : h('div.v-do',
        p.kind !== 'upscale' ? button('sliders', t('この設定で描く'), () => { reuse(p); closeViewer(); }, { class: 'btn primary', title: 'R' }) : null,
        h('div.v-grid',
          p.kind !== 'upscale' ? button('dice', t('もう1枚'), () => again(p), { title: t('同じ設定・別のシードで描く (G)'), 'aria-disabled': () => String(pictureBusy(p, 'again')) }) : null, p.kind !== 'upscale' ? button('wand', t('少し変える'), () => vary(p), { title: t('この絵を少し変えて描く'), 'aria-disabled': () => String(pictureBusy(p, 'vary')) }) : null,
          canUpscale(p) ? button('upscale', t('高精細化'), () => upscale(p), { title: t('1.5倍の大きさで細部を描き込む'), 'aria-disabled': () => String(pictureBusy(p, 'upscale')) }) : null,
          canEsrgan(p) ? button('upscale', t('4倍拡大・PNG'), () => esrgan(p), { title: 'RealESRGAN', 'aria-disabled': () => String(pictureBusy(p, 'esrgan')) }) : null,
          button('person', t('この子を描く'), () => { usePicture(p, 'ref', {newReference:true}); closeViewer(); }, { title: t('この子を別の場面で描く') }), button('pencil', t('一部を直す'), () => { usePicture(p, 'init', {edit:true}); closeViewer(); }, { title: t('下絵にする・一部を直す') }),
          button('folder', t('アルバム'), (e) => albumMenu(e.currentTarget, [p.uid])))),
      h('section', h('div.sec', h('h3', t('プロンプト')), iconButton('copy', t('コピー'), () => copyText(p.prompt), { class: 'ib tiny' })), p.prompt ? h('p.v-prompt', tagsOf(p.prompt)) : h('p.none', t('(記録なし)')),
        m.prefix ? h('p.fine', `+ ${m.prefix}`) : null, d?.negative && p.cfg > 1 ? h('p.fine', `${t('ネガティブ')}: ${d.negative}`) : null),
      p.loras.length ? h('section', h('h3', 'LoRA'), p.loras.map(([n, w]) => line(n, w))) : null,
      h('section', h('h3', t('設定')), h('dl', line(t('大きさ'), `${p.w} × ${p.h}`), line(t('シード'), p.seed, p.seed), line(t('ステップ'), m.hires_steps > 1 ? `${p.steps} + ${m.hires_steps}` : p.steps), p.cfg > 1 ? line('CFG', p.cfg) : null,
        line(t('サンプラー'), [p.sampler, p.scheduler].filter(Boolean).join(' / ')), line(t('モデル'), p.model), p.seconds ? line(t('かかった時間'), duration(p.seconds)) : null, m.ref_strength !== undefined ? line(t('参照の強さ'), m.ref_strength) : null, m.init_strength !== undefined && m.init ? line(t('描き直す強さ'), m.init_strength) : null)),
      h('section', h('h3', t('ファイル')), h('dl', line(t('日時'), when(p.created)), line(t('容量'), bytes(p.bytes)), d ? line(t('名前'), d.file, d.file) : null, d ? line(t('場所'), d.folder) : null, p.albums.length ? line(t('アルバム'), albums.v.filter((a) => p.albums.includes(a.id)).map((a) => a.name).join('、')) : null)),
      h('section.v-delete', button('trash', t('完全削除…'), () => purge([p.uid], !p.trashed), { class: 'btn quiet danger' })),
    ];
  });
}
