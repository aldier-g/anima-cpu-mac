import assert from 'node:assert/strict';
import {test} from 'node:test';
globalThis.document={addEventListener(){},visibilityState:'visible'};
globalThis.matchMedia=()=>({matches:false,addEventListener(){}});
const {pictures}=await import('../static/js/store.js');
const {familyRoot,groupedEntries,countBadge}=await import('../static/js/families.js');
const a={uid:'a',created:1,w:10,h:10}, b={uid:'b',created:2,w:20,h:20,source_uid:'a'}, c={uid:'c',created:3,w:10,h:10,source_uid:'b',source_root:'a'}, d={uid:'d',created:4,w:10,h:10}, e={uid:'e',created:5,w:10,h:10,source_uid:'a',trashed:123};
pictures.byId=new Map([a,b,c,d,e].map(p=>[p.uid,p]));
test('eligible grouping chooses newest eligible, not hidden global member',()=>{
 const g=groupedEntries([a,b,d],true);
 assert.deepEqual(g.map(x=>[x.pic.uid,x.count]),[['d',1],['b',2]]);
 assert.deepEqual(g[1].members.map(x=>x.uid),['b','a']);
});
test('individual mode and trash remain distinct',()=>{
 assert.deepEqual(groupedEntries([a,b,c],false).map(x=>x.count),[1,1,1]);
 assert.deepEqual(groupedEntries([a,b,e],true).map(x=>[x.pic.uid,x.count]),[['e',1],['b',2]]);
 assert.deepEqual(groupedEntries([{...a,trashed:123},b],true).map(x=>x.count),[1,1]);
});
test('stored root survives missing intermediate and never groups unknown legacy',()=>{
 pictures.byId.delete('b');
 assert.equal(familyRoot(c.uid),a.uid);
 assert.equal(familyRoot(d.uid),d.uid);
 assert.deepEqual(groupedEntries([a,c,d],true,'old').map(x=>[x.pic.uid,x.count]),[['c',2],['d',1]]);
});
test('cyclic invalid relation not combined',()=>{
 const x={uid:'x',source_uid:'y'},y={uid:'y',source_uid:'x'};
 pictures.byId.set('x',x);pictures.byId.set('y',y);
 assert.equal(familyRoot('x'),null);
 assert.deepEqual(groupedEntries([x,y],true).map(e=>e.count),[1,1]);
 assert.equal(countBadge(101),'99+');
});
test('gallery family selection root first; only eligible IDs and exact operations',async()=>{
 const {galleryEntries}=await import('../static/js/families.js');
 const root={uid:'r',created:1,w:100,h:100},child={uid:'s',created:3,w:100,h:100,source_uid:'r',source_operation:'esrgan',source_root:'r'},grand={uid:'t',created:4,w:100,h:100,source_uid:'s',source_operation:'edit',source_root:'r'},single={uid:'u',created:5,w:100,h:100};
 for(const p of [root,child,grand,single])pictures.byId.set(p.uid,p);
 const expanded=galleryEntries([root,child,grand,single],{expanded:true});
 assert.deepEqual(expanded.map(e=>e.pic.uid),['u','r','t','s']);
 assert.deepEqual(expanded.map(e=>e.label),[null,'元画像','一部修正','4×']);
 assert.equal(expanded[1].family.status,'元画像からの派生');
 assert.equal(expanded[1].family.count,3);
 const filtered=galleryEntries([child,single],{expanded:true});
 assert.deepEqual(filtered.map(e=>e.pic.uid),['u','s']);
 assert.equal(filtered[1].family.status,'元画像は対象外');
 assert.equal(filtered[1].family.count,1);
 pictures.byId.delete('r');
 assert.equal(galleryEntries([child],{expanded:true})[0].family.status,'元画像なし');
 assert.equal(galleryEntries([child],{collapsed:true})[0].label,'4×');
});
