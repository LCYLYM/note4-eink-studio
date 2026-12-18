import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {GAME_RUNTIME_SOURCE} from '../shared/unified-app/game-runtime.mjs';
import {bundleProject} from '../shared/unified-app/virtual-project.mjs';
import {Note4Vm} from '../web/vm.js';

const create = vm.runInNewContext(GAME_RUNTIME_SOURCE + '\ncreateGameRuntime;');
const submits = [], official = new Map([['slot', 'official']]);
const store = {get: key => official.get(key) ?? null, set: (key, value) => official.set(key, value)};
const ui = {dirty: (...rect) => submits.push(rect), present: () => assert.fail('use dirty region on capable hosts')};
let clock = 1000;
const trial = create({ui, store, now: () => clock, trial: true});
assert.equal(trial.scene.current(), null);
assert.equal(trial.scene.pop(), null);
trial.scene.push('title');
trial.scene.push('level');
trial.scene.replace('summary');
assert.equal(trial.scene.pop(), 'summary');
assert.equal(trial.scene.current(), 'title');
for (let i = 1; i < 8; i++) trial.scene.push(i);
assert.throws(() => trial.scene.push('overflow'), /scene stack is full/);
assert.equal(trial.store.get('missing'), null);
assert.equal(trial.store.get('slot'), 'official');
trial.store.set('slot', 'trial');
assert.equal(trial.store.get('slot'), 'trial');
assert.equal(official.get('slot'), 'official');
assert.throws(() => trial.store.set('unsafe/key', 'bad'), /Invalid save slot/);
assert.throws(() => trial.store.set('slot', 1), /strings/);
create({ui, store}).store.set('slot', 'saved');
assert.equal(official.get('slot'), 'saved');
const updates = [];
assert.equal(trial.advance(60, dt => updates.push(dt)), 0);
clock += 250;
assert.equal(trial.advance(undefined, dt => updates.push(dt)), 3);
assert.deepEqual(updates, [100, 100, 100]);
assert.equal(trial.advance(9000, () => {}), 8);
assert.throws(() => trial.advance(-1, () => {}), /Invalid elapsed/);
assert.throws(() => create({ui, store, step_ms: NaN}), /Invalid game step/);
trial.ui.dirty(12, 16, 20, 8);
trial.ui.dirty(30, 18, 4, 10);
assert.deepEqual(Array.from(trial.ui.flush()), [12, 16, 22, 12]);
assert.deepEqual(submits, [[12, 16, 22, 12]]);
assert.equal(trial.ui.flush(), null);
assert.throws(() => trial.ui.dirty(398, 200, 4, 10), /Invalid dirty rectangle/);
console.log('ok runtime: fixed steps, bounded catch-up, scene stack, native dirty-region union and isolated trial slots');

const root = fileURLToPath(new URL('../', import.meta.url));
const project = join(root, 'examples/sokoban-v22');
const paths = (await readdir(project, {recursive: true, withFileTypes: true}))
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(project.length + 1)).sort();
const files = Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(join(project, path), 'utf8')])));
const bundled = bundleProject({files});
assert.deepEqual(bundled.spans.map(span => span.path), ['levels.json', 'game-runtime.js', 'state.js', 'logic.js', 'ui.js']);
assert.equal(bundled.source, bundleProject({files: Object.fromEntries(Object.entries(files).reverse())}).source);
assert.throws(() => bundleProject({files: {...files, 'game-runtime.js': 'var invalid = 1;'}}), /reserved/);
const {runtime, ...manifest} = JSON.parse(files['manifest.json']);
assert.equal(runtime, 'game@1');
assert.ok(Buffer.byteLength(files['project.md']) <= 4096);

function shortest(rows) {
  const width = rows[0].length, board = rows.join('');
  assert.ok(rows.every(row => row.length === width));
  const goals = [...board].flatMap((ch, i) => ch === '.' ? [i] : []);
  const boxes = [...board].flatMap((ch, i) => ch === '$' ? [i] : []);
  assert.equal(goals.length, boxes.length);
  const queue = [{player: board.indexOf('@'), boxes, moves: 0}], seen = new Set();
  for (let at = 0; at < queue.length; at++) {
    const next = queue[at];
    const key = next.player + ':' + next.boxes.join();
    if (seen.has(key)) continue;
    seen.add(key);
    if (next.boxes.every(box => goals.includes(box))) return next.moves;
    for (const offset of [1, -1, width, -width]) {
      const player = next.player + offset;
      if (!board[player] || board[player] === '#') continue;
      const boxes = next.boxes.slice();
      const box = boxes.indexOf(player);
      if (box !== -1) {
        const target = player + offset;
        if (!board[target] || board[target] === '#' || boxes.includes(target)) continue;
        boxes[box] = target;
        boxes.sort((a, b) => a - b);
      }
      queue.push({player, boxes, moves: next.moves + 1});
    }
  }
  return -1;
}
const levels = JSON.parse(files['levels.json']);
assert.deepEqual(levels.map(shortest), [2, 3, 7]);
console.log('ok bundle: deterministic ES5; three distinct boards solved independently in 2, 3 and 7 moves');

