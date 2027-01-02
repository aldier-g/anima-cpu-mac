// What the page knows: the server's state, the pictures, the form. Everything arrives over one event stream.
import { signal, effect, later, stored, t, untracked } from './core.js';

export const server = signal(null);       // /api/state
export const settings = signal({});
export const queue = signal({ current: null, waiting: [], count: 0, left: 0, paused: false });
export const progress = signal(null);     // of the picture being drawn
export const queueFeedback = signal(null); // short-lived receipt/outcome, not a second queue
let queueFeedbackTimer = 0;
const terminalReceipts = new Map();
const terminalKinds = new Set(['done', 'error', 'cancelled']);
export function showQueueFeedback(kind, text, jobId = null, ms = 2400) {
  const stamp = performance.now();
  if (jobId !== null && terminalKinds.has(kind)) {
    terminalReceipts.delete(jobId);
    terminalReceipts.set(jobId, stamp);
    if (terminalReceipts.size > 32) terminalReceipts.delete(terminalReceipts.keys().next().value);
  }
  clearTimeout(queueFeedbackTimer);
  queueFeedback.v = { kind, text, jobId, stamp };
  queueFeedbackTimer = setTimeout(() => { queueFeedback.v = null; }, ms);
}
export function acknowledgePictureJobs(jobs, started) {
  const now = performance.now();
  for (const [id, stamp] of terminalReceipts) if (now - stamp > 30000) terminalReceipts.delete(id);
  const last = queueFeedback.peek();
  if (jobs.some((id) => terminalReceipts.has(id)) || (last && terminalKinds.has(last.kind) && last.stamp >= started)) return;
  showQueueFeedback('accepted', t('待ち列に追加しました'));
}
export const engine = signal({ state: 'off' });
export const monitor = signal(null);
export const history = [];                // of the monitor, for its curve
export const loras = signal([]);
export const presets = signal([]);
export const online = signal(true);
export const scanning = signal(null);
export const view = signal(stored('view') === 'browse' ? 'browse' : 'draw');
effect(() => stored('view', view.v));

// --- talking to the server ---
export async function api(path, body, raw) {
  const options = body === undefined && !raw ? {} : { method: 'POST', headers: { 'X-Anima': '1' }, body: raw ? raw.body : JSON.stringify(body) };
  if (raw && raw.name) options.headers['X-Name'] = encodeURIComponent(raw.name);
  let res;
  try { res = await fetch(path, options); } catch { throw new Error(t('サーバーにつながりません。起動しているか確認してください')); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const error=new Error(t(data.error||'')||`HTTP ${res.status}`);error.status=res.status;error.code=data.error;throw error; }
  return data;
}

// --- short messages at the bottom ---
export const toasts = signal([]);
let toastId = 0;
export function toast(text, { kind = '', action = null, label = '', ms = 4200 } = {}) {
  const item = { id: ++toastId, text, kind, action, label };
  toasts.v = [...toasts.peek().filter((x) => x.text !== text), item].slice(-4);
  setTimeout(() => dismiss(item.id), ms);
  return item.id;
}
export const dismiss = (id) => { toasts.v = toasts.peek().filter((x) => x.id !== id); };
export const failed = (e) => toast(e.message || String(e), { kind: 'bad', ms: 8000 });

// --- pictures ---
export const pictures = { all: [], byId: new Map(), rev: 0 };
export const changedAt = signal(0);       // counts up when the pictures change
export const albums = signal([]);

