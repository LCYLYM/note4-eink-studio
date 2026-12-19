import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { Note4Vm } from '../web/vm.js';
import { STATE_KEY, checkLegacySource, generateLegacyShim } from '../shared/unified-app/es5-shim-generator.mjs';
import { matchNumberLine, matchesCupGauge } from '../shared/unified-app/counter-presentation.mjs';
import { createUnifiedRuntime } from '../shared/unified-app/runtime.mjs';
import { validateApp } from '../shared/unified-app/validate.mjs';
import v1 from '../shared/unified-app/water-tracker-v1.json' with { type: 'json' };
import v2 from '../shared/unified-app/water-tracker-v2.json' with { type: 'json' };

const file = path => readFileSync(new URL('../' + path, import.meta.url));
const wasm = await Note4Vm.create(file('wasm/note4_vm.wasm'), file('firmware/main/js_font16.bin'), 300,
  file('firmware/main/js_fonts_aa.bin'));
const firstDay = Date.UTC(2026, 11, 17) / 86400000;
const shims = new Map([[v1, generateLegacyShim(v1)], [v2, generateLegacyShim(v2)]]);
assert.match(shims.get(v1).appId, /^[a-f0-9]{8}$/);
assert.equal(shims.get(v1).appId, shims.get(v2).appId);
assert.notEqual(shims.get(v1).appId, generateLegacyShim({ ...v1, id: 'another-counter' }).appId);

let now = Date.UTC(2026, 11, 17, 15, 59);
let offline = false;
let networkCalls = 0;
const network = () => { networkCalls++; throw new Error(offline ? 'offline' : 'unexpected network request'); };
let unified, sandbox;
const local = new Map();
const legacyKv = new Map();
let legacyWrites = 0;
let unifiedWrites = 0;
let screen, staging;
const ui = {
  clear(gray) { assert.equal(gray, 15); staging = { text: [], rect: [] }; },
  text(x, y, text, scale, gray, width) {
    assert.ok(x >= 0 && y >= 0 && x + width <= 400 && y + 16 * scale <= 300);
    staging.text.push({ x, y, text, scale, gray, width });
  },
  rect(x, y, width, height, gray) {
    assert.ok(x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 400 && y + height <= 300);
    staging.rect.push({ x, y, width, height, gray });
  },
  present() { screen = staging; },
  tick(ms) { assert.equal(ms, 60000); },
};
const store = {
  get(key) { assert.equal(key, STATE_KEY); return legacyKv.get(key) ?? null; },
  set(key, value) {
    assert.equal(key, STATE_KEY);
    assert.ok(Buffer.byteLength(value) <= 4096);
    legacyKv.set(key, value);
    legacyWrites++;
  },
};
function wasmAtFixedClock(callback) {
  const original = Date.now;
  Date.now = () => now;
  try {
    assert.equal(callback(), 0, wasm.log());
  } finally {
    Date.now = original;
  }
  assert.equal(wasm.oob().count, 0);
  assert.equal(wasm.netQueue.length, 0);
}

function start(app) {
  const shim = shims.get(app);
  unified = createUnifiedRuntime(app, {
    now: () => now,
    load: id => local.get(id) ?? null,
    save(id, value) { local.set(id, value); unifiedWrites++; },
    request: network,
  });
  sandbox = createContext({ ui, store, Date: { now: () => now }, net: { request: network } });
  runInContext(shim.source, sandbox, { timeout: 1000 });
  runInContext('on_start()', sandbox, { timeout: 1000 });
  const previousStore = wasm.store();
  wasmAtFixedClock(() => wasm.start(shim.source, previousStore, shim.refresh));
  assert.equal(wasm.tickMs(), 60000);
  assert.ok(wasm.dirty(), 'WASM redraw on start');
}
function step(key) {
  const changed = key ? unified.key(key) : unified.tick();
  runInContext(key ? 'on_key(' + JSON.stringify(key) + ')' : 'on_tick()', sandbox, { timeout: 1000 });
  wasmAtFixedClock(() => key ? wasm.key(key) : wasm.tick());
  assert.equal(wasm.dirty(), changed, 'WASM dirty flag');
}

