// The middle of the drawing view: the picture being drawn, or the one chosen from the strip beside it.
import { h, effect, computed, signal, t, duration, untracked, panel, calm as reducedMotion } from './core.js';
import { queue, progress, live, changedAt, pictures, on, toast, server, favourite, discard, queueAct, formTime, form, queueFeedback, online, api, failed, showQueueFeedback } from './store.js';
import { button, iconButton, popover } from './controls.js';
import { get, again, upscale, canUpscale, pictureMenu, reuse, download, facts, copyText, pictureRequests, pictureBusy } from './actions.js';
import { surprise } from './tags.js';
import { start, stopMenu } from './composer.js';
import { openViewer } from './viewer.js';
import { groupDisplay, groupedEntries, countBadge, familyRoot, newest, galleryEntries, familyMemberLabel, recentFamilyControls, fanFamily } from './families.js';

export const focus = signal(null);        // uid of a finished picture, or null: the one being drawn
let how = 'auto';                         // auto: each picture as it is finished, live: always the drawing, pinned: the user's choice
export function look(uid, way) { how = way; focus.v = uid; }
const arriving = signal(false);           // a picture is finished but not in the list yet: keep showing its last preview
let before = null;                        // {uid, canvas}: that preview, to lie under the picture until it has loaded
export const pin = (uid) => look(uid, uid === live()[0]?.uid ? 'auto' : 'pinned');
// The expanded recent strip is a local view, not a modal or a change of
// persisted grouping preference. Explicit expansion can show the whole live
// family, while ordinary recents retain their original 80-picture/group cap.
const homeFamily=signal(null);
const homeMembers=computed(()=>{
  changedAt.v;const root=homeFamily.v;
  return root?live().filter(p=>familyRoot(p.uid)===root).sort(newest):[];
});
const homeEntries=computed(()=>{
  changedAt.v;const all=live(),enabled=groupDisplay.v,root=homeFamily.v;
  if(enabled&&root){
    return galleryEntries(homeMembers.v).map(e=>({...e,label:familyMemberLabel(e.pic,root)}));
  }
  return groupedEntries(enabled?all:all.slice(0,80),enabled).slice(0,80);
});
let closeFamilyView=null;
export function closeHomeFamily(){
  if(!homeFamily.peek())return false;
  if(closeFamilyView)closeFamilyView();else homeFamily.v=null;
  return true;
}
export function moveHome(by){
  const uid=focus.peek(), hadFocus=!!document.activeElement?.closest('.strip .mini');
  const follow=()=>{if(hadFocus)requestAnimationFrame(()=>document.querySelector('.strip .mini[aria-current="true"]')?.focus({preventScroll:true}));};
  if(!groupDisplay.peek()){const all=live(),i=all.findIndex(p=>p.uid===uid);if(i>=0&&all[i+by]){focus.v=all[i+by].uid;follow();}return;}
  const entries=homeEntries.peek();
  const index=entries.findIndex(e=>e.members.some(p=>p.uid===uid));
  if(index<0)return;
  const next=entries[index+by];
  if(next){homeFamily.peek()?look(next.pic.uid,'pinned'):pin(next.pic.uid);follow();}
}
effect(()=>{
  const enabled=groupDisplay.v,root=homeFamily.v,members=homeMembers.v;
  if(!root)return;
  if(!enabled||!members.length){closeHomeFamily();if(focus.peek()&&!live().some(p=>p.uid===focus.peek()))look(live()[0]?.uid||null,'pinned');return;}
  // A currently viewed family member may be removed from another screen or
  // device. Stay within the surviving family; do not auto-select unrelated art.
  const uid=focus.peek();
  if(uid&&!live().some(p=>p.uid===uid))look(members[0].uid,'pinned');
});
const STAGES = { wait: '順番を待っています', load: '準備しています', draw: '描いています', decode: '仕上げています', upscale: '4倍拡大しています', upscale_save: 'PNGを保存しています', upscale_done: '4倍拡大が完了しました' };
function stageLabel(p) {
  if (!p) return t(STAGES.load);
  const where = p.passes > 1 && p.stage === 'draw' ? (p.pass > 1 ? t('仕上げ') : t('下描き')) : t(STAGES[p.stage] || STAGES.draw);
  return p.stage === 'upscale' && p.total
    ? `${where} ${p.step}/${p.total} ${t('タイル')}`
    : p.total && p.stage === 'draw' ? `${where} ${Math.min(p.step + 1, p.total)}/${p.total}` : where;
}