function unpack(data) {
  const shared = data.shared;
  return data.rows.map((r) => {
    const o = {};
    data.columns.forEach((c, i) => { o[c] = c in shared && r[i] !== null ? shared[c][r[i]] : r[i]; });
    o.prompt ||= '';
    o.loras ||= [];
    o.albums ||= [];
    return o;
  });
}
let syncing = null,libraryGeneration=0;
export function sync(want = Infinity) {
  if (want <= pictures.rev) return Promise.resolve();
  if (syncing) return syncing.then(() => Number.isFinite(want) && pictures.rev < want ? sync(want) : undefined);
  const generation=libraryGeneration;
  syncing ||= (async () => {
    try {
      const data = await api(`/api/images${pictures.rev ? `?since=${pictures.rev}` : ''}`);
      if(generation!==libraryGeneration)return;
      const rows = unpack(data);
      if (data.since) {
        for (const uid of data.gone) pictures.byId.delete(uid);
        for (const p of rows) pictures.byId.set(p.uid, p);
        if (rows.length || data.gone.length) pictures.all = [...pictures.byId.values()].sort((a, b) => b.created - a.created || (a.uid < b.uid ? 1 : -1));
      } else {
        pictures.all = rows;
        pictures.byId = new Map(rows.map((p) => [p.uid, p]));
      }
      pictures.rev = data.rev;
      albums.v = data.albums;
      changedAt.v++;
    } catch (e) { failed(e); } finally { syncing = null; }
  })();
  return syncing;
}
function refreshLibrary() {
  libraryGeneration++;pictures.rev=0;
  return syncing?syncing.then(()=>sync()):sync();
}
export const live = () => pictures.all.filter((p) => !p.trashed);

export async function favourite(uids, fav) {
  for (const u of uids) { const p = pictures.byId.get(u); if (p) p.fav = fav ? 1 : 0; }
  changedAt.v++;
  try { await api('/api/images/fav', { uids, fav }); } catch (e) { failed(e); }
}
const undoable = [];
export async function discard(uids) {
  if (!uids.length) return;
  const now = Date.now() / 1000;
  for (const u of uids) { const p = pictures.byId.get(u); if (p) p.trashed = now; }
  changedAt.v++;
  try {
    const { done } = await api('/api/images/trash', { uids });
    if(done.length)undoable.push(done);
    if(done.length!==uids.length){await refreshLibrary();toast(t('一部の画像はゴミ箱に移せませんでした'),{kind:'bad',...(done.length?{label:t('元に戻す'),action:undo}:{}),ms:8000});}
    else toast(done.length > 1 ? t('{n}枚をゴミ箱に移しました', { n: done.length }) : t('ゴミ箱に移しました'), { label: t('元に戻す'), action: undo, ms: 8000 });
  } catch (e) { failed(e);refreshLibrary(); }
}
export async function undo() {
  const uids = undoable.pop();
  if (!uids) return;
  try { const {done}=await api('/api/images/restore',{uids});if(done.length!==uids.length){await refreshLibrary();toast(t('一部の画像は元に戻せませんでした'),{kind:'bad'});}else toast(t('元に戻しました')); } catch (e) { failed(e); }
}
export async function albumAct(action, uids, album, name) {
  try { return (await api('/api/images/album', { action, uids, album, name })).album; } catch (e) { failed(e); return null; }
}

// --- the event stream: open while the page is seen, or while a picture is being drawn ---
const listeners = {};
export const on = (event, fn) => (listeners[event] ||= []).push(fn);
let source = null;
let sourceFor = '';

