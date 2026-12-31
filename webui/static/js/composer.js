// The left side: what to draw. The few things everybody needs are in sight, everything else under "詳細設定".
import { h, effect, computed, signal, icon, t, duration, stored, key, untracked, panel, lang } from './core.js';
import { server, queue, form, count, endless, formTime, effortTimes, firstPass, RATIOS, EFFORTS, START, QUALITY, defaults, draw, queueAct,
  loras, presets, pictures, changedAt, api, failed, toast, dismiss, values, fill, live, replaced, view } from './store.js';
import { segmented, slider, toggle, select, textField, row, button, iconButton, popover, menu, ask, hintButton } from './controls.js';
import { promptBox, words, hasTag, toggleTag, without, written, putBack } from './editor.js';
import { loadTags, tags, surprise, suggest } from './tags.js';
import { pickLora, pickReference, pickInit, paintMask, loraCover } from './pickers.js';

const SAMPLER_NAMES = { euler: 'Euler(標準)', euler_a: 'Euler a', heun: 'Heun(2倍の時間)', dpm2: 'DPM2(2倍の時間)', 'dpm++2s_a': 'DPM++ 2S a(2倍の時間)', 'dpm++2m': 'DPM++ 2M', 'dpm++2mv2': 'DPM++ 2M v2',
  ipndm: 'iPNDM', ipndm_v: 'iPNDM-v', lcm: 'LCM', ddim_trailing: 'DDIM', tcd: 'TCD', res_multistep: 'Res Multistep', res_2s: 'Res 2S(2倍の時間)', er_sde: 'ER SDE', euler_cfg_pp: 'Euler CFG++',
  euler_a_cfg_pp: 'Euler a CFG++', euler_ge: 'Euler GE', 'dpm++2m_sde': 'DPM++ 2M SDE', 'dpm++2m_sde_bt': 'DPM++ 2M SDE BT', lms: 'LMS' };
const SCHEDULER_NAMES = { beta: 'Beta(標準)', simple: 'Simple', sgm_uniform: 'SGM Uniform', discrete: 'Discrete', karras: 'Karras', exponential: 'Exponential', gits: 'GITS',
  smoothstep: 'Smoothstep', kl_optimal: 'KL Optimal', lcm: 'LCM', bong_tangent: 'Bong Tangent', logit_normal: 'Logit Normal', flux: 'Flux', flux2: 'Flux 2' };

const made = new Set();                    // by the dice: not worth keeping

export async function start(extra) {
  if (server.v.missing.length) return failed(new Error(t('必要なファイルがありません。install.sh を実行してください')));
  return draw(extra);
}

export function composer() {
  const prompt = promptBox({ value: form.prompt, label: 'プロンプト', placeholder: '描きたいものを英語のタグで。日本語で打つと、英語の候補が出ます' });
  const root = h('aside.composer', { 'aria-label': t('描く内容') },
    h('div.scroll',
      h('section.ink', prompt, selectedTags(),
        h('div.ink-foot',
          h('button.chip', { type: 'button', 'aria-pressed': () => (form.prefix.v ? 'true' : 'false'), title: () => t('先頭に付ける言葉: {x}', { x: form.prefix.v || stored('prefix') || QUALITY }), onclick: () => togglePrefix() }, icon('star', 14), t('品質タグ')),
          h('span.fill'), wipe(prompt))),
      h('div.tools',
        panelButton('tag', 'タグ', '日本語のタグ一覧から選ぶ', 'tag', openTags, 'tag-open'),
        button('dice', t('おまかせ'), () => { const was = values(); form.prompt.v = surprise(); if (was.prompt && !made.has(was.prompt)) replaced(was, t('場面をつくりました')); made.add(form.prompt.v); }, { title: t('場面を思いつきで作る') }),
        panelButton('clock', '履歴', '使ったプロンプトから選ぶ', 'history', openHistory),
        panelButton('folder', 'プリセット', '設定をまとめて保存・呼び出し', 'preset', openPresets)),
      materials(), shape(), effort(), more()),
    foot(prompt));
  return Object.assign(root, { prompt });
}