// how far it is and the seconds left, moved on between the reports of the server
let calm = {};                            // what was shown last: the number does not go up again for a little
export function fraction() {
  const p = progress.peek();
  if (!p) return [0, null];
  if (p.stage === 'upscale_done') return [1, null];
  if (p.stage === 'upscale' || p.stage === 'upscale_save') {
    return [p.total > 0 ? Math.min(p.step / p.total, 0.99) : null, null];
  }
  if (!p.time) return [0, null];
  const since = (performance.now() - p.at) / 1000;
  const [begun, part, rest, sure] = p.time;
  const into = begun + since;
  let left = Math.max(part - into, into * 0.1) + rest * (sure + Math.max(into, part)) / (sure + part); // left() in timing.py
  const was = calm.id === p.id ? calm : { left: 0, done: 0 };
  if (left > was.left && left < was.left * 1.15 + 0.5) left = was.left || left;
  const spent = p.elapsed + since;
  calm = { id: p.id, left, done: Math.max(was.done, Math.min(spent / (spent + left), 0.99)) };
  return [calm.done, left];
}
export function paintProgress(bar, f) {
  bar.classList.toggle('indeterminate', f === null);
  bar.style.transform = f === null ? '' : `scaleX(${f})`;
}
// one slow clock for everything that moves while drawing: four small updates a second, none when idle
const beats = new Set();
let clock = 0;
effect(() => {
  const busy = !!queue.v.current;
  if (busy && !clock) clock = setInterval(() => { if (document.visibilityState === 'visible') for (const f of beats) f(); }, 250);
  if (!busy && clock) { clearInterval(clock); clock = 0; for (const f of beats) f(); }
});
export const beat = (fn) => { beats.add(fn); fn(); return () => beats.delete(fn); };

// A compact readout for the picture viewer (including when its information panel is hidden).
// One status row only while work, a receipt or an outcome exists.
export function viewerQueueStatus() {
  const bar = h('i');
  const percent = h('span.v-queue-percent');
  const active = computed(() => !!(queue.v.current || queue.v.count));
  const visible = active;
  const note = computed(() => pictureRequests.v.size ? t('送信中…') : queueFeedback.v?.text || '');
  const label = computed(() => {
    const q = queue.v, p = progress.v;
    if (!online.v && active.v) return t('接続が切れました');
    if (q.current?.canceling) return t('中止中');
    if (q.current) return stageLabel(p?.id === q.current.id ? p : null);
    if (q.count) return q.paused ? t('一時停止中') : t('順番を待っています');
    return '';
  });
  function refresh() {
    const q = queue.peek(), p = progress.peek();
    if (!q.current) { percent.textContent = ''; paintProgress(bar, 0); return; }
    // No invented percentage when the engine has not reported either timing or tile counts.
    const known = online.peek() && p?.id === q.current.id && (p.time || (p.stage.startsWith('upscale') && p.total) || p.stage === 'upscale_done');
    const [f] = known ? fraction() : [null, null];
    paintProgress(bar, f);
    percent.textContent = f === null ? '…' : `${Math.floor(f * 100)}%`;
  }
  effect(() => { queue.v; progress.v; online.v; refresh(); });
  effect(() => beat(refresh));
  const announcement = h('span.v-queue-live', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, () => note.v);
  const feedback = h('div.v-feedback', { hidden: () => !note.v, class: () => `v-feedback ${queueFeedback.v?.kind === 'error' ? 'bad' : ''}`, 'aria-hidden': 'true' }, () => note.v);
  const row = h('div.v-queue', { hidden: () => !visible.v },
    h('div.v-queue-state',
      h('div.v-queue-line', h('span.v-queue-label', { title: () => label.v, class: () => `v-queue-label ${!active.v && queueFeedback.v?.kind === 'error' ? 'bad' : ''}` }, () => label.v), percent),
      h('div.v-queue-track', { hidden: () => !queue.v.current }, bar)),
    button('clock', () => t('待ち {n}枚', { n: queue.v.count }), (e) => openQueue(e.currentTarget, { side: 'above' }),
      { class: 'btn v-queue-open', disabled: () => !active.v || !online.v, title: t('待ち列を見る')+' (Q)', 'aria-keyshortcuts':'Q' }));
  return { row, announcement, feedback };
}

