// Tests of what choosing tags does to a prompt: the page's own functions and dictionary, without a browser.
// usage: node --test webui/tests/test_tags.mjs   (Node 22.7 or newer; test_webui.py runs it, too)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';

const STATIC = new URL('../static/', import.meta.url);
// the little of a browser that the modules touch while they load
globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.fetch = async (path) => ({ ok: path !== '/personal-tags.txt', text: () => readFile(new URL(`.${path}`, STATIC), 'utf8') });

const { signal } = await import(new URL('js/core.js', STATIC));
const { loadTags, tags } = await import(new URL('js/tags.js', STATIC));
const { toggleTag, words, hasTag, without, written, putBack } = await import(new URL('js/editor.js', STATIC));

const HOODIE = 'hoodie, jeans, sneakers';
const STROLL = 't-shirt, jeans, backpack';
const settled = () => new Promise((done) => { setTimeout(done); });  // effects run a moment after a change
let wavy;                                  // a character set with "wavy hair" as its hairstyle

before(async () => {
  await loadTags();
  wavy = tags.list.find((item) => words(item.tag).length > 2 && words(item.tag).includes('wavy hair')).tag;
  for (const set of [HOODIE, STROLL]) assert.ok(tags.byTag.has(set), `${set} is in the dictionary`);
});

function after(text, ...chosen) {
  const prompt = signal(text);
  for (const tag of chosen) toggleTag(prompt, tag);
  return prompt.peek();
}

test('a hairstyle written by hand stays when another is chosen', () => {
  assert.equal(after('medium hair, smile', 'wavy hair'), 'medium hair, smile, wavy hair');
});

test('so does one with a weight, exactly as it was written', () => {
  assert.equal(after('(medium hair:1.3), smile', 'wavy hair'), '(medium hair:1.3), smile, wavy hair');
});

test('the hairstyle of a set is replaced, its other words stay', () => {
  const rest = words(wavy).filter((w) => w !== 'wavy hair');
  assert.deepEqual(words(after('', wavy, 'ponytail')), [...rest, 'ponytail']);
});

test('a hairstyle that was there before its set is the user\'s', () => {
  const got = words(after('wavy hair, smile', wavy, 'ponytail'));
  assert.ok(got.includes('wavy hair') && got.includes('ponytail'));
});

test('beside the hairstyle of a set, one written by hand stays', () => {
  const got = after('(medium hair:1.3)', wavy, 'ponytail');
  assert.ok(got.startsWith('(medium hair:1.3), '));
  assert.ok(!words(got).includes('wavy hair'));
});

test('a set\'s hairstyle that got a weight since is the user\'s', () => {
  const prompt = signal('');
  toggleTag(prompt, wavy);
  prompt.v = prompt.peek().replace('wavy hair', '(wavy hair:1.2)');
  toggleTag(prompt, 'ponytail');
  assert.ok(prompt.peek().includes('(wavy hair:1.2)'));
});

test('a set\'s hairstyle taken out and written again is the user\'s', async () => {
  const prompt = signal('');
  toggleTag(prompt, wavy);
  await settled();
  prompt.v = 'smile';
  await settled();
  prompt.v = 'smile, wavy hair';
  await settled();
  toggleTag(prompt, 'ponytail');
  assert.equal(prompt.peek(), 'smile, wavy hair, ponytail');
});

test('what two sets share stays while one of them is chosen', () => {
  assert.equal(after('', HOODIE, STROLL, HOODIE), 'jeans, t-shirt, backpack');
  assert.equal(after('', HOODIE, STROLL, STROLL), HOODIE);
});

test('the last set goes completely, other words stay as they were written', () => {
  assert.equal(after('(smile:1.2)', HOODIE, STROLL, HOODIE, STROLL), '(smile:1.2)');
  assert.equal(after('', HOODIE, HOODIE), '');
});

test('a word written by hand before its set stays when the set goes', () => {
  for (const mine of ['jeans', '(jeans:1.3)', 'smile, (jeans:1.3), night']) {
    assert.equal(after(mine, HOODIE), `${mine}, hoodie, sneakers`);
    assert.equal(after(mine, HOODIE, HOODIE), mine);
  }
});

