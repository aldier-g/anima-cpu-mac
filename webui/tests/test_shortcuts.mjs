import assert from 'node:assert/strict';
import { test } from 'node:test';
globalThis.document = { activeElement: null };
globalThis.matchMedia = () => ({matches:false});
const {singleShortcut} = await import('../static/js/core.js');

const normal = {closest: () => null};
const input = {closest: () => ({})};
const event = (opts={}) => ({target:normal,...opts});

test('ordinary one-shot unmodified keys are allowed',()=>{
  document.activeElement=normal;
  assert.equal(singleShortcut(event()),true);
});
test('single-key actions never fire during input, select or editable focus',()=>{
  document.activeElement=normal;
  assert.equal(singleShortcut(event({target:input})),false);
  document.activeElement=input;
  assert.equal(singleShortcut(event()),false);
  document.activeElement=normal;
});
test('repeat, IME, default-prevented and modifier keys are ignored',()=>{
  for(const opt of [{repeat:true},{isComposing:true},{keyCode:229},{defaultPrevented:true},
    {ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true}])
    assert.equal(singleShortcut(event(opt)),false);
});