export function stage() {
  const shown = computed(() => { changedAt.v; return focus.v && pictures.byId.get(focus.v) && !pictures.byId.get(focus.v).trashed ? focus.v : null; });
  const drawing = computed(() => !!queue.v.current);
  const mode = computed(() => (shown.v ? 'picture' : drawing.v || arriving.v ? 'live' : 'empty'));
  return h('main.stage', { id: 'stage' },
    () => (mode.v === 'live' ? untracked(liveFrame) : mode.v === 'picture' ? untracked(() => pictureFrame(shown)) : untracked(empty)),
    () => (mode.v === 'picture' && drawing.v ? h('button.back', { type: 'button', onclick: () => {closeHomeFamily();look(null,'live');} }, h('i.pulse'), t('描いている絵を見る')) : null));
}

function frame(w, hgt, ...kids) {
  return h('div.frame', { style: { '--w': w, '--h': hgt } }, kids);
}

// the preview is tiny (an eighth of the picture's size): enlarge it softly, once per step
async function soften(url) {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob);
  const k = bmp.width > 256 ? 1 : 5;
  const c = h('canvas', { width: bmp.width * k, height: bmp.height * k });
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  if (k > 1) g.filter = 'blur(3px)';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

export const sketch = signal(null);       // {job, canvas}: the latest preview, fetched once for everybody who shows it
let wanted = '';
effect(() => {
  const p = progress.v, epoch = queue.v.epoch || '';
  if (!p) { wanted = ''; sketch.v = null; return; }
  if (sketch.peek() && sketch.peek().job !== p.id) sketch.v = null;
  const id = `${p.id}/${p.preview}`, key = `${epoch}/${id}`;
  if (!p.preview || key === wanted) return;
  wanted = key;
  soften(`/preview/${id}`).then((canvas) => { if (key === wanted) sketch.v = { job: p.id, canvas }; }).catch(() => {});
});
export const copySketch = (from) => { const c = h('canvas', { width: from.width, height: from.height }); c.getContext('2d').drawImage(from, 0, 0); return c; };

function liveFrame() {
  const layer = h('div.layers');
  const bar = h('i');
  const label = h('span');
  const time = h('span.time');
  const job = signal(untracked(() => queue.v.current));
  effect(() => { if (queue.v.current) job.v = queue.v.current; });
  const size = computed(() => (job.v ? `${job.v.w},${job.v.h}` : ''));
  effect(() => {
    const s = sketch.v;
    if (!s) { if (!arriving.peek()) layer.replaceChildren(); return; }
    layer.append(copySketch(s.canvas));
    while (layer.children.length > 2) layer.firstChild.remove();
  });
  effect(() => {
    const p = progress.v;
    if (!p) return;
    label.textContent = stageLabel(p);
  });
  const off = beat(() => { const [f, left] = fraction(); paintProgress(bar, f); time.textContent = left ? t('残り約{x}', { x: duration(Math.ceil(left)) }) : ''; });
  effect(() => off);
  return h('div.stage-in',
    () => { const [w, hgt] = size.v.split(',').map(Number); return w ? untracked(() => frame(w, hgt, h('div.sheet'), layer, h('div.bar', bar))) : null; },
    h('div.caption', h('div.words', h('p', () => job.v?.prompt || ''), h('small', label, time)),
      h('div.acts', () => (queue.v.count ? h('button.btn', { type: 'button', onclick: (e) => openQueue(e.currentTarget) }, t('待ち {n}枚', { n: queue.v.count })) : null), button('stop', t('止める'), stopMenu))));
}