test('also after a moment, and when two sets share it', async () => {
  const prompt = signal('(jeans:1.3)');
  for (const set of [HOODIE, STROLL, HOODIE, STROLL]) {
    toggleTag(prompt, set);
    await settled();
  }
  assert.equal(prompt.peek(), '(jeans:1.3)');
});

test('words written by hand stay when all that their set added is shared with another', () => {
  const mine = '(hoodie:1.2), sneakers';
  assert.equal(after(mine, HOODIE, STROLL, HOODIE), `${mine}, jeans, t-shirt, backpack`);
  assert.equal(after(mine, HOODIE, STROLL, HOODIE, STROLL, HOODIE), mine);
});

test('a set written by hand as a whole can still be taken out', () => {
  assert.equal(after(`smile, ${HOODIE}`, HOODIE), 'smile');
});

test('a multi-tag weighted group is recognized without duplicate tags', () => {
  const text = '(black hair, blue eyes:1.2), smile';
  assert.deepEqual(words(text), ['black hair', 'blue eyes', 'smile']);
  assert.equal(hasTag(words(text), 'black hair'), true);
  assert.equal(after(text, 'black hair'), '(blue eyes:1.2), smile');
  assert.equal(after(text, 'blue eyes'), '(black hair:1.2), smile');
  assert.equal(after(text, 'black hair, blue eyes'), 'smile');
});

test('nested emphasis and a literal dictionary suffix retain their meaning', () => {
  const text = '(black hair, (blue eyes:1.3):1.2), watercolor (medium)';
  assert.deepEqual(words(text), ['black hair', 'blue eyes', 'watercolor (medium)']);
  assert.equal(without(text, new Set(['blue eyes'])), '(black hair:1.2), watercolor (medium)');
  assert.equal(written(text, 'blue eyes'), '((blue eyes:1.3):1.2)');
  assert.equal(putBack('(black hair:1.2), watercolor (medium)', written(text, 'blue eyes'), 'black hair'),
    '(black hair:1.2), ((blue eyes:1.3):1.2), watercolor (medium)');
});

test('unrelated wildcard or bracket alternatives are opaque', () => {
  assert.deepEqual(words('{red, blue|green}, watercolor (medium), :('), ['{red, blue|green}', 'watercolor (medium)', ':(']);
  assert.equal(without('{red, blue|green}, smile', new Set(['red'])), '{red, blue|green}, smile');
});

test('a signature in a partially removed set stays as an independently chosen hair', () => {
  const p = signal('');
  toggleTag(p, wavy);
  const other = words(wavy).find((w) => w !== 'wavy hair');
  p.v = without(p.peek(), new Set([other]));
  toggleTag(p, 'ponytail');
  assert.ok(words(p.peek()).includes('wavy hair'));
  assert.ok(words(p.peek()).includes('ponytail'));
});

test('non-hairstyles including bunny, bobby and accessories never erase a set hairstyle', () => {
  for (const tag of ['playboy bunny', 'bobby socks', 'hair ribbon', 'blunt bangs', 'wet hair']) {
    const got = words(after('', wavy, tag));
    assert.ok(got.includes('wavy hair') && got.includes(tag), tag);
  }
});
test('the short and long hair choices both replace a complete set signature', () => {
  for (const tag of ['short hair', 'long hair']) {
    const got = words(after('', wavy, tag));
    assert.ok(got.includes(tag) && !got.includes('wavy hair'), tag);
  }
});

test('optional personal tags append to an existing category and keep its default entries', async () => {
  const group = tags.groups[0].name;
  const existing = tags.groups[0].list[0].tag;
  const fixture = `# ${group}\n${existing}|duplicate\nfixture tag|fixture name\n# Test category\nother fixture|other name\n`;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (path) => path === '/personal-tags.txt'
      ? { ok: true, text: async () => fixture }
      : originalFetch(path);
    const { loadTags: loadPersonal, tags: personalTags } = await import(new URL('js/tags.js?personal-fixture', STATIC));
    await loadPersonal();
    const merged = personalTags.groups.find((g) => g.name === group);
    assert.equal(merged.list.filter((item) => item.tag === existing).length, 1);
    assert.ok(merged.list.some((item) => item.tag === 'fixture tag'));
    assert.equal(personalTags.groups.find((g) => g.name === 'Test category').list[0].tag, 'other fixture');
  } finally { globalThis.fetch = originalFetch; }
});