// The native auto popover can light-dismiss between pointerdown and click.
// Remember what was open at pointerdown so a second press cannot reopen it.
const activePanel = signal(null);
let panelRequest = 0;
const panelOpen = (kind) => (kind === 'tag' && docked.v) || activePanel.v?.kind === kind;
function panelButton(name, text, title, kind, open, cls = '') {
  let pressedOpen = false;
  return button(name, t(text), (e) => {
    const toggleOff = (e.detail !== 0 && pressedOpen) || !!panelOpen(kind);
    pressedOpen = false;
    if (toggleOff) {
      ++panelRequest;
      if (kind === 'tag' && docked.peek()) dock(false);
      const active = activePanel.peek();
      if (active?.kind === kind) active.pop.close();
      e.currentTarget.focus({ preventScroll: true });
    } else open(e.currentTarget);
  }, { title: t(title), class: `btn composer-pop-open ${cls}`, 'aria-expanded': () => String(!!panelOpen(kind)),
    onpointerdown: () => { pressedOpen = !!panelOpen(kind); },
    onpointercancel: () => { pressedOpen = false; },
    onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); pressedOpen = false; if (!e.repeat) e.currentTarget.click(); } } });
}
function ownPanel(kind, pop, anchor) {
  const reposition = () => {
    if (!pop.el.matches(':popover-open')) return;
    const el=pop.el;
    el.style.removeProperty('--composer-popup-height');
    el.style.removeProperty('max-height');
    pop.place();
    if (!anchor || !PHONE_TAG_SHEET.matches) return;
    const r=anchor.getBoundingClientRect(), css=getComputedStyle(document.documentElement);
    const top=8+(parseFloat(css.getPropertyValue('--safe-top'))||0);
    const bottom=innerHeight-8-(parseFloat(css.getPropertyValue('--safe-bottom'))||0);
    const above=r.top-top-8, below=bottom-r.bottom-8;
    if (r.bottom < top || r.top > bottom || Math.max(above,below)<120) return;
    const down=below>=above, height=Math.floor(down?below:above);
    el.style.setProperty('--composer-popup-height', `${height}px`);
    el.style.maxHeight=`${height}px`;
    el.style.top=`${down?r.bottom+8:r.top-el.offsetHeight-8}px`;
  };
  addEventListener('resize', reposition);
  activePanel.v = { kind, pop };
  reposition();
  pop.el.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'closed') {
      removeEventListener('resize', reposition);
      if (activePanel.peek()?.pop === pop) activePanel.v = null;
    }
  });
  return pop;
}
function panelClose(anchor, pop) {
  pop.close();
  if (anchor.isConnected) anchor.focus({ preventScroll: true });
}
function panelHeader(content, close, cls = '') {
  return h('div', { class: `tagbox-top composer-pop-head ${cls}` }, content,
    iconButton('x', t('閉じる'), close, { class: `ib composer-pop-close ${cls === 'tag-head' ? 'tag-close' : cls === 'dock-head' ? 'dock-close' : ''}` }));
}

// Empties the prompt; until the next edit the same button brings it back, and only it: other settings stay as they are now.
const wiped = signal(null);                // the prompt that was cleared
function wipe(prompt) {
  let note = 0;
  const back = () => { const text = wiped.peek(); if (text !== null) form.prompt.v = text; };
  const clear = () => {
    wiped.v = form.prompt.peek();
    form.prompt.v = '';
    note = toast(t('プロンプトを消しました'), { label: t('元に戻す'), action: back, ms: 7000 });
    if (innerWidth > 860) prompt.focus();  // on a phone the keyboard would cover the way back
  };
  effect(() => { if (form.prompt.v && wiped.peek() !== null) { wiped.v = null; dismiss(note); } });
  return h('button.text-act', { type: 'button', hidden: () => !form.prompt.v && wiped.v === null, onclick: () => (wiped.peek() === null ? clear() : back()) },
    () => (wiped.v === null ? t('全消去') : t('元に戻す')));
}

function togglePrefix() {
  if (form.prefix.peek()) { stored('prefix', form.prefix.peek()); form.prefix.v = ''; } else form.prefix.v = stored('prefix') || QUALITY;
}