const archived = [{ date: firstDay, count: 1, target: 9 }];
const labels = ['喝一杯', '撤销', '增加目标', '减少目标', '保存'];
const state = (count, target, undoStack, history = [], date = firstDay) => ({
  version: 1, appId: 'water-tracker', utcOffsetMinutes: 480,
  count, history, lastDate: date, undoStack, params: { dailyTarget: target },
});
function verify(expected, focus, version = 1) {
  const header = version === 1 ? '喝水记录' : '喝水记录新版';
  const hint = version === 1 ? '少量多次喝水' : '记得补水和休息';
  const target = expected.params.dailyTarget;
  assert.deepEqual(unified.screen(), {
    focus, count: expected.count, target,
    blocks: [
      { type: 'header', text: header, items: null },
      { type: 'metric', text: '今日杯数', items: null },
      { type: 'progress', text: '饮水进度', items: null },
      { type: 'text', text: hint, items: null },
      { type: 'actionList', text: '', items: labels.map((label, i) =>
        ({ label, action: ['increment', 'undo', 'raiseTarget', 'lowerTarget', 'save'][i] })) },
    ],
  });
  assert.deepEqual(screen.text.map(x => [x.y, x.text, x.gray]), [
    [8, header, 0], [38, '今日杯数', 0], [110, '饮水进度', 0], [158, hint, 0],
    ...labels.map((label, i) => [181 + i * 22, label, i === focus ? 15 : 0]),
  ]);
  assert.deepEqual(screen.rect.filter(rect => rect.y >= 179), [
    { x: 10, y: 179 + 22 * focus, width: 380, height: 20, gray: 0 },
  ]);
  const sandboxPixels = new Uint8Array(400 * 300).fill(15);
  for (const { x, y, width, height, gray } of screen.rect) {
    for (let row = y; row < y + height; row++) sandboxPixels.fill(gray, row * 400 + x, row * 400 + x + width);
  }
  const raw = legacyKv.get(STATE_KEY);
  assert.deepEqual(JSON.parse(raw), expected);
  assert.equal(local.get('water-tracker'), raw);
  assert.deepEqual(wasm.store(), { [STATE_KEY]: raw });
  assert.equal(networkCalls, 0);
  const pixels = wasm.pixels(false);
  assert.equal(pixels.length, 400 * 300);
  assert.ok(pixels.includes(0) && pixels.includes(15), 'WASM has ink and paper');
  for (const [renderer, frame] of [['ES5 sandbox', sandboxPixels], ['NOTE4 WASM', pixels]]) {
    const pixel = (x, y) => frame[y * 400 + x];
    assert.ok(matchNumberLine(pixel, expected.count + ' / ' + target, 10, 58, 15), renderer + ': displayed count and target');
    assert.ok(matchesCupGauge(pixel, expected.count, target, 10, 130, 380, 24, 15), renderer + ': cup outlines and fill');
  }
  return pixels;
}

start(v1);
verify(state(0, 8, []), 0);
console.log('ok 01 冷启动: 0 / 8, focus 0, initial KV');
step('ok');
verify(state(1, 8, [0]), 0);
console.log('ok 02 加一: 1 / 8, undo stack [0]');
step('down');
verify(state(1, 8, [0]), 1);
step('ok');
verify(state(0, 8, []), 1);
step('ok');
verify(state(0, 8, []), 1);
console.log('ok 03 撤销: 0 / 8, empty undo is a no-op');
step('down');
verify(state(0, 8, []), 2);
step('ok');
verify(state(0, 9, []), 2);
console.log('ok 04 改目标: 0 / 9, target persisted');
offline = true;
step('up');
step('up');
step('ok');
verify(state(1, 9, [0]), 0);
step('up');
verify(state(1, 9, [0]), 4);
const offlineWrites = [legacyWrites, unifiedWrites];
step('ok');
assert.deepEqual([legacyWrites, unifiedWrites], offlineWrites.map(n => n + 1));
verify(state(1, 9, [0]), 4);
start(v1);
verify(state(1, 9, [0]), 0);
console.log('ok 05 断网保存: 1 / 9 after local write and restart, 0 network requests');
now += 60000;
step();
verify(state(0, 9, [], archived, firstDay + 1), 0);
step();
verify(state(0, 9, [], archived, firstDay + 1), 0);
console.log('ok 06 跨日: 0 / 9, previous day archived once (1 / 9)');
step('ok');
const preserved = state(1, 9, [0], archived, firstDay + 1);
const v1Pixels = verify(preserved, 0);
const versionWrites = [legacyWrites, unifiedWrites];
start(v2);
assert.notDeepEqual(verify(preserved, 0, 2), v1Pixels);
assert.deepEqual([legacyWrites, unifiedWrites], versionWrites);
console.log('ok 07 更新: v2 display, 1 / 9 + history + undo preserved without rewriting KV');
start(v1);
assert.deepEqual(verify(preserved, 0), v1Pixels);
assert.deepEqual([legacyWrites, unifiedWrites], versionWrites);
console.log('ok 08 回退: v1 pixels restored, 1 / 9 + history + undo preserved');

for (const source of ['let a = 1;', 'const a = 1;', 'var f = () => 1;', 'var a = `x`;', 'class A {}']) {
  assert.throws(() => checkLegacySource(source), SyntaxError);
}
assert.throws(() => checkLegacySource(' '.repeat(65537)), RangeError);
assert.throws(() => validateApp({ ...v1, params: {} }), /stateSchema.targetParam/);
const badAction = structuredClone(v1);
badAction.components[4].items[0].action = 'unknown';
assert.throws(() => validateApp(badAction), /component action/);
assert.throws(() => generateLegacyShim(v1, '1.9.9'), /minimum runtime/);

let original = 'not JSON';
let writes = 0;
let failWrite = false;
const host = {
  now: () => now,
  load: () => original,
  save(valueId, value) {
    assert.equal(valueId, v1.id);
    if (failWrite) throw new Error('storage unavailable');
    writes++;
    original = value;
  },
};
assert.throws(() => createUnifiedRuntime(v1, host), /Invalid or incompatible local app state/);
assert.equal(original, 'not JSON');
assert.equal(writes, 0);
original = null;
const emptyV2 = createUnifiedRuntime(v2, host);
assert.equal(emptyV2.screen().target, 10);
assert.equal(writes, 1);
failWrite = true;
assert.throws(() => emptyV2.key('ok'), /storage unavailable/);
assert.equal(emptyV2.screen().count, 0);
assert.equal(JSON.parse(original).count, 0);
console.log('ok validation: invalid declaration/ES5/runtime and failed or corrupt KV are rejected');
console.log('M2 PASS: 8/8 scenarios; unified reference runtime + ES5 sandbox + legacy NOTE4 WASM');