const temp = await mkdtemp(join(tmpdir(), 'note-v22-m6-'));
try {
  const outfile = join(temp, 'benchmark.mjs');
  const options = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  await Promise.all([
    build({...options, outfile, stdin: {resolveDir: root, contents: [
      "export {Spec, compile} from './server/src/compiler.ts';",
      "export {checkJs, runPlaytest} from './server/src/vm-check.ts';",
    ].join('\n')}}),
    build({...options, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Spec, compile, checkJs, runPlaytest} = await import(pathToFileURL(outfile));
  const spec = Spec.parse({...manifest, js: {...manifest.js, files}});
  assert.equal(spec.js.source, bundled.source);
  const artifact = compile(spec, 'sokoban-benchmark');
  assert.ok(artifact.bytes.length > Buffer.byteLength(bundled.source));
  const {cases} = JSON.parse(files['tests/playtest.json']);
  const gate = await checkJs(spec);
  assert.ok(gate.finish_gate_passed, gate.layout_errors?.join('\n'));
  assert.deepEqual(gate.regression_cases, cases.map(test => test.id));
  for (const test of cases) {
    assert.equal(test.regression, true);
    const replay = await runPlaytest(spec, test.steps);
    assert.equal(replay.ok, true, test.id + ' step ' + replay.failed_step + ': ' + replay.error);
    assert.equal(replay.initial.state.scene, 'title');
    assert.equal(replay.initial.memory.store_bytes, 0);
    assert.match(replay.initial.sketch, /[#.]/);
    const victory = replay.steps.find(step => step.state.scene === 'summary');
    assert.deepEqual([victory.state.best1, victory.state.best2, victory.state.best3], [2, 3, 7]);
    assert.ok(victory.memory.store_bytes > 0);
    assert.ok(replay.steps.every(step => step.non_blank && step.estimated_device_ms <= 750));
    console.log('ok Playtest:', test.id + ', ' + replay.steps.length + ' steps; no crash, OOB or timeout');
  }

  const realVm = await Note4Vm.create(
    await readFile(join(root, 'wasm/note4_vm.wasm')),
    await readFile(join(root, 'firmware/main/js_font16.bin')), 300,
  );
  let elapsed = Date.UTC(2026, 0, 1);
  realVm.setClock(elapsed);
  assert.equal(realVm.start(bundled.source, {}, 'fast'), 0, realVm.log());
  assert.equal(realVm.dirty(), true);
  let previous = realVm.pixels(false), partials = 0;
  function snapshot() {
    assert.equal(realVm.playtestState(), 0, realVm.log());
    return JSON.parse(realVm.playtestStateJson());
  }
  for (const step of cases[0].steps) {
    let status;
    if (step.type === 'tick') {
      elapsed += step.ms;
      realVm.setClock(elapsed);
      status = realVm.tick();
    } else if (step.type === 'key') status = realVm.key(step.key);
    else status = realVm.playtestTouch(step.gesture, step.x, step.y, step.end_x ?? step.x, step.end_y ?? step.y);
    assert.equal(status, 0, realVm.log());
    assert.equal(realVm.oob().count, 0);
    const state = snapshot();
    const present = realVm.dirty();
    assert.equal(present, Boolean(state.dirty));
    const pixels = realVm.pixels(false);
    if (state.dirty && state.dirty !== '0,0,400,300') {
      partials++;
      const [x, y, w, h] = state.dirty.split(',').map(Number);
      const outsideChanged = pixels.some((pixel, i) => {
        const col = i % 400, row = Math.floor(i / 400);
        return pixel !== previous[i] && (col < x || col >= x + w || row < y || row >= y + h);
      });
      assert.equal(outsideChanged, false, 'all changed pixels must be covered by the submitted rectangle');
    } else if (!state.dirty) assert.deepEqual(pixels, previous);
    previous = pixels;
  }
  const saved = realVm.store();
  assert.deepEqual(JSON.parse(saved.sokoban_v1), {best: [2, 3, 7]});
  assert.ok(partials > 10);
  assert.equal(realVm.start(bundled.source, saved, 'fast'), 0, realVm.log());
  assert.deepEqual([snapshot().scene, snapshot().selected, snapshot().best3], ['title', 2, 7]);
  assert.equal(realVm.key('ok'), 0);
  assert.deepEqual([snapshot().scene, snapshot().level, snapshot().moves], ['level', 3, 0]);
  assert.equal(realVm.start(bundled.source, {sokoban_v1: '{broken'}, 'fast'), 0, realVm.log());
  assert.deepEqual([snapshot().scene, snapshot().resume, snapshot().best1], ['title', 1, 0]);
  console.log('ok display and persistence:', partials + ' partial redraws contained all changed pixels; restart reloaded saves and recovered corrupt store');
  console.log('V2.2 M6 PASS: 推箱子, 3 levels, 2 locked campaigns on real NOTE4 WASM; new-device touch simulated.');
} finally {
  await rm(temp, {recursive: true, force: true});
}