// --- LoRAs, reference picture, underdrawing ---
function materials() {
  const loraCard = (item, index) => {
    const known = loras.v.find((l) => l.id === item.id) || loras.v.find((l) => l.name === item.name);
    const weight = signal(item.weight);
    effect(() => { const w = weight.v; untracked(() => { if (form.loras.v[index] && form.loras.v[index].weight !== w) { form.loras.v[index].weight = w; form.loras.touch(); } }); });
    const words_ = (known?.trigger || '').split(',').map((s) => s.trim()).filter(Boolean);
    return h('div', { class: known ? 'card' : 'card missing' },
      h('div.card-pic', loraCover(known, item.name)),
      h('div.card-main',
        h('div.card-head', h('b', { title: item.name }, known?.alias || item.name), iconButton('x', t('外す'), () => { form.loras.v = form.loras.v.filter((_, i) => i !== index); }, { class: 'ib tiny' })),
        known ? slider(weight, { min: -1, max: 2, step: 0.05, label: t('効きの強さ') }) : h('p.warn', t('この LoRA は見つかりません')),
        words_.length ? h('div.chips', words_.map((w) => h('button.chip', { type: 'button', title: t('トリガーワード。押すとプロンプトに出し入れします'), 'aria-pressed': () => (hasTag(words(form.prompt.v), w.toLowerCase()) ? 'true' : 'false'), onclick: () => toggleTag(form.prompt, w.toLowerCase()) }, w))) : null));
  };
  const ids = computed(() => form.loras.v.map((l) => l.id).join());
  return h('section.materials',
    () => { ids.v; loras.v; return untracked(() => form.loras.v).map(loraCard); },
    () => (form.ref.v ? h('div.card',
      h('button.card-pic', { type: 'button', title: t('別の画像にする'), onclick: pickReference }, h('img', { src: `/ref/${form.ref.v}`, alt: '' })),
      h('div.card-main',
        h('div.card-head', h('b', t('この子を描く')), iconButton('x', t('外す'), () => { form.ref.v = ''; }, { class: 'ib tiny' })),
        slider(form.ref_strength, { min: 0, max: 2, step: 0.05, label: t('参照の強さ') }),
        segmented(form.ref_mode, [['cs', t('キャラと画風')], ['char', t('キャラだけ')]], { label: t('参照するもの') }))) : null),
    () => (form.init.v ? h('div.card',
      h('button.card-pic', { type: 'button', title: t('別の画像にする'), onclick: pickInit }, h('img', { src: `/input/${form.init.v}`, alt: '' })),
      h('div.card-main',
        h('div.card-head', h('b', () => (form.mask.v ? t('塗った所だけ描き直す') : t('この絵を描き直す'))), iconButton('x', t('外す'), () => { form.init.v = ''; form.mask.v = ''; }, { class: 'ib tiny' })),
        slider(form.init_strength, { min: 0.05, max: 1, step: 0.01, label: t('描き直す強さ') }),
        h('div.chips', h('button.chip', { type: 'button', 'aria-pressed': () => (form.mask.v ? 'true' : 'false'), onclick: paintMask }, icon('brush', 14), t('範囲を塗る')),
          () => (form.mask.v ? h('button.chip', { type: 'button', onclick: () => { form.mask.v = ''; form.init_strength.v = 0.6; } }, t('範囲を消す')) : null)))) : null),
    h('div.adders',
      button('layers', t('LoRA'), pickLora, { title: t('キャラクターや画風の LoRA を足す'), class: 'btn dashed' }),
      () => (server.v.snapref && !form.ref.v ? button('person', t('参照画像'), pickReference, { title: t('画像 1 枚から、そのキャラクターを別の場面で描く'), class: 'btn dashed' }) : null),
      () => (form.init.v ? null : button('pencil', t('下絵'), pickInit, { title: t('画像をもとに描き直す(img2img)'), class: 'btn dashed' }))));
}

// --- size ---
export const SIZES = ['小', '中', '大', '特大'];
function shape() {
  const now = computed(() => {
    for (const [name, sizes] of RATIOS) { const i = sizes.findIndex(([w, hgt]) => w === form.width.v && hgt === form.height.v); if (i >= 0) return [name, i]; }
    return [null, null];
  });
  const set = (name, i) => { [form.width.v, form.height.v] = RATIOS.find(([n]) => n === name)[1][i]; };
  const nearest = () => { const a = form.width.peek() * form.height.peek(); return a < 400000 ? 0 : a < 800000 ? 1 : a < 1300000 ? 2 : 3; };
  const nearestRatio = () => { const r = Math.log(form.width.peek() / form.height.peek()); return RATIOS.map(([n, s]) => [Math.abs(Math.log(s[2][0] / s[2][1]) - r), n]).sort((a, b) => a[0] - b[0])[0][1]; };
  return h('section',
    h('div.sec', h('h3', t('形と大きさ')), h('span.dim', () => `${form.width.v} × ${form.height.v}`, () => (firstPass({ width: form.width.v, height: form.height.v, hires: form.hires.v, init: form.init.v, hires_ratio: form.hires_ratio.v }) ? h('em', { title: t('小さく描いてから大きく仕上げます。直接描くより約2倍速く、構図も安定します') }, t('二段階')) : null))),
    h('div.ratios', { role: 'radiogroup', 'aria-label': t('縦横の比') }, RATIOS.map(([name]) => {
      const [a, b] = name.split(':').map(Number);
      const k = 19 / Math.max(a, b);
      return h('button', { type: 'button', role: 'radio', title: name, 'aria-label': name, 'aria-checked': () => (now.v[0] === name ? 'true' : 'false'), onclick: () => set(name, now.v[1] ?? nearest()) },
        h('i', { style: { width: `${a * k}px`, height: `${b * k}px` } }), h('span', name));
    })),
    h('div.seg', { role: 'radiogroup', 'aria-label': t('大きさ') }, SIZES.map((name, i) => h('button', { type: 'button', role: 'radio', 'aria-checked': () => (now.v[1] === i ? 'true' : 'false'), onclick: () => set(now.v[0] || nearestRatio(), i) }, t(name)))));
}

