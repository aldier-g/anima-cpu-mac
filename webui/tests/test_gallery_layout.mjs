import test from 'node:test';
import assert from 'node:assert/strict';
import {galleryLayout} from '../static/js/gallery-layout.js';
const pics=(ratios,ns=[])=>ratios.map((r,i)=>({uid:String(i),w:100*r,h:100,created:1,group:ns[i]||0}));
const layout=(list,w,aim,dated=false)=>galleryLayout(list,w,aim,dated,x=>x,p=>p.group>1);
const check=(result,list,wide)=>{
  let next=0,lastY=0;
  for(const row of result.rows){
    assert(row.y>=lastY-1e-6);lastY=row.y+row.h;
    if(row.head)continue;
    assert.equal(row.a,next);next=row.b;
    const centers=new Set(row.cards.map(c=>Math.round((c.dy+c.top+c.ah/2)*1e5)));
    assert.equal(centers.size,1);
    for(let i=0;i<row.cards.length;i++){
      const c=row.cards[i],n=row.cards[i+1];
      assert(c.x>=0&&c.x+c.w<=wide+1e-5);
      assert(c.dy+c.h<=row.h+1e-5);
      assert(c.w>=c.aw&&c.h>=c.ah&&c.ah>=1);
      assert(!n||c.x+c.w<=n.x+1e-5);
    }
  }
  assert.equal(next,list.length);assert(result.height>=lastY);
};
test('same square height independent of grouped membership and sparse last row',()=>{
  for(const w of [304,359,374,944])for(const aim of [110,230,480]){
    let list=pics(Array(17).fill(1),Array.from({length:17},(_,i)=>i%3?1:101));
    let a=layout(list,w,aim),b=layout(list.map(p=>({...p,group:0})),w,aim);
    check(a,list,w);check(b,list,w);
    const sizes=a.rows.flatMap(r=>r.cards.map(c=>c.ah));
    assert(sizes.every(h=>Math.abs(h-a.target)<1e-5));
    assert.deepEqual(sizes,b.rows.flatMap(r=>r.cards.map(c=>c.ah)));
  }
});
test('mixed aspects center exactly and never overlap',()=>{
  let seed=583;const random=()=>((seed=Math.imul(1664525,seed)+1013904223|0)>>>0)/2**32;
  for(const w of [304,359,374,844,944,1920])for(const aim of [110,160,230,350,480]){
    const list=Array.from({length:1000},(_,i)=>({uid:String(i),w:30+random()*800,h:30+random()*800,created:Math.floor(i/17),group:i%4===0?101:0}));
    check(layout(list,w,aim,true),list,w);check(layout(list,w,aim,false),list,w);
  }
});
test('date headers preserve each section and order',()=>{
  const list=pics([1,1,1,1,1]);list[2].created=list[3].created=2;list[4].created=3;
  const a=layout(list,374,230,true);assert.deepEqual(a.rows.filter(r=>r.head).flatMap(r=>r.head.map(d=>[d.day,d.a,d.b])),[[1,0,2],[2,2,4],[3,4,5]]);check(a,list,374);
});

test('adjacent small dates share a row without changing the art height',()=>{
  const p=pics([.5,.5,.5],[2,0,4]);p[1].created=2;p[2].created=3;
  const a=layout(p,374,230,true);check(a,p,374);
  assert(a.rows[0].head.length>1);
  assert(a.rows.filter(r=>!r.head).every(r=>r.cards.every(c=>c.ah===a.target)));
});
test('size slider target never decreases as thumb size increases',()=>{
  for(let width=250;width<1600;width+=17){
    let last=0;for(let aim=110;aim<=480;aim+=10){const t=layout([],width,aim).target;assert(t>=last-1e-7);last=t;}
  }
});
test('family sections and caption rails preserve art height and prevent overlap',()=>{
 const list=pics([1,.8,1.2,1,1],[0,0,0,0,0]);
 for(const w of [304,374,944])for(const aim of [110,230,480]){
  const a=galleryLayout(list,w,aim,false,x=>x,()=>false,{label:p=>Number(p.uid)<3,section:p=>Number(p.uid)<3?{key:'family:a',kind:'family',family:{key:'a',count:3}}:{key:'plain',kind:'plain'}});
  check(a,list,w);assert.equal(a.rows.filter(r=>r.head).length,1);
  for(const row of a.rows.filter(r=>!r.head))for(let i=row.a;i<row.b;i++){
    const c=row.cards[i-row.a];if(i<3)assert(c.caption>0&&c.h>c.ah);else assert.equal(c.caption,0);
  }
 }
});