function pictureFrame(shown) {
  const box = h('div.slot');
  effect(() => {
    const p = get(shown.v);
    if (!p) return;
    const img = h('img', { alt: p.prompt.slice(0, 120), draggable: true });
    const f = frame(p.w, p.h, h('div.sheet', { style: { background: `#${p.color || '222'}` } }), before?.uid === p.uid ? h('div.under', copySketch(before.canvas)) : h('img.under', { src: `/thumb/${p.uid}`, alt: '' }), img);
    f.style.setProperty('--glow', `#${p.color || '444'}`);
    f.addEventListener('click', () => openViewer(live(), p.uid, f));
    img.src = `/img/${p.uid}`;
    img.decode().then(() => f.classList.add('ready')).catch(() => f.classList.add('ready'));
    box.replaceChildren(f);
  });
  const p = computed(() => { changedAt.v; return get(shown.v) || { prompt: '', loras: [], albums: [] }; });
  return h('div.stage-in',
    box,
    h('div.caption',
      h('div.words', h('p', { title: () => p.v.prompt, onclick: () => copyText(p.peek().prompt) }, () => p.v.prompt || t('(プロンプトの記録なし)')), h('small', () => [facts(p.v), p.v.seed !== null && p.v.seed !== undefined ? `${t('シード')} ${p.v.seed}` : ''].filter(Boolean).join(' ・ '))),
      h('div.acts',
        iconButton('heart', t('お気に入り (F)'), () => favourite([p.peek().uid], !p.peek().fav), { class: () => (p.v.fav ? 'ib fav on' : 'ib fav') }),
        () => p.v.kind !== 'upscale' ? button('dice', t('もう1枚'), () => again(p.peek()), { title: t('同じ設定・別のシードで描く (G)'), 'aria-disabled': () => String(pictureBusy(p.v, 'again')) }) : null,
        () => (canUpscale(p.v) ? button('upscale', t('高精細化'), () => upscale(p.peek()), { title: t('1.5倍の大きさで細部を描き込む'), class: 'btn wide-only', 'aria-disabled': () => String(pictureBusy(p.v, 'upscale')) }) : null),
        () => p.v.kind !== 'upscale' ? iconButton('sliders', t('この設定を読み込む (R)'), () => reuse(p.peek()), { class: 'ib wide-only' }) : null,
        iconButton('down', t('保存 (S)'), () => download([p.peek().uid])),
        iconButton('trash', t('ゴミ箱へ (Del)'), () => remove(p.peek().uid), { class: 'ib wide-only' }),
        iconButton('more', t('そのほか'), (e) => pictureMenu(e.currentTarget, p.peek())))));
}
export function remove(uid) {
  const family=homeFamily.peek(),members=homeMembers.peek();
  const list=family&&members.some(p=>p.uid===uid)?members:live();
  const i=list.findIndex(p=>p.uid===uid),next=list[i+1]||list[i-1];
  if(focus.peek()===uid){
    if(next)look(next.uid,'pinned');
    else if(family){closeHomeFamily();look(live().find(p=>p.uid!==uid)?.uid||null,'pinned');}
    else look(null,'pinned');
  }
  discard([uid]);
}

const EXAMPLES = [['夕焼けの屋上', '1girl, solo, silver hair, long hair, blue eyes, serafuku, rooftop, sunset, cityscape, wind, floating hair, looking at viewer, light smile, upper body'],
  ['雨上がりの街', '1girl, solo, bob cut, black hair, yellow raincoat, puddle, reflection, street, umbrella, neon lights, night, looking up, wide shot'],
  ['魔女の書斎', '1girl, solo, witch hat, robe, red hair, braid, green eyes, library, candle, open book, black cat, magic circle, cinematic lighting, cowboy shot'],
  ['人のいない風景', 'no humans, scenery, japanese architecture, engawa, garden, hydrangea, rain, wind chime, soft lighting, wide shot']];