// --- finish, number, seed ---
function effort() {
  const chosen = computed(() => EFFORTS.findIndex((e) => e.steps === form.steps.v && e.hires_steps === form.hires_steps.v));
  const amount = signal(endless.peek() ? 'loop' : count.peek());
  effect(() => { const v = amount.v; endless.v = v === 'loop'; if (v !== 'loop') count.v = v; });
  return h('section',
    h('div.sec', h('h3', t('仕上がり'))),
    h('div.seg.two', { role: 'radiogroup', 'aria-label': t('仕上がり') }, EFFORTS.map((e, i) => h('button', { type: 'button', role: 'radio', 'aria-checked': () => (chosen.v === i ? 'true' : 'false'), onclick: () => { form.steps.v = e.steps; form.hires_steps.v = e.hires_steps; } },
      h('span', t(e.name)), h('small', () => { const s = effortTimes.v[i]; return s ? duration(s) : t('{n}ステップ', { n: e.steps }); })))),
    h('div.pair',
      h('div', h('div.sec', h('h3', t('枚数'))), segmented(amount, [[1, '1'], [2, '2'], [4, '4'], [8, '8'], ['loop', icon('loop', 17), t('止めるまで描き続ける')]], { label: t('枚数') })),
      h('div', h('div.sec', h('h3', t('シード'), hintButton(t('絵の種になる番号。同じ番号と設定なら同じ絵になります')))), seedField())));
}

function seedField() {
  const input = h('input', { type: 'text', inputMode: 'numeric', 'aria-label': t('シード'), placeholder: t('ランダム'), onchange: () => {
    const n = parseInt(input.value.replace(/\D/g, ''), 10);
    form.seed.v = Number.isNaN(n) ? -1 : Math.min(n, 4294967295);
    input.value = form.seed.v < 0 ? '' : form.seed.v;
  } });
  effect(() => { input.value = form.seed.v < 0 ? '' : form.seed.v; });
  return h('div', { class: () => (form.seed.v < 0 ? 'seed' : 'seed fixed') }, input,
    iconButton('dice', t('毎回ランダムにする'), () => { form.seed.v = -1; }, { class: 'ib tiny', 'aria-pressed': () => (form.seed.v < 0 ? 'true' : 'false') }),
    iconButton('lock', t('最後に描いた絵のシードに固定'), () => { const p = live()[0]; if (p && p.seed !== null) form.seed.v = p.seed; }, { class: 'ib tiny', 'aria-pressed': () => (form.seed.v < 0 ? 'false' : 'true') }));
}

