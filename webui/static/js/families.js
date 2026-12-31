// Display-only grouping. Only explicit recorded ancestry can form a family.
import { signal, effect, stored, h, icon, t, clamp } from './core.js';
import { pictures } from './store.js';

export const groupDisplay = signal(stored('groupDisplay') === true);
effect(() => stored('groupDisplay', groupDisplay.v));

export function familyRoot(uid) {
  const seen = new Set();
  while (uid && !seen.has(uid) && seen.size < 128) {
    seen.add(uid);
    const pic = pictures.byId.get(uid);
    if (pic?.source_root) return pic.source_root;
    const parent = pic?.source_uid;
    if (!parent) return uid;
    uid = parent;
  }
  return null;
}

export const newest = (a,b) => b.created-a.created || (a.uid < b.uid ? 1 : -1);
export function groupedEntries(eligible, enabled, ordering='new') {
  if (!enabled) return eligible.map(pic => ({root:pic.uid,pic,count:1,members:[pic]}));
  const groups = new Map();
  for (const p of eligible) {
    const key = p.trashed ? 'trash:'+p.uid : familyRoot(p.uid) || p.uid;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const entries = [...groups].map(([root,members]) => {
    members.sort(newest);
    return {root:members[0].trashed ? members[0].uid : root,pic:members[0],count:members.length,members};
  });
  if (ordering==='new') entries.sort((a,b)=>newest(a.pic,b.pic));
  else if (ordering==='old') entries.sort((a,b)=>newest(b.pic,a.pic));
  else if (ordering==='big') entries.sort((a,b)=>b.pic.w*b.pic.h-a.pic.w*a.pic.h || newest(a.pic,b.pic));
  return entries;
}
export const countBadge = n => n > 99 ? '99+' : String(n);

// Shared switch; the gallery uses a text label while both recent strips are icon-only.
export function groupToggle(extra={}, compact=false, toggle=()=>{groupDisplay.v=!groupDisplay.peek();}) {
  return h('button', {type:'button', ...extra, onclick:toggle,
    'aria-label':()=>t(groupDisplay.v?'派生まとめ':'個別表示')+'・'+t('派生をまとめる表示を切り替える'),
    'aria-pressed':()=>String(groupDisplay.v), 'aria-keyshortcuts':'M', title:t('派生をまとめる表示を切り替える')+' (M)'},
    ()=>icon(groupDisplay.v?'stack':'individual'), compact?null:()=>t(groupDisplay.v?'派生まとめ':'個別表示'));
}

// Gallery selection expands only the already eligible members of a family.
// Explicit lineage only: unknown legacy pictures remain ordinary images.
const lineageLabels={again:'再生成',vary:'微調整',upscale:'高精細',edit:'一部修正',esrgan:'4×'};
export function familyMemberLabel(p,root){
  return p.uid===root?'元画像':lineageLabels[p.source_operation]||(p.kind==='upscale'&&(p.source_uid||p.source_root)?'4×':'派生');
}
// Home and viewer show the same back button, label and horizontal reveal.
export function familyBack(count,action,extra={}){
  return h('button',{type:'button',title:t('派生一覧を閉じる')+' (B)','aria-keyshortcuts':'B',...extra,onclick:action},icon('left',18),()=>t('戻る')+' · '+t('{n}枚',{n:count()}));
}
// Home and Viewer share the same compact controls, in the same order.
export function recentFamilyControls({toggleClass,backClass,toggle,back,count,expanded,hidden=false}){
  return h('div.recent-family-controls',{hidden},
    groupToggle({class:'ib recent-group-toggle '+toggleClass},true,toggle),
    familyBack(count,back,{class:'btn family-back '+backClass,hidden:()=>!expanded()}));
}
export function fanFamily(nodes,originX,bounds){
  const animations=[];
  const x=clamp(originX,bounds.left+20,bounds.right-20);
  for(const el of nodes){
    const r=el.getBoundingClientRect();if(r.right<bounds.left||r.left>bounds.right||!el.animate)continue;
    const base=el.style.transform||'none',shift=clamp(x-(r.left+r.width/2),-180,180);
    animations.push(el.animate([{transform:`${base==='none'?'':base+' '}translateX(${shift}px) scale(.92)`,opacity:.35},{transform:base,opacity:1}],
      {duration:220,easing:'cubic-bezier(.22,.8,.3,1)',fill:'none'}));
  }
  return animations;
}
export function galleryEntries(eligible,{collapsed=false,expanded=false,ordering='new'}={}) {
  const roots=new Set();
  for(const p of eligible)if(p.source_uid||p.source_root){const root=familyRoot(p.uid);if(root&&root!==p.uid)roots.add(root);}
  const detail=p=>{
    const root=familyRoot(p.uid)||p.uid,derived=root!==p.uid&&!!(p.source_uid||p.source_root);
    const label=derived?familyMemberLabel(p,root):roots.has(p.uid)?'元画像':null;
    return {root,pic:p,count:1,members:[p],label,derived};
  };
  if(collapsed)return groupedEntries(eligible,true,ordering).map(e=>e.count>1?e:{...e,...detail(e.pic)});
  if(!expanded)return eligible.map(detail);
  return groupedEntries(eligible,true,ordering).flatMap(group=>{
    const members=group.members,root=group.root,original=members.find(p=>p.uid===root);
    const related=members.length>1||members.some(p=>detail(p).derived);
    if(!related)return members.map(detail);
    const ordered=original?[original,...members.filter(p=>p!==original)]:members;
    const rootStatus=original?'元画像からの派生':pictures.byId.has(root)?'元画像は対象外':'元画像なし';
    return ordered.map(p=>({...detail(p),family:{key:root,count:members.length,status:rootStatus,newest:group.pic.created}}));
  });
}