function open(watching) {
  const url = `/api/events?monitor=${watching ? 1 : 0}`;
  if (source && sourceFor === url && source.readyState !== 2) return;
  if (source) source.close();
  source = new EventSource(url);
  sourceFor = url;
  const handle = {
    hello(d) { online.v=true;engine.v=d.engine;
      const restarted=queue.peek().epoch&&queue.peek().epoch!==d.queue.epoch;
      if(restarted){libraryGeneration++;pictures.rev=0;}
      setQueue(d.queue);
      if(restarted&&syncing)syncing.then(()=>sync());else sync(restarted?Infinity:d.rev);
    },
    queue: setQueue,
    progress(d) { progress.v = { ...d, at: performance.now() }; },
    engine(d) { engine.v = d; },
    monitor(d) { history.push(d.cpu); if (history.length > 60) history.shift(); monitor.v = d; },
    library(d) { sync(d.rev); },
    loras(d) { loras.v = d; },
    presets(d) { presets.v = d; },
    settings(d) { settings.v = d; },
    scan(d) { scanning.v = d.done < d.total ? d : null; },
    notice(d) { toast(t(d.text)); },
    done(d) { drawn.v++; showQueueFeedback('done', t('生成が完了しました'), d.id); },
    failed(d) { showQueueFeedback('error', d.message || t('生成に失敗しました'), d.id, 8000); },
    cancelled(d) { showQueueFeedback('cancelled', t('中止しました'), d.id); },
  };
  for (const [name, fn] of Object.entries(handle)) {
    source.addEventListener(name, (e) => { const d = JSON.parse(e.data); fn(d); for (const l of listeners[name] || []) l(d); });
  }
  source.onerror = () => { online.v = false; if (source && source.readyState === 2) setTimeout(connect, 2000); };
}
function setQueue(q) {
  if (queue.peek().epoch && q.epoch !== queue.peek().epoch) {
    terminalReceipts.clear();
    clearTimeout(queueFeedbackTimer);
    queueFeedback.v = null;
    progress.v = null;
  }
  queue.v = q;
  progress.v = q.current && { ...q.current.progress, at: performance.now() };
  // A concurrent library fetch may have begun before the image was added.
  const want = Math.max(0, ...Object.values(q.results || {}).map(r => r.rev || 0));
  if (pictures.rev < want) sync(want).then(() => { if (pictures.rev < want) return sync(want); });

}
export function connect() {
  const seen = document.visibilityState === 'visible';
  if (!seen && !queue.peek().current && !queue.peek().count) { // nobody looks and nothing happens: the server may rest
    if (source) source.close();
    source = null;
    return;
  }
  open(seen && settings.peek().monitor !== false);
}
document.addEventListener('visibilitychange', () => setTimeout(connect, document.visibilityState === 'visible' ? 0 : 1500));
effect(() => { if (!queue.v.current && !queue.v.count && document.visibilityState !== 'visible') untracked(connect); });
effect(() => { settings.v.monitor; if (source) untracked(connect); });

export async function boot() {
  const s = await api('/api/state');
  server.v = s;
  settings.v = s.settings;
  loras.v = s.loras;
  presets.v = s.presets;
}
export async function change(values) {
  const recoveringModel = Object.hasOwn(values, "model") && server.peek()?.missing?.length;
  settings.v = { ...settings.peek(), ...values };
  try { const r = await api('/api/settings', values); settings.v = r.settings; if (recoveringModel) location.reload(); } catch (e) { failed(e); await boot(); }
}

// --- the form: what the next picture will be ---
export const RATIOS = [['9:16', [[384, 688], [576, 1024], [768, 1344], [896, 1632]]], ['2:3', [[416, 640], [640, 960], [832, 1216], [1024, 1536]]],
  ['3:4', [[448, 592], [672, 896], [864, 1152], [1088, 1440]]], ['1:1', [[512, 512], [768, 768], [1024, 1024], [1248, 1248]]],
  ['4:3', [[592, 448], [896, 672], [1152, 864], [1440, 1088]]], ['3:2', [[640, 416], [960, 640], [1216, 832], [1536, 1024]]],
  ['16:9', [[688, 384], [1024, 576], [1344, 768], [1632, 896]]]];
export const EFFORTS = [{ name: 'はやい', steps: 4, hires_steps: 1 }, { name: 'ていねい', steps: 8, hires_steps: 1 }, { name: 'じっくり', steps: 12, hires_steps: 2 }];
// "safe" is one of the model's own tags: without it, it now and then draws people with far less on than asked for
export const START = { prompt: '', prefix: 'masterpiece, best quality, safe', negative: 'worst quality, low quality, blurry, jpeg artifacts', width: 832, height: 1216 };
export const QUALITY = START.prefix;
const kept = stored('form') || {};
export const form = {};                   // one signal for each setting
export const count = signal(stored('count') || 1);
export const endless = signal(false);
const drawn = signal(0);                  // pictures finished: with every one, the times are known better