// --- everything else ---
const MORE = ['steps', 'cfg', 'negative', 'sampler', 'scheduler', 'sigmas', 'hires', 'hires_sigma', 'hires_steps', 'hires_ratio', 'hires_upscaler', 'eta', 'flow_shift', 'cache', 'cache_threshold', 'sample_args', 'ref_mp', 'prefix'];
function more() {
  const fields = server.v.fields;
  const base = defaults();
  const standard = (k) => (k === 'steps' || k === 'hires_steps' ? EFFORTS.some((e) => e.steps === form.steps.v && e.hires_steps === form.hires_steps.v) : k === 'prefix' && !form.prefix.v ? true : form[k].v === base[k]);
  const line = (k, label, control, hint, wide) => row(t(label), control, { hint: hint && t(hint), wide, changed: () => !standard(k), reset: () => { form[k].v = base[k]; } });
  const range = (k, label, hint, extra = {}) => line(k, label, slider(form[k], { min: fields[k][1], max: fields[k][2], label: t(label), ...extra }), hint);
  const list = (k, names) => fields[k][1].map((v) => [v, names[v] ? t(names[v]) : v]);
  const changes = computed(() => MORE.filter((k) => !standard(k)).length);
  const size = (k, label) => {
    const el = h('input.text', { type: 'text', inputMode: 'numeric', 'aria-label': t(label), onchange: () => { const n = Math.round(parseInt(el.value, 10) / 16) * 16; if (n >= 256 && n <= 2048) form[k].v = n; el.value = form[k].peek(); } });
    effect(() => { el.value = form[k].v; });
    return el;
  };
  const box = h('details.more', { open: !!stored('more'), ontoggle: () => stored('more', box.open) },
    h('summary', icon('sliders'), h('span', t('詳細設定')), () => (changes.v ? h('span.badge', t('{n} 件変更', { n: changes.v })) : null), icon('chevron', 16)),
    h('div.group', h('h4', t('描き方')),
      range('steps', 'ステップ数', '描き込む回数。Turbo モデルでは 4〜12 が目安です', { max: 30 }),
      line('sampler', 'サンプラー', select(form.sampler, list('sampler', SAMPLER_NAMES), t('サンプラー')), '描き進め方。迷ったら Euler'),
      line('scheduler', 'スケジューラー', select(form.scheduler, list('scheduler', SCHEDULER_NAMES), t('スケジューラー')), 'ノイズの減らし方。迷ったら Beta'),
      range('cfg', 'CFG', 'プロンプトへの忠実さ。1 より大きいとネガティブプロンプトが効きますが、時間は約2倍です', { max: 10, step: 0.1 }),
      () => (form.cfg.v > 1 ? line('negative', 'ネガティブ', promptBox({ value: form.negative, label: 'ネガティブプロンプト', placeholder: '避けたいもの', small: true }), '避けたいもの。CFG が 1 のときは使われません', true) : null)),
    h('div.group', h('h4', t('大きさと二段階')),
      row(t('幅 × 高さ'), h('div.wh', size('width', '幅'), iconButton('refresh', t('縦と横を入れ替える'), () => { const w = form.width.v; form.width.v = form.height.v; form.height.v = w; }, { class: 'ib tiny' }), size('height', '高さ')), { hint: t('16 の倍数に丸めます') }),
      line('hires', '二段階で描く', segmented(form.hires, [['auto', t('自動')], ['on', t('常に')], ['off', t('しない')]], { label: t('二段階で描く') }), '小さく描いてから大きく仕上げます。直接描くより約2倍速く、構図も安定します'),
      () => (form.hires.v === 'off' ? null : [
        range('hires_sigma', '仕上げの描き直し', '大きいほど細部を描き足し、小さいほど 1 段目のまま', { step: 0.05 }),
        range('hires_steps', '仕上げのステップ', '2 段目の回数。大きい絵では時間に直結します', { max: 8 }),
        range('hires_ratio', '1 段目の大きさ', '仕上がりに対する比', { step: 0.05 }),
        line('hires_upscaler', '拡大の方法', select(form.hires_upscaler, fields.hires_upscaler[1].map((v) => [v, v]), t('拡大の方法')))])),
    h('div.group', h('h4', t('上級')),
      line('prefix', '品質タグの中身', textField(form.prefix, { label: t('品質タグの中身'), placeholder: QUALITY, onset: (v) => v && stored('prefix', v) }), 'プロンプトの先頭に毎回付ける言葉。safe は露出の多い絵を避けるためのタグです', true),
      range('eta', 'Eta', '毎ステップ足すノイズ。左端でサンプラーの標準', { step: 0.05, max: 1, auto: [-1, t('標準')] }),
      range('flow_shift', 'Flow shift', '大きいほど構図づくりに時間を割きます。左端で自動', { step: 0.1, auto: [0, t('自動')] }),
      line('sigmas', 'シグマを直接指定', textField(form.sigmas, { label: t('シグマを直接指定'), placeholder: '1.0, 0.8, 0.5, 0' }), 'ノイズ量の並び。指定するとステップ数とスケジューラーは使われません', true),
      line('cache', '計算の省略', select(form.cache, [['off', t('しない')], ['easycache', 'EasyCache'], ['dbcache', 'DBCache'], ['taylorseer', 'TaylorSeer'], ['spectrum', 'Spectrum']], t('計算の省略')), '似た計算を使い回します。8 ステップ以上で効果が出ます'),
      () => (['off', 'spectrum'].includes(form.cache.v) ? null : range('cache_threshold', '省略のしきい値', '大きいほど速く、粗くなります', { max: 1, step: 0.01 })),
      () => (form.ref.v ? range('ref_mp', '参照画像の細かさ', 'メガピクセル。大きいほど細部まで見ますが、時間とメモリが増えます', { step: 0.05 }) : null),
      line('sample_args', '追加の引数', textField(form.sample_args, { label: t('追加の引数'), placeholder: 'alpha=0.6,beta=0.6' }), 'sd.cpp の --extra-sample-args と同じ書き方', true)),
    h('div.actions',
      button('table', t('比較表をつくる'), () => document.dispatchEvent(new CustomEvent('sweep')), { title: t('設定を少しずつ変えて並べる') }),
      button('undo', t('すべて標準に戻す'), () => { for (const k of MORE) form[k].v = k === 'prefix' ? form.prefix.peek() : base[k]; })));
  return box;
}

