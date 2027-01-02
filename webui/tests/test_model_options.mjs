import test from 'node:test';
import assert from 'node:assert/strict';
import { modelOptions, canChooseModel } from '../static/js/model-options.js';
const A = 'anima-q4.gguf', K = 'kirazuri-v4-turbo4-q4km.gguf';
test('one remaining installed model is selectable if selected model is missing', () => {
  assert.equal(canChooseModel([A], K), true);
  assert.deepEqual(modelOptions([A], K, 'Missing'), [[K, 'Kirazuri v4 Turbo (4 steps) (Missing)'], [A, 'Anima Turbo v1.1']]);
  assert.equal(canChooseModel([A], A), false);
  assert.equal(canChooseModel([], K), false);
});
test('two installed models retain exact engine filenames and friendly labels', () => {
  assert.equal(canChooseModel([A,K], A), true);
  assert.deepEqual(modelOptions([A,K], K, 'Missing'), [[A,'Anima Turbo v1.1'], [K,'Kirazuri v4 Turbo (4 steps)']]);
});
