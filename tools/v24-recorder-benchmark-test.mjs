import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note-v24-'));
const storage = createStorage(':memory:');
try {
  const opts = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  const outfile = join(temp, 'core.mjs');
  await Promise.all([
    build({...opts, outfile, stdin: {resolveDir: root, contents: [
      "export {Platform} from './server/src/index.ts';",
      "export {runPlaytest} from './server/src/vm-check.ts';",
      "export {parsePlaytestSuite, mergeRecordedPlaytest} from './server/src/playtest.ts';",
    ].join('\n')}}),
    build({...opts, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform, runPlaytest, parsePlaytestSuite, mergeRecordedPlaytest} = await import(pathToFileURL(outfile));
  const result = await runPlaytest({js: {refresh: 'clear', source: [
    'function on_start(){ui.clear(15);ui.rect(10,10,120,100,8);ui.present();}',
    'function on_key(){ui.clear(0);ui.rect(10,10,120,100,15);ui.present();}',
  ].join('\n')}}, [{type: 'key', key: 'ok'}, {type: 'tick', ms: 10, expect: {changed: false}}]);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.initial.contrast, {darkPixelRatio: 0, heavyBlackRisk: false, lowContrastRisk: true});
  assert.deepEqual(result.steps[0].contrast, {darkPixelRatio: 0.9, heavyBlackRisk: true, lowContrastRisk: false});
  assert.deepEqual(result.steps[1].contrast, result.steps[0].contrast);
  assert.equal(result.einkSummary.maxDarkPixelRatio, 0.9);
  assert.equal(result.einkSummary.heavyBlackRisk, true);
  assert.equal(result.einkSummary.lowContrastRisk, true);
  assert.match(result.einkSummary.coachingHints.join(' '), /深色覆盖.*中灰/);
  const ordinary = await runPlaytest({js: {refresh: 'clear', source: 'function on_start(){ui.clear(15);ui.rect(10,10,80,80,3);ui.present();}'}},
    [{type: 'tick', ms: 1, expect: {changed: false}}]);
  assert.equal(ordinary.ok, true, ordinary.error);
  assert.equal(ordinary.einkSummary.heavyBlackRisk, false);
  assert.equal(ordinary.einkSummary.lowContrastRisk, false);
  console.log('ok contrast: real 16-gray WASM startup, heavy redraw, retained idle frame, and normal dark ink');

  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const request = (path, body) => platform.fetch(new Request('http://localhost/api' + path, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  }));
  const listing = await request('/benchmarks');
  assert.equal(listing.status, 200);
  const {benchmarks} = await listing.json();
  assert.deepEqual(benchmarks.slice(0, 2), [{id: 'sokoban-v22', title: '推箱子'}, {id: 'dungeon-v22', title: '迷你地牢'}]);
  for (const path of ['/benchmarks/__proto__', '/benchmarks/%2e%2e%2fpackage.json', '/benchmarks/dungeon-v22/tests']) {
    assert.equal((await request(path)).status, 404);
  }
  assert.equal((await request('/benchmarks', {})).status, 405);
  const loaded = [];
  for (const {id} of benchmarks.slice(0, 2)) {
    const item = await request('/benchmarks/' + id);
    assert.equal(item.status, 200);
    const benchmark = await item.json();
    for (const [path, contents] of Object.entries(benchmark.files)) {
      assert.equal(contents, await readFile(join(root, 'examples', id, path), 'utf8'));
    }
    const {runtime, ...manifest} = JSON.parse(benchmark.files['manifest.json']);
    assert.equal(runtime, 'game@1');
    const created = await request('/works', {spec: {...manifest, js: {...manifest.js, files: benchmark.files}}});
    assert.equal(created.status, 201, await created.clone().text());
    const work = await created.json();
    assert.match(work.spec.js.source, /createGameRuntime/);
    assert.deepEqual(work.spec.js.files, benchmark.files);
    loaded.push(work);
  }
  console.log('ok benchmarks: read-only allowlist, encoded traversal denied, both source projects load as virtual works');

  const code = await readFile(join(root, 'web/studio.js'), 'utf8');
  let executions = 0;
  let presented = true;
  let nextTick, focusRounds = 0;
  let vmStore, heroLoad;
  const keys = [];
  const listeners = new Map(), touches = [], utterances = [];
  const voiceInput = {value: '模拟语音'};
  const voiceSubmit = {}, voiceToggle = {};
  const controls = {'#voiceSimInput': voiceInput, '#voiceSimForm button[type="submit"]': voiceSubmit, '[data-act="toggleSimText"]': voiceToggle};
  let hardwareContext;
  const canvas = {id: 'screen', setPointerCapture() {},
    getBoundingClientRect: () => ({left: 10, top: 20, width: 200, height: 150})};
  const browser = runInNewContext(code.slice(0, code.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
    vm = fakeVm;
    ({S, ACTS, press, recordPreviewInput, playtestTouchInput, playtestPoint, recorderHtml, save, syncRecorderVoice, animateLoop,
      stubPreview(restart, request) { run = restart; api = request; },
      stubAfterRun(callback) { afterRun = callback; },
      stubRender(callback) { render = () => callback(runHero(S.heroId, true)); }});
  `, {
    document: {body: {insertAdjacentHTML() {}}, querySelector: selector => controls[selector] ?? null,
      addEventListener(type, listener) { listeners.set(type, listener); }},
    window: {addEventListener() {}}, Note4USB: EventTarget,
    createSimHardwareVoice: ({getCtx}) => { hardwareContext = getCtx; return {idleHint: () => ''}; }, structuredClone,
    runSimulatorVoiceTurn: ({utterance}) => utterances.push(utterance),
    setTimeout: callback => { nextTick = callback; }, clearTimeout: () => { nextTick = null; },
    clearInterval() {}, interruptSimulatorVoice() {}, location: {hash: ''},
    fakeVm: {pixels: () => Uint8Array.of(executions), oob: () => ({count: 0}), dirty: () => presented,
      tickMs: () => 1000, tick: () => { focusRounds++; return 0; }, store: () => vmStore ?? {focusRounds: String(focusRounds)},
      setClock() {}, start(source, store) { assert.equal(source, 'home-template'); vmStore = store; return 0; },
      key(key) { keys.push(key); vmStore = {...vmStore, key}; return 0; },
      playtestTouch(...args) { touches.push(args); return run(); }},
  });
  const work = loaded[1];
  browser.S.view = 'app';
  browser.S.work = work;
  const record = browser.S.recording = {workId: work.id, revision: work.rev, active: true, ready: true, steps: [],
    submittedPixels: Uint8Array.of(executions)};
  const run = () => { executions++; return 0; };
  const point = browser.playtestPoint({clientX: 55, clientY: 155}, canvas);
  assert.deepEqual({...point}, {x: 90, y: 270});
  const outside = browser.playtestPoint({clientX: 999, clientY: -10}, canvas);
  assert.deepEqual({...outside}, {x: 399, y: 0});
  browser.recordPreviewInput({type: 'key', key: 'ok'}, run);
  const drag = browser.playtestTouchInput({x: 150, y: 110}, {x: 190, y: 110});
  browser.recordPreviewInput(drag, run);
  const tap = browser.playtestTouchInput(point, point);
  browser.recordPreviewInput(tap, () => 0);
  assert.deepEqual(JSON.parse(JSON.stringify(record.steps)), [
    {type: 'key', key: 'ok', expect: {changed: true}},
    {type: 'touch', gesture: 'drag', x: 150, y: 110, end_x: 190, end_y: 110, expect: {changed: true}},
    {type: 'touch', gesture: 'tap', x: 90, y: 270, expect: {changed: false}},
  ]);
  assert.match(browser.recorderHtml(record), /3\/32 步/);
  const path = '/works/' + work.id + '/playtest/recording';
  const body = {base_rev: work.rev, steps: JSON.parse(JSON.stringify(record.steps.slice(0, 2)))};
  const generated = await request(path, body);
  assert.equal(generated.status, 200, await generated.clone().text());
  const {source, case_id} = await generated.json();
  const existing = parsePlaytestSuite(work.spec.js.files['tests/playtest.json']);
  const merged = parsePlaytestSuite(source);
  const {regression, ...unmarked} = merged.at(-1);
  assert.equal(parsePlaytestSuite(JSON.stringify({cases: [unmarked]}))[0].regression, false);
  assert.deepEqual(merged.slice(0, -1), existing);
  assert.deepEqual(JSON.parse(source).cases.at(-1).expect, {changed: true});
  assert.deepEqual(merged.at(-1), {id: case_id, title: '录制回放 1', regression: true, steps: body.steps, expect: {changed: true}});
  assert.equal(mergeRecordedPlaytest(source, body.steps).case_id, 'recording-2');
  assert.equal(platform.work('dev-user', work.id).rev, work.rev);
  const saved = await request(path, {...body, save: true});
  assert.equal(saved.status, 200, await saved.clone().text());
  const latest = (await saved.json()).work;
  assert.equal(latest.spec.js.files['tests/playtest.json'], source);
  const replay = await request('/works/' + work.id + '/playtest', {base_rev: latest.rev, case_id});
  assert.equal((await replay.json()).ok, true);
  assert.equal((await request(path, {...body, save: true})).status, 409);
  const invalid = platform.save('dev-user', {...work.spec, js: {...work.spec.js,
    files: {...work.spec.js.files, 'tests/playtest.json': '{invalid'}}});
  assert.equal((await request('/works/' + invalid.id + '/playtest/recording', {...body, base_rev: invalid.rev, save: true})).status, 400);
  assert.equal(platform.work('dev-user', invalid.id).rev, invalid.rev);
  assert.throws(() => mergeRecordedPlaytest(undefined, []));
  assert.throws(() => mergeRecordedPlaytest(source, Array(33).fill(body.steps[0])));
  for (let i = 0; i < 40; i++) browser.recordPreviewInput({type: 'key', key: 'up'}, run);
  assert.equal(record.steps.length, 32);
  console.log('ok recorder: key/tap/drag, idle expectation, validated append and replay, stale/malformed draft protection, bounded capture');
  record.steps = [];
  presented = false;
  browser.recordPreviewInput({type: 'key', key: 'up'}, run);
  presented = true;
  browser.recordPreviewInput({type: 'key', key: 'ok'}, () => 0);
  browser.recordPreviewInput({type: 'key', key: 'ok'}, () => 0);
  assert.deepEqual(Array.from(record.steps, step => step.expect.changed), [false, true, false]);
  const deferred = await runPlaytest({js: {source: [
    'function on_start(){ui.rect(10,10,10,10,0);ui.present();}',
    'function on_key(k){if(k==="up")ui.rect(30,30,10,10,0);else ui.present();}',
  ].join('\n')}}, record.steps);
  assert.equal(deferred.ok, true, deferred.error);
  console.log('ok review: deferred draws compare to the last submitted frame and replay on WASM');
  browser.S.store = {official: 'unchanged'};
  const transitions = [];
  browser.stubPreview(async keepStore => {
    assert.equal(keepStore, true);
    assert.equal(record.active, false);
    assert.deepEqual(browser.S.store, {official: 'unchanged'});
    transitions.push('live preview');
  }, async (url, method, payload) => {
    if (method === 'PATCH') {
      assert.equal(browser.S.recording, null);
      assert.equal(payload.spec.title, '新标题');
      transitions.push('rename');
      return {...work, rev: work.rev + 1, spec: payload.spec};
    }
    return url.endsWith('/revisions') ? {revisions: []} : {tasks: []};
  });
  await browser.save(spec => { spec.title = '新标题'; });
  assert.deepEqual(transitions, ['live preview', 'rename']);
  assert.deepEqual(browser.S.store, {official: 'unchanged'});
  console.log('ok review: renaming restores the normal preview before advancing the revision');
  browser.stubAfterRun((result, label) => assert.deepEqual([result, label], [0, '触摸']));
  const pointer = {target: canvas, pointerId: 1, button: 0, isPrimary: true, preventDefault() {}, clientX: 35, clientY: 45};
  listeners.get('pointerdown')(pointer);
  listeners.get('pointerup')(pointer);
  assert.deepEqual(touches, [['tap', 50, 50, 50, 50]]);
  browser.S.recording = {...record, revision: browser.S.work.rev, active: true, stopping: false, ready: true, steps: []};
  listeners.get('pointerdown')(pointer);
  listeners.get('pointerup')({...pointer, clientX: 65});
  assert.deepEqual(touches.at(-1), ['drag', 50, 50, 110, 50]);
  assert.equal(browser.S.recording.steps.length, 1);
  assert.equal(browser.S.recording.steps[0].gesture, 'drag');
  console.log('ok review: live canvas dispatches taps; recording additionally captures drag steps');
  browser.S.work.spec.js.voice = {mode: 'both'};
  const submitVoice = () => listeners.get('submit')({target: {id: 'voiceSimForm', dataset: {}}, preventDefault() {}});
  browser.syncRecorderVoice();
  assert.ok([voiceInput, voiceSubmit, voiceToggle].every(control => control.disabled));
  assert.equal(hardwareContext().voiceMode, 'off');
  submitVoice();
  assert.deepEqual(utterances, []);
  assert.equal(voiceInput.value, '模拟语音');
  browser.S.recording.active = false;
  browser.syncRecorderVoice();
  assert.ok([voiceInput, voiceSubmit, voiceToggle].every(control => !control.disabled));
  assert.equal(hardwareContext().voiceMode, 'both');
  submitVoice();
  assert.deepEqual(utterances, ['模拟语音']);
  console.log('ok review: voice controls and dispatch are blocked while recording and restored afterward');
  presented = false;
  browser.animateLoop();
  nextTick();
  assert.deepEqual(browser.S.store, {focusRounds: '1'});
  browser.S.recording.active = true;
  nextTick();
  assert.equal(focusRounds, 1);
  assert.deepEqual(browser.S.store, {focusRounds: '1'});
  console.log('ok review: an idle live tick syncs saved rounds and recording leaves the snapshot intact');
  browser.S.heroStore = {home: 'preserved'};
  browser.S.tplCache.set(browser.S.heroId, {source: 'home-template'});
  browser.stubRender(load => { heroLoad = load; });
  browser.stubPreview(null, async () => ({templates: [], works: []}));
  const leaving = browser.ACTS.home();
  assert.equal(browser.S.recording, null);
  browser.press('up');
  assert.deepEqual(keys, []);
  await leaving;
  await heroLoad;
  browser.press('down');
  assert.deepEqual(keys, ['down']);
  assert.deepEqual(browser.S.heroStore, {home: 'preserved', key: 'down'});
  console.log('ok review: leaving a recording clears its VM guard and home keys target the restored hero');
  console.log('V2.4 PASS: contrast linter, benchmark loader, and interactive Playtest recorder.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