// --- the button ---
function foot(prompt) {
  const active = computed(() => !!queue.v.current);
  const n = computed(() => (endless.v ? 1 : count.v));
  return h('footer.go',
    h('button.draw', { type: 'button', title: key('Ctrl+Enter'), onclick: () => start(), disabled: () => server.v.missing.length > 0 },
      h('b', () => (active.v ? t('待ち列に追加') : t('描く'))),
      h('span', () => (formTime.v ? (endless.v ? t('1枚 約{x}', { x: duration(formTime.v) }) : n.v > 1 ? t('{n}枚で約{x}', { n: n.v, x: duration(formTime.v * n.v) }) : t('約{x}', { x: duration(formTime.v) })) : t('初回に速さを測ります')))),
    () => (active.v ? iconButton('stop', t('止める'), stopMenu, { class: 'ib stop' }) : null));
}
export function stopMenu(e) {
  const q = queue.peek();
  if (!q.current) return;
  if (!q.count && !q.current.repeat) { queueAct('stop'); return; }
  menu(e.currentTarget, [
    { icon: 'check', text: t('この1枚で終わりにする'), act: () => queueAct('clear') },
    { icon: 'right', text: t('この1枚だけ中止して次へ'), act: () => queueAct('cancel') },
    { icon: 'stop', text: t('いますぐ全部止める'), danger: true, act: () => queueAct('stop') }], { side: 'above', align: 'end' });
}

// --- choosing tags ---
const CHOSEN = '選択中';                    // the first category of the tags: what the prompt holds now
const IN_SETS = 'セットの語';                // words the dictionary has only inside its sets
const OWN = '自由入力';                     // everything else
const chosen = (text) => [...new Set(words(text))];
const nameOf = (tag) => (lang === 'ja' && tags.byTag.get(tag)?.ja[0]) || tag;

// One line in the form; on a phone also the chips, in a bar that scrolls sideways.
function selectedTags() {
  const ready = signal(false);
  loadTags().then(() => { ready.v = true; });
  const list = computed(() => chosen(form.prompt.v));
  return h('div.selected-tags', { hidden: () => !list.v.length },
    h('button.tag-count', { type: 'button', title: t('選択中のタグを一覧で見る'), onclick: (e) => openTags(e.currentTarget, CHOSEN) },
      icon('tag', 14), () => t('選択中 {n}件', { n: list.v.length }), icon('right', 14)),
    h('div', () => {
      ready.v;                             // the names come with the dictionary
      return list.v.map((tag) => h('button.chip', { type: 'button', title: tag, 'aria-label': `${nameOf(tag)} ${t('外す')}`, onclick: () => { form.prompt.v = without(form.prompt.peek(), new Set([tag])); } }, nameOf(tag), icon('x', 14)));
    }));
}

// Everything chosen, by category. A chip taken out here stays in its place, faint, until this list is left: pressed again, it returns.
function chosenList() {
  const inSets = new Set(tags.list.map((item) => words(item.tag)).filter((parts) => parts.length > 1).flat());
  const groupOf = (tag) => tags.byTag.get(tag)?.group || (inSets.has(tag) ? IN_SETS : OWN);
  const present = computed(() => new Set(words(form.prompt.v)));
  const out = new Map();                   // taken out here: how it was written
  let order = [];                          // of the prompt, with what was taken out still in its place
  const layout = computed(() => {          // as text: the chips are made anew only when it changes, not when one goes faint
    const now = chosen(form.prompt.v);
    if (wiped.peek() !== null) out.clear();
    now.forEach((tag, i) => {
      out.delete(tag);
      if (!order.includes(tag)) order.splice(i && order.indexOf(now[i - 1]) + 1, 0, tag);
    });
    order = order.filter((tag) => out.has(tag) || now.includes(tag));
    return JSON.stringify([...tags.groups.map((g) => g.name), IN_SETS, OWN].map((name) => [name, order.filter((tag) => groupOf(tag) === name)]).filter(([, list]) => list.length));
  });
  const remove = (list) => {
    const text = form.prompt.peek();
    const here = chosen(text).filter((tag) => list.includes(tag));
    for (const tag of here) out.set(tag, written(text, tag));
    form.prompt.v = without(text, new Set(here));
  };
  const restore = (tag) => {
    const text = form.prompt.peek();
    const here = new Set(words(text));
    form.prompt.v = putBack(text, out.get(tag) || tag, order.slice(0, order.indexOf(tag)).findLast((x) => here.has(x)));
  };
  const chip = (tag) => h('button.pick', { type: 'button', title: tag, 'aria-pressed': () => (present.v.has(tag) ? 'true' : 'false'), onclick: () => (words(form.prompt.peek()).includes(tag) ? remove([tag]) : restore(tag)) },
    h('span', nameOf(tag)), () => icon(present.v.has(tag) ? 'x' : 'undo', 14));
  return h('div.chosen', () => {
    const sections = JSON.parse(layout.v);
    return sections.length ? sections.map(([name, list]) => h('section',
      h('div.chosen-head', h('h4', t(name)), h('button.text-act', { type: 'button', 'aria-label': `${t(name)} ${t('外す')}`, disabled: () => !list.some((tag) => present.v.has(tag)), onclick: () => remove(list) }, t('外す'))),
      h('div.chosen-chips', list.map(chip)))) : h('p.none', t('まだ何も選んでいません'));
  });
}