export function defaults() {
  const d = {};
  for (const [k, spec] of Object.entries(server.peek().fields)) if (k !== 'column' && k !== 'line') d[k] = spec[0];
  return { ...d, loras: [], ...START };
}
export function openForm() {
  const base = defaults();
  for (const k of Object.keys(base)) form[k] = signal(k in kept && typeof kept[k] === typeof base[k] ? kept[k] : base[k]);
  const save = later(() => stored('form', values()), 400);
  effect(() => { for (const k in form) form[k].v; save(); });
  addEventListener('pagehide', () => save.now());
  effect(() => stored('count', count.v));
  effect(() => { for (const k of TIMED) form[k].v; settings.v; drawn.v; ask(); });
  server.touch();                         // whoever waits for the form can go on
}
export function values() {
  const out = {};
  for (const k in form) out[k] = form[k].peek();
  return out;
}
const savedEdit=stored('editSource');
export const editSource=signal(savedEdit&&typeof savedEdit.uid==='string'&&/^[0-9a-f]{12}$/.test(savedEdit.uid)&&typeof savedEdit.input==='string'&&/^[0-9a-f]{12}\.(png|jpg|webp)$/.test(savedEdit.input)?savedEdit:null);
effect(()=>stored('editSource',editSource.v));
export function fill(params, { seed = true, inputs = true } = {}) {
  if (inputs) editSource.v = null;
  const base = defaults();
  for (const k in form) {
    if (k === 'seed' && !seed) continue;
    if (!inputs && ['init', 'mask', 'ref'].includes(k)) continue;
    form[k].v = k in params && params[k] !== null ? params[k] : k === 'negative' ? form[k].peek() : k === 'prefix' ? '' : base[k];
  }
}

// after something replaced the form: a way back
export function replaced(before, text) {
  const changed = Object.keys(before).some((k) => JSON.stringify(before[k]) !== JSON.stringify(form[k].peek()));
  toast(text, changed && before.prompt ? { label: t('元に戻す'), action: () => { for (const k in before) form[k].v = before[k]; }, ms: 7000 } : {});
}

export function firstPass(p) {             // the size of the first of two stages, as in timing.py
  const { width: w, height: hgt } = p;
  if (p.hires === 'off' || p.init || (p.hires === 'auto' && w * hgt < 500000)) return null;
  const r = Math.max(p.hires_ratio, Math.sqrt(250000 / (w * hgt)));
  return r > 0.95 ? null : [Math.round(w * r / 16) * 16, Math.round(hgt * r / 16) * 16];
}

// --- how long it will take: the server knows, from the pictures this computer has drawn ---
export async function estimate(list) {    // seconds for each, null for what is not known yet
  try { return (await api('/api/estimate', { params: list })).seconds; } catch { return list.map(() => null); }
}
const TIMED = ['width', 'height', 'steps', 'cfg', 'sampler', 'hires', 'hires_steps', 'hires_ratio', 'hires_upscaler', 'loras', 'ref', 'ref_mp', 'init', 'mask', 'sigmas', 'cache'];
export const formTime = signal(null);     // for one picture as the form is now
export const effortTimes = signal([]);    // and for each of EFFORTS
let asked = 0;
const ask = later(async () => {
  const mine = ++asked;
  const p = {};
  for (const k of TIMED) p[k] = form[k].peek();
  const [now, ...others] = await estimate([p, ...EFFORTS.map((e) => ({ ...p, steps: e.steps, hires_steps: e.hires_steps }))]);
  if (mine === asked) { formTime.v = now; effortTimes.v = others; }
}, 30);

export async function draw(extra = {}) {
  const body = { params: { ...values(), ...extra.params }, count: extra.count ?? (endless.peek() ? 1 : count.peek()), repeat: extra.repeat ?? endless.peek(), variants: extra.variants, origin: extra.origin };
  const edit = editSource.peek();
  if (!body.origin && edit && body.params.init === edit.input && body.params.mask && !extra.params?.init) body.edit_source = edit.uid;
  const idle = !queue.peek().current;
  try {
    const { jobs, deduplicated } = await api('/api/generate', body);
    if (deduplicated) jobs.deduplicated = true;
    document.dispatchEvent(new CustomEvent('drawing', { detail: { jobs, idle } }));
    return jobs;
  } catch (e) {
    if(body.edit_source&&e.status===409&&e.code==='edit_source_unverified'){
      if(editSource.peek()===edit)editSource.v=null;
      failed(new Error(t('元画像との関連付けを確認できません。元画像から「一部を直す」を選び直すか、もう一度描くと派生扱いなしで生成します。')));
      return null;
    }
    if(extra.origin)throw e;failed(e);return null;
  }
}
export const queueAct = (action, job) => api('/api/queue', { action, job }).catch(failed);