function empty() {
  const go = (text) => { form.prompt.v = text; start({ count: 1, repeat: false }); };
  return h('div.stage-in.blank', h('div.hello',
    h('div.die', { 'aria-hidden': 'true' }, Array.from({ length: 16 }, (_, i) => h('i', { style: { '--i': i } }))),
    h('h2', t('最初の 1 枚を描きましょう')),
    h('p', () => {
      const metal = server.v.computer.platform === 'darwin';
      if (formTime.v) return t(metal ? 'Mac の Metal で高速に描きます。1 枚あたり約{x}です。' : 'このパソコンだけで描きます。1 枚あたり約{x}です。', { x: duration(formTime.v) });
      return metal ? t('Mac の Metal で高速に描きます。') : t('{x} だけで描きます。', { x: server.v.computer.cpu });
    }),
    h('div.examples', EXAMPLES.map(([name, text]) => h('button', { type: 'button', onclick: () => go(text) }, h('b', t(name)), h('span', text)))),
    button('dice', t('おまかせで描く'), () => go(surprise()), { class: 'btn' })));
}

// --- the strip: what is being drawn, and what was drawn lately ---
export function strip() {
  const bar = h('i');
  const off = beat(() => { paintProgress(bar, fraction()[0]); });
  const small = h('canvas');
  effect(() => { const s = sketch.v; if (s) { small.width = s.canvas.width; small.height = s.canvas.height; small.getContext('2d').drawImage(s.canvas, 0, 0); } else small.width = 0; });
  const list = h('div.strip-list');
  const nodes = new Map();
  const recentEntries=homeEntries;
  const currentEntries=computed(()=>new Map(recentEntries.v.map(e=>[e.pic.uid,e])));
  const motions=new Set();
  let pendingFan=null,returnScroll=null,pendingRestore=null,blockUntil=0,expectedScroll=null,pressed=null,returnHow=null;
  let frameVersion=0;
  function cancelFan(){for(const a of motions)a.cancel();motions.clear();pendingFan=null;}
  function closeFamily(event=null){
    if(!homeFamily.peek()||(event?.detail>0&&performance.now()<blockUntil))return;
    const strip=list.closest('.strip');
    cancelFan();pendingRestore=returnScroll&&{...returnScroll,focus:!!strip?.contains(document.activeElement)};returnScroll=null;
    if(returnHow==='auto'&&focus.peek()===live()[0]?.uid)look(focus.peek(),'auto');
    returnHow=null;
    blockUntil=performance.now()+280;homeFamily.v=null;
  }
  closeFamilyView=closeFamily;
  function openRecent(uid,source,event=null){
    if(event?.detail>0){const p=pressed;pressed=null;if(performance.now()<blockUntil||p?.cancelled||(p&&p.uid!==uid))return;}
    const entry=currentEntries.peek().get(uid);
    if(!entry)return;
    if(entry.count>1&&!homeFamily.peek()){
      const strip=source.closest('.strip'),rect=source.getBoundingClientRect();
      returnScroll=strip?{left:strip.scrollLeft,top:strip.scrollTop,uid,root:entry.root}:null;returnHow=how;
      pendingRestore=null;cancelFan();
      if(!reducedMotion.matches)pendingFan={root:entry.root,x:rect.left+rect.width/2};
      blockUntil=performance.now()+280;
      const current=focus.peek();
      look(entry.members.some(p=>p.uid===current)?current:uid,'pinned');
      homeFamily.v=entry.root;
    }else if(homeFamily.peek())look(uid,'pinned');
    else pin(uid);
  }
  effect(()=>{ // only what changed is touched
    const recent=recentEntries.v,expanded=!!homeFamily.v&&groupDisplay.v;
    const keep=new Set(recent.map(e=>e.pic.uid));
    for(const [uid,el] of nodes)if(!keep.has(uid)){el.remove();nodes.delete(uid);}
    recent.forEach((entry,i)=>{
      const p=entry.pic,n=entry.count;
      let el=nodes.get(p.uid);
      if(!el){
        el=h('button.mini',{type:'button',title:p.prompt,'data-uid':p.uid,
          onclick:e=>openRecent(p.uid,e.currentTarget,e),
          ondblclick:e=>{if(performance.now()>=blockUntil&&currentEntries.peek().get(p.uid)?.count===1)openViewer(live(),p.uid);},
          oncontextmenu:e=>{e.preventDefault();if(performance.now()<blockUntil)return;const row=currentEntries.peek().get(p.uid);if(row?.count>1)openRecent(p.uid,e.currentTarget);else if(get(p.uid)&&!get(p.uid).trashed)pictureMenu(e.currentTarget,get(p.uid));}},
          h('span.stack-deck',{'aria-hidden':'true'}),h('img',{src:`/thumb/${p.uid}`,alt:'',loading:'lazy',decoding:'async'}),h('span.stack-front',{'aria-hidden':'true'}),h('span.group-count',{hidden:true,'aria-hidden':'true'}),h('span.home-family-kind',{hidden:true,'aria-hidden':'true'}));
        nodes.set(p.uid,el);
      }
      const badge=el.querySelector('.group-count'),kind=el.querySelector('.home-family-kind');
      badge.hidden=n<2;badge.textContent=n>1?countBadge(n):'';
      kind.hidden=!expanded;kind.textContent=expanded?t(entry.label||'派生'):'';
      el.classList.toggle('group-stack',n>1);el.classList.toggle('stack-many',n>2);el.classList.toggle('home-family-member',expanded);
      el.setAttribute('aria-label',n>1?t('派生を展開')+' '+n+' · '+p.prompt.slice(0,100):(expanded?t(entry.label||'派生')+' · ':'')+p.prompt);
      el.title=n>1?t('派生を展開')+' '+n:expanded?t(entry.label||'派生')+' · '+p.prompt:p.prompt;
      el.style.background=`#${p.color||'333'}`;el.classList.toggle('fav',!!p.fav);
      if(list.children[i]!==el)list.insertBefore(el,list.children[i]||null);
    });
  });
  let lastFocus=null,lastRoot=null,lastSelected=null;
  effect(()=>{
    const now=focus.v,entries=currentEntries.v,root=homeFamily.v;
    let selectedNode=null;
    for(const [uid,el] of nodes){
      const current=entries.get(uid)?.members.some(p=>p.uid===now);
      el.setAttribute('aria-current',current?'true':'false');if(current)selectedNode=el;
    }
    const changed=now!==lastFocus||root!==lastRoot||selectedNode!==lastSelected;
    lastFocus=now;lastRoot=root;lastSelected=selectedNode;
    if(!changed&&!pendingFan&&!pendingRestore)return;
    const version=++frameVersion;
    requestAnimationFrame(()=>{
      if(version!==frameVersion)return;
      const strip=list.closest('.strip');if(!strip)return;
      if(pendingRestore){
        const saved=pendingRestore;pendingRestore=null;strip.scrollLeft=saved.left;strip.scrollTop=saved.top;
        if(saved.focus){
          const representative=[...entries.values()].find(e=>e.root===saved.root);
          const target=nodes.get(representative?.pic.uid||saved.uid)||selectedNode;
          if(target?.isConnected)target.focus({preventScroll:true});
        }
      }
      if(selectedNode?.isConnected){
        const rect=strip.getBoundingClientRect(),r=selectedNode.getBoundingClientRect();
        const left=Math.max(rect.left,(strip.querySelector('.recent-family-controls')?.getBoundingClientRect().right||rect.left)+4);
        if(strip.scrollWidth>strip.clientWidth){if(r.left<left)strip.scrollLeft+=r.left-left;else if(r.right>rect.right)strip.scrollLeft+=r.right-rect.right;}
        if(strip.scrollHeight>strip.clientHeight){if(r.top<rect.top)strip.scrollTop+=r.top-rect.top;else if(r.bottom>rect.bottom)strip.scrollTop+=r.bottom-rect.bottom;}
      }
      expectedScroll={left:strip.scrollLeft,top:strip.scrollTop};
      const origin=pendingFan;pendingFan=null;
      if(!origin||origin.root!==homeFamily.peek()||reducedMotion.matches)return;
      for(const a of fanFamily(nodes.values(),origin.x,strip.getBoundingClientRect())){
        motions.add(a);a.finished.catch(()=>{}).finally(()=>motions.delete(a));
      }
    });
  });
  effect(() => off);
  const roll = (e) => { // it lies on its side: an ordinary mouse wheel moves it, too
    const el = e.currentTarget;
    if (innerWidth <= 860 || e.ctrlKey || el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    el.scrollLeft += e.deltaY * (e.deltaMode ? 24 : 1);
  };
  const stripEl=h('aside.strip',{'aria-label':t('最近の絵'),class:()=>homeFamily.v?'strip home-family':'strip',onwheel:roll,onpointerdown:e=>{if(e.isPrimary!==false)pressed={uid:e.target.closest('[data-uid]')?.dataset.uid||null,id:e.pointerId};},onpointercancel:e=>{if(pressed?.id===e.pointerId)pressed={...pressed,cancelled:true};},
    onfocusin:e=>{const target=e.target;if(!target.matches('.mini,.waiting'))return;
      requestAnimationFrame(()=>{if(document.activeElement!==target||!target.isConnected)return;
        const controls=stripEl.querySelector('.recent-family-controls'),r=target.getBoundingClientRect(),left=controls.getBoundingClientRect().right+4;
        if(r.left<left&&stripEl.scrollWidth>stripEl.clientWidth)stripEl.scrollLeft+=r.left-left;
      });},
    onscroll:()=>{if(pendingFan||pendingRestore)return;if(expectedScroll&&Math.abs(stripEl.scrollLeft-expectedScroll.left)<1&&Math.abs(stripEl.scrollTop-expectedScroll.top)<1){expectedScroll=null;return;}expectedScroll=null;cancelFan();}},
    recentFamilyControls({toggleClass:'strip-group-toggle',backClass:'strip-family-back',
      toggle:e=>{if(e?.detail>0&&performance.now()<blockUntil)return;if(groupDisplay.peek())closeFamily();groupDisplay.v=!groupDisplay.peek();},
      back:closeFamily,count:()=>homeMembers.v.length,expanded:()=>!!homeFamily.v}),
    () => (queue.v.count ? h('button.waiting', { type: 'button', onclick: (e) => openQueue(e.currentTarget), title: t('待ち列を見る') }, h('b', queue.v.count), h('span', queue.v.paused ? t('停止中') : t('待ち'))) : null),
    () => (queue.v.current ? h('button', { type: 'button', class: () => (focus.v ? 'mini doing' : 'mini doing on'), title: t('描いている絵'), onclick:e=>{if(e.detail>0&&performance.now()<blockUntil)return;closeHomeFamily();look(null,'live');} }, small, h('div.bar', bar)) : null),
    list);
  let priorWidth=0;const controls=stripEl.querySelector('.recent-family-controls');
  const widthObserver=new ResizeObserver(()=>{const w=stripEl.clientWidth;if(priorWidth&&w!==priorWidth)cancelFan();priorWidth=w;
    stripEl.style.setProperty('--recent-controls-width',controls.offsetWidth+'px');});
  widthObserver.observe(stripEl);widthObserver.observe(controls);effect(()=>()=>widthObserver.disconnect());
  return stripEl;
}

// Q only opens or closes the ordinary queue readout. No job action is
// performed by the shortcut; it works against the currently interactive view.
export function queueShortcut(host=document) {
  const pop=host.querySelector('.queuepop:popover-open');
  if(pop){pop.hidePopover();return true;}
  if(!queue.peek().current&&!queue.peek().count){toast(t('待っているものはありません'));return true;}
  if(!online.peek())return false;
  const anchor=host.querySelector(host===document?'#app > .bar button.now':'.v-queue-open');
  if(!anchor||anchor.disabled||!anchor.getClientRects().length)return false;
  anchor.click();return true;
}

export const openQueue = panel((anchor, { side = 'below' } = {}) => {
  const all = h('span.dim');              // until everything is drawn
  const tell = () => {
    const { left, current } = queue.peek();
    const now = current ? fraction()[1] : 0;
    const waiting = left * (progress.peek()?.pace ?? 1); // if this one takes longer than expected, they will, too
    all.textContent = left === null || now === null || !(waiting + now) ? '' : t('残り約{x}', { x: duration(Math.ceil(waiting + now)) });
  };
  effect(() => { queue.v; tell(); });
  effect(() => beat(tell));
  const cancelling = signal(new Set());
  const removeWaiting = async (id) => {
    if (cancelling.peek().has(id)) return;
    cancelling.v = new Set([...cancelling.peek(), id]);
    try {
      const result = await api('/api/queue', { action: 'cancel_waiting', job: id });
      const text = result.current?.id === id ? t('作成が始まりました。待ち列からは取り消せません') : t('待ち列から外しました');
      showQueueFeedback('cancelled', text, result.current?.id === id ? null : id);
      if (!document.querySelector('.viewer[open]')) toast(text);
    } catch (e) {
      if (!document.querySelector('.viewer[open]')) failed(e); showQueueFeedback('error', e.message || t('待ちを取り消せませんでした'), null, 8000);
    } finally {
      const next = new Set(cancelling.peek()); next.delete(id); cancelling.v = next;
    }
  };
  const clearWaiting = async () => {
    try {
      const result = await api('/api/queue', { action: 'clear' });
      const text = result.count ? t('待ち列を更新しました') : t('待ちをすべて取り消しました');
      showQueueFeedback('cancelled', text); if (!document.querySelector('.viewer[open]')) toast(text);
    } catch (e) {
      if (!document.querySelector('.viewer[open]')) failed(e); showQueueFeedback('error', e.message || t('待ちを取り消せませんでした'), null, 8000);
    }
  };
  const pop = popover(anchor, h('div.queuebox',
    h('div.sec', h('h3', () => t('待ち {n}枚', { n: queue.v.count })), all, h('span.fill'),
      () => button(queue.v.paused ? 'play' : 'pause', queue.v.paused ? t('再開') : t('一時停止'), () => queueAct(queue.v.paused ? 'resume' : 'pause')),
      iconButton('x', t('閉じる'), () => pop.close())),
    h('div.jobs', () => (queue.v.waiting.length ? queue.v.waiting.map((j) => h('div.job', h('span.shape', { style: { 'aspect-ratio': `${j.w}/${j.h}` } }), h('span', j.prompt || t('(プロンプトなし)')),
      iconButton('bolt', t('次に描く'), () => queueAct('first', j.id), { class: 'ib tiny' }), iconButton('x', t('取り消す'), () => removeWaiting(j.id), { class: 'ib tiny', disabled: () => cancelling.v.has(j.id) }))) : h('p.none', t('待っているものはありません')))),
    h('div.actions', button('trash', t('待ちをすべて取り消す'), clearWaiting, { disabled: () => !queue.v.count }))), { side, align: 'end', cls: 'queuepop' });
  effect(() => { if (!queue.v.current && !queue.v.count) pop.close(); });
});

// Finished pictures stay in view while the next one is drawn in the strip; whoever wants to watch clicks it there.
document.addEventListener('drawing', (e) => { if (e.detail.idle&&!homeFamily.peek()) look(null,'auto'); });
on('done', async (d) => {
  if (sketch.peek()?.job === d.id) before = { uid: d.uid, canvas: sketch.peek().canvas };
  arriving.v = true;
  for (let i = 0; i < 100 && !pictures.byId.has(d.uid); i++) await new Promise((r) => { setTimeout(r, 15); });
  if (how === 'auto' || (how === 'live' && !queue.peek().current)) look(d.uid, 'auto');
  arriving.v = false;
});
on('failed', (d) => !document.querySelector('.viewer[open]') && toast(d.paused ? `${d.message} ${t('(待ち列を止めました)')}` : d.message, { kind: 'bad', ms: 12000 }));
on('cancelled', () => !document.querySelector('.viewer[open]') && toast(t('中止しました'), { ms: 1800 }));