const tagGroup = signal('人物');
const tagQuery = signal('');
// Keep a useful composer, tag panel and stage width. On ordinary laptop
// windows (including with browser sidebars) tags stay in the overlay.
const WIDE = matchMedia('(min-width: 1500px)');
const band = signal(WIDE.matches ? 'wide' : '');
const dockOpen = signal(stored('tags.wide') ?? true);
const docked = computed(() => !!band.v && dockOpen.v);
function dock(open) { if (!band.peek()) return; dockOpen.v=open;stored('tags.wide',open); }
WIDE.addEventListener('change',()=>{
  const focused=document.activeElement, inDock=!!focused?.closest('.tagdock'), overlay=document.querySelector('.tagpop:popover-open');
  band.v=WIDE.matches?'wide':'';
  if(WIDE.matches&&overlay){
    const inOverlay=overlay.contains(focused);
    overlay.hidePopover();dock(true);
    requestAnimationFrame(()=>{if(inOverlay){const box=document.querySelector('.tagdock');showGroup(box);firstFocus(box)?.focus({preventScroll:true});}});
  }else if(inDock&&!WIDE.matches)requestAnimationFrame(()=>document.querySelector('.tag-open')?.focus({preventScroll:true}));
});

export const openTags = async (anchor, group) => {
  const request = ++panelRequest;
  await loadTags();
  if (request !== panelRequest || !anchor.isConnected) return;
  if (group) tagGroup.v = group;
  tagQuery.v = '';
  if (!band.peek()) { showTags(anchor); return; }
  dock(true);
  setTimeout(() => { const box = document.querySelector('.tagdock'); showGroup(box); firstFocus(box)?.focus(); });
};
// asked for what is chosen: its category, not the search
const firstFocus = (box) => box?.querySelector(!tagQuery.peek().trim()&&tagGroup.peek() === CHOSEN ? 'nav [aria-current="true"]' : 'input');
const showGroup = (box) => box?.querySelector('nav [aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
const beside = (anchor) => (innerWidth > 860 ? document.querySelector('.composer') : anchor);  // leaves the prompt in sight

function tagBox(close, closeClass) {
  const tab = computed(() => (tagGroup.v === CHOSEN ? -1 : Math.max(0, tags.groups.findIndex((g) => g.name === tagGroup.v))));  // -1: what is chosen
  const selected = computed(() => new Set(words(form.prompt.v)));
  const cached = new Map(tags.list.map((item) => [item.tag, words(item.tag)]));
  const contains = (item) => (cached.get(item.tag) || words(item.tag)).every((part) => selected.v.has(part));
  const entry = (name, i, number) => {
    const count = computed(number);
    return h('button', { type: 'button', title:t(name), 'aria-current': () => (!tagQuery.v.trim() && tab.v === i ? 'true' : 'false'),
      onclick: () => { tagQuery.v = ''; tagGroup.v = name; if(results)results.scrollTop=0; } },
    h('span.tag-category-label',t(name)), () => count.v ? h('span.tag-badge', count.v) : null);
  };
  const category = (group, i) => entry(group.name, i, () => group.list.filter(contains).length);
  let results = null;
  const chip = (item) => h('button.tagchip', { type: 'button', title: item.tag, 'aria-pressed': () => (contains(item) ? 'true' : 'false'), onclick: () => toggleTag(form.prompt, item.tag) }, h('b', lang === 'ja' && item.ja[0] ? item.ja[0] : item.tag), lang === 'ja' && item.ja[0] ? h('span', item.tag) : null);
  const search = h('input.text', { type: 'search', placeholder: t('タグを探す(日本語・英語)'), 'aria-label': t('タグを探す(日本語・英語)'), value: () => tagQuery.v, oninput: (e) => { tagQuery.v = e.target.value; if(results)results.scrollTop=0; } });
  return h('div.tagbox', panelHeader([icon('search', 16), search], close, closeClass),
    h('div.tagbox-in', h('nav', entry(CHOSEN, -1, () => selected.v.size), tags.groups.map(category)),
      h('div.taglist', { ref: (el) => { results = el; } }, () => {
        const query = tagQuery.v.trim();
        if (!query && tab.v < 0) {
          view.v;                          // to the pictures and back: a fresh list, too
          results.scrollTop = 0;
          return untracked(chosenList);
        }
        const list = query ? suggest(query, 60) : tags.groups[tab.v].list;
        return list.length ? list.map(chip) : h('p.none', t('見つかりません'));
      })));
}

// Large phones can exceed 860 CSS pixels in landscape. Treat their
// short, touch-first viewport as a sheet too, without opening the keyboard.
const PHONE_TAG_SHEET = matchMedia('(max-width: 860px), (max-width: 1180px) and (max-height: 500px) and (pointer: coarse)');
const showTags = panel((anchor) => {
  const pop = ownPanel('tag', popover(PHONE_TAG_SHEET.matches ? anchor : beside(anchor), tagBox(() => panelClose(anchor, pop), 'tag-head'),
    { side:'right',cls:'tagpop',safe:true }));
  showGroup(pop.el);
  if (!PHONE_TAG_SHEET.matches) firstFocus(pop.el)?.focus();
});

export function tagDock() {
  const ready = signal(false);
  loadTags().then(() => { ready.v = true; });
  const close = () => { dock(false); document.querySelector('.tag-open')?.focus(); };
  return h('section.tagdock', { 'aria-label': t('タグ'), hidden: () => !docked.v }, () => (docked.v && ready.v ? untracked(() => tagBox(close, 'dock-head')) : null));
}

const openHistory = panel((anchor) => {
  ++panelRequest;
  const query = signal('');
  const seen = new Set();
  const all = [];
  for (const p of live()) if (p.prompt && !seen.has(p.prompt)) { seen.add(p.prompt); all.push(p); }
  const search = h('input.text', { type: 'search', placeholder: t('履歴を探す'), 'aria-label': t('履歴を探す'), oninput: (e) => { query.v = e.target.value.toLowerCase(); } });
  const pop = ownPanel('history', popover(beside(anchor), h('div.histbox', panelHeader([icon('search', 16), search], () => panelClose(anchor, pop)),
    h('div.histlist', () => {
      const list = all.filter((p) => p.prompt.toLowerCase().includes(query.v)).slice(0, 80);
      return list.length ? list.map((p) => h('button', { type: 'button', onclick: () => { const was = values(); form.prompt.v = p.prompt; pop.close(); replaced(was, t('プロンプトを入れました')); } }, h('img', { src: `/thumb/${p.uid}`, loading: 'lazy', alt: '', style: { background: `#${p.color || '888'}` } }), h('span', p.prompt))) : h('p.none', t('まだありません'));
    })), { side: 'right', cls: 'histpop', safe:true }), anchor);
  if (!PHONE_TAG_SHEET.matches) search.focus();
});

// --- presets: the whole form under a name ---
const openPresets = panel((anchor) => {
  ++panelRequest;
  const write = (list) => api('/api/presets', { presets: list }).then((r) => { presets.v = r.presets; }).catch(failed);
  const save = async () => {
    pop.close();
    const name = await ask(t('プリセットとして保存'), { value: '', placeholder: t('名前(例: 夜の街・縦長)'), ok: t('保存'), text: t('いまのプロンプトと設定をまとめて保存します') });
    if (!name) return;
    const { seed, ...params } = values();
    write([...presets.peek().filter((p) => p.name !== name), { name, params, cover: live()[0]?.uid || '' }]).then(() => toast(t('保存しました')));
  };
  const pop = ownPanel('preset', popover(beside(anchor), h('div.presetbox',
    panelHeader(h('b', t('プリセット')), () => panelClose(anchor, pop), 'preset-head'),
    h('div.preset-list', () => (presets.v.length ? presets.v.map((p) => h('div.preset',
      h('button.preset-main', { type: 'button', onclick: () => { const was = values(); fill(p.params, { seed: false }); pop.close(); replaced(was, t('「{x}」を読み込みました', { x: p.name })); } },
        p.cover && pictures.byId.has(p.cover) ? h('img', { src: `/thumb/${p.cover}`, alt: '' }) : h('span.noimg', icon('sliders')),
        h('span', h('b', p.name), h('small', `${p.params.width}×${p.params.height} ・ ${p.params.prompt.slice(0, 60) || t('プロンプトなし')}`))),
      iconButton('trash', t('消す'), () => write(presets.peek().filter((x) => x !== p)), { class: 'ib tiny' }))) : h('p.none', t('よく使う設定に名前を付けて、いつでも呼び出せます')))),
    h('div.actions', button('plus', t('いまの設定を保存'), save, { class: 'btn primary' }), button('undo', t('最初の状態に戻す'), () => { const was = values(); fill({ ...START, prompt: '' }); pop.close(); replaced(was, t('最初の状態に戻しました')); }))), { side: 'right', cls: 'presetpop', safe:true }), anchor);
});
