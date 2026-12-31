// Two pictures against each other: a curtain between them, or side by side, zoomed together.
import { h, effect, signal, icon, t, clamp, stored, panel, onClose } from './core.js';
import { iconButton, segmented } from './controls.js';
import { settingsOf } from './actions.js';

const NAMES = { prompt: 'プロンプト', seed: 'シード', steps: 'ステップ', cfg: 'CFG', sampler: 'サンプラー', scheduler: 'スケジューラー', loras: 'LoRA', width: '幅', height: '高さ', hires_steps: '仕上げのステップ', hires_sigma: '仕上げの描き直し',
  hires_ratio: '1 段目の大きさ', hires: '二段階で描く', ref: '参照画像', ref_strength: '参照の強さ', ref_mode: '参照するもの', init: '下絵', init_strength: '描き直す強さ', flow_shift: 'Flow shift', eta: 'Eta', prefix: '品質タグ', negative: 'ネガティブ', cache: '計算の省略' };

export const openCompare = panel((a, b) => {
  const end = onClose();
  const mode = signal(stored('compare') || 'curtain');
  const cut = signal(50);
  // A shared zoom factor relative to each image's fit, and a normalized
  // focus coordinate. Independent fitting preserves each original aspect.
  let z = { k: 1, x: 0, y: 0 };
  const zoom = signal(100);
  const pic = (p, cls) => h(`div.c-pic.${cls}`, h('img', { src: `/img/${p.uid}`, alt: '', draggable: false }));
  const one = pic(a, 'a'), two = pic(b, 'b');
  const handle = h('button.c-cut', {type:'button', role:'slider', 'aria-label':t('比較の境界'), 'aria-valuemin':0, 'aria-valuemax':100, 'aria-valuenow':()=>Math.round(cut.v),
    onkeydown:e=>{const delta={ArrowLeft:-2,ArrowRight:2,Home:-100,End:100}[e.key];if(delta!==undefined){e.preventDefault();cut.v=clamp(cut.peek()+delta,0,100);}}},
    h('span', icon('compare', 18)));
  const stage = h('div.c-stage', one, two, handle, h('span.c-tag.a', 'A'), h('span.c-tag.b', 'B'));
  const layout = (node, p) => {
    const box=node.getBoundingClientRect(), fit=Math.min(box.width/Math.max(1,p.w),box.height/Math.max(1,p.h));
    return {box,w:Math.max(1,p.w*fit),h:Math.max(1,p.h*fit)};
  };
  const geom=()=>[layout(one,a),layout(two,b)];
  const maxOffset=(g,axis,k)=>Math.max(0,(g[axis]*k-(axis==='w'?g.box.width:g.box.height))/2)/(g[axis]*k);
  function apply() {
    const gs=geom();
    for(const [axis,coord] of [['w','x'],['h','y']]){
      const limit=Math.max(...gs.map(g=>maxOffset(g,axis,z.k)));
      z[coord]=clamp(z[coord],-limit,limit);
    }
    gs.forEach((g,i)=>{
      const x=clamp(z.x,-maxOffset(g,'w',z.k),maxOffset(g,'w',z.k));
      const y=clamp(z.y,-maxOffset(g,'h',z.k),maxOffset(g,'h',z.k));
      Object.assign([one,two][i].firstChild.style,{width:`${g.w}px`,height:`${g.h}px`,transform:`translate(-50%, -50%) translate(${x*g.w*z.k}px, ${y*g.h*z.k}px) scale(${z.k})`});
    });
    zoom.v=Math.round(z.k*100);
    stage.classList.toggle('zoomed',z.k>1.01);
  }
  const geomAt=(cx)=>{const gs=geom();const boundary=mode.peek()==='side'?gs[1].box.left:gs[0].box.left+gs[0].box.width*cut.peek()/100;return cx>=boundary?gs[1]:gs[0];};
  function zoomAt(k,cx,cy,from=z,oldX=cx,oldY=cy,g=geomAt(cx)){
    const next=clamp(k,1,12), px=cx-g.box.left-g.box.width/2,py=cy-g.box.top-g.box.height/2;
    const ox=oldX-g.box.left-g.box.width/2,oy=oldY-g.box.top-g.box.height/2;
    z={k:next,x:from.x+(px/next-ox/from.k)/g.w,y:from.y+(py/next-oy/from.k)/g.h}; apply();
  }
  const centered=k=>{const g=geom()[0];zoomAt(k,g.box.left+g.box.width/2,g.box.top+g.box.height/2);};
  const reset=()=>{z={k:1,x:0,y:0};apply();};
  const fingers=new Map();let gesture=null;
  const rebase=()=>{
    const pts=[...fingers.values()];
    if(!pts.length){gesture=null;return;}
    const p=pts[0],q=pts[1],x=q?(p.x+q.x)/2:p.x,y=q?(p.y+q.y)/2:p.y;
    gesture={x,y,z:{...z},g:geomAt(x),d:q?Math.max(1,Math.hypot(p.x-q.x,p.y-q.y)):0,cut:!q&&p.cut,cutValue:cut.peek()};
  };
  const setCut=x=>{const r=stage.getBoundingClientRect();cut.v=clamp(gesture.cutValue+(x-gesture.x)/Math.max(1,r.width)*100,0,100);};
  effect(()=>{stored('compare',mode.v);stage.dataset.mode=mode.v;fingers.clear();gesture=null;apply();});
  effect(()=>{stage.style.setProperty('--cut',`${cut.v}%`);});
  const resize=new ResizeObserver(()=>{apply();rebase();});resize.observe(stage);
  stage.addEventListener('wheel',e=>{e.preventDefault();zoomAt(z.k*Math.exp(-e.deltaY*(e.deltaMode?.05:.0018)),e.clientX,e.clientY);},{passive:false});
  stage.addEventListener('dblclick',e=>{const r=handle.getBoundingClientRect();if(mode.peek()==='curtain'&&e.clientX>=r.left&&e.clientX<=r.right)return;if(z.k>1.01)reset();else zoomAt(2,e.clientX,e.clientY);});
  stage.addEventListener('pointerdown',e=>{
    if(e.button!==0||fingers.size>=2)return;
    stage.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY,cut:mode.peek()==='curtain'&&!!e.target.closest('.c-cut')});
    // The divider only moves on drag, not on touching it; a second finger
    // therefore starts pinch without changing the original divider position.
    if(fingers.size===2)for(const p of fingers.values())p.cut=false;
    rebase();
  });
  stage.addEventListener('pointermove',e=>{
    const p=fingers.get(e.pointerId);if(!p||!gesture)return;
    p.x=e.clientX;p.y=e.clientY;
    const [u,v]=[...fingers.values()];
    if(v){const x=(u.x+v.x)/2,y=(u.y+v.y)/2;zoomAt(gesture.z.k*Math.hypot(u.x-v.x,u.y-v.y)/gesture.d,x,y,gesture.z,gesture.x,gesture.y,gesture.g);}
    else if(gesture.cut)setCut(u.x);
    else if(z.k>1.01)zoomAt(gesture.z.k,u.x,u.y,gesture.z,gesture.x,gesture.y,gesture.g);
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(name,e=>{if(fingers.delete(e.pointerId))rebase();});
  const table = signal([]);
  Promise.all([settingsOf(a), settingsOf(b)]).then(([x, y]) => {
    const show = (v) => (v === undefined || v === '' ? '—' : Array.isArray(v) ? v.map((l) => `${l.name} ${l.weight}`).join('、') || '—' : String(v));
    table.v = Object.keys(NAMES).map((k) => [k, show(x[k]), show(y[k])]).filter(([, p, q]) => p !== q);
  }).catch(() => {});
  const words = (text, other) => { const o = new Set(other.split(',').map((w) => w.trim())); return text.split(',').map((w) => w.trim()).filter(Boolean).map((w, i) => [i ? ', ' : '', o.has(w) ? w : h('mark', w)]); };
  const el = h('dialog.compare', { 'aria-label': t('絵を比べる'), tabIndex: -1, autofocus: true, onkeydown: (e) => { if(e.ctrlKey||e.metaKey||e.altKey||e.target.closest('input,textarea'))return;if(e.key==='+'||e.key==='=')centered(z.k*1.5);else if(e.key==='-')centered(z.k/1.5);else if(e.key==='0')reset();else if(!e.target.closest('button')&&mode.peek()==='curtain'&&(e.key==='ArrowLeft'||e.key==='ArrowRight'))cut.v=clamp(cut.peek()+(e.key==='ArrowLeft'?-2:2),0,100);else return;e.preventDefault(); } },
    h('header', h('h2', t('比べる')), segmented(mode, [['curtain', t('重ねる')], ['side', t('並べる')]], { label: t('見せ方') }), h('div.c-zoom', iconButton('minus',t('縮小'),()=>centered(z.k/1.5),{disabled:()=>zoom.v<=100}),h('button.c-reset',{type:'button',title:t('拡大をリセット'),'aria-label':t('拡大をリセット'),onclick:reset},()=>zoom.v+'%'),iconButton('plus',t('拡大'),()=>centered(z.k*1.5),{disabled:()=>zoom.v>=1200})), h('span.fill'), iconButton('x', t('閉じる'), () => el.close())),
    stage,
    h('div.c-table', () => (table.v.length ? h('table', h('thead', h('tr', h('th', t('ちがい')), h('th', 'A'), h('th', 'B'))), h('tbody', table.v.map(([k, x, y]) => h('tr', h('th', t(NAMES[k])), h('td', k === 'prompt' ? words(x, y) : x), h('td', k === 'prompt' ? words(y, x) : y))))) : h('p.none', t('設定のちがいはありません')))));
  el.addEventListener('close', () => { resize.disconnect(); fingers.clear(); el.remove(); end(); });
  document.body.append(el);
  el.showModal(); apply();
});
