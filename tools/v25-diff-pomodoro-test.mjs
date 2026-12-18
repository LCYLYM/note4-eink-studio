import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {diffVirtualProject} from '../shared/unified-app/virtual-project.mjs';
import {Note4Vm} from '../web/vm.js';

const base = {'same.js': 'same', 'edit.md': 'start\nold\nkeep\nend\n', 'lost.js': 'x\n'};
const next = {'same.js': 'same', 'edit.md': 'start\n新\nkeep\n<a>\nend\n', 'added.js': ''};
const delta = diffVirtualProject(base, next);
assert.deepEqual(delta.summary, {added: 1, removed: 1, modified: 1, linesAdded: 2, linesRemoved: 2});
assert.deepEqual(delta.files, [
  {path: 'added.js', status: 'added', bytesDelta: 0, linesAdded: 0, linesRemoved: 0, previewLines: []},
  {path: 'edit.md', status: 'modified', bytesDelta: 4, linesAdded: 2, linesRemoved: 1, previewLines: ['- old', '+ 新', '+ <a>']},
  {path: 'lost.js', status: 'removed', bytesDelta: -2, linesAdded: 0, linesRemoved: 1, previewLines: ['- x']},
  {path: 'same.js', status: 'unchanged', bytesDelta: 0, linesAdded: 0, linesRemoved: 0, previewLines: []},
]);
assert.equal(diffVirtualProject({}, {}).changed, false);
assert.equal(diffVirtualProject({'x.js': 'x\r\n'}, {'x.js': 'x\n'}).files[0].bytesDelta, -1);
assert.equal(diffVirtualProject({}, {'x.js': 'long\n'.repeat(20)}).files[0].previewLines.length, 12);
console.log('ok diff: stable paths, four statuses, UTF-8 deltas, unchanged and bounded preview');

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note-v25-'));
const storage = createStorage(':memory:');
try {
  const options = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  const outfile = join(temp, 'core.mjs');
  await Promise.all([
    build({...options, outfile, entryPoints: [join(root, 'server/src/index.ts')]}),
    build({...options, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform} = await import(pathToFileURL(outfile));
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const request = (path, body) => platform.fetch(new Request('http://localhost/api' + path, body === undefined ? {} :
    {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}));
  const listing = await (await request('/benchmarks')).json();
  assert.deepEqual(listing.benchmarks.map(item => item.id), ['sokoban-v22', 'dungeon-v22', 'pomodoro-v22']);
  const response = await request('/benchmarks/pomodoro-v22');
  assert.equal(response.status, 200);
  const {files, title} = await response.json();
  assert.equal(title, '番茄专注');
  for (const [path, source] of Object.entries(files)) {
    assert.equal(source, await readFile(join(root, 'examples/pomodoro-v22', path), 'utf8'));
  }
  const manifest = JSON.parse(files['manifest.json']);
  const work = platform.save('dev-user', {...manifest, js: {...manifest.js, files}});
  const endpoint = '/works/' + work.id;
  const [test, threeKeys] = JSON.parse(files['tests/playtest.json']).cases;
  const replay = await (await request(endpoint + '/playtest', {base_rev: work.rev, case_id: test.id})).json();
  assert.equal(replay.ok, true, JSON.stringify({step: replay.failed_step, error: replay.error}));
  assert.equal(replay.steps[2].eink.refreshClass, 'partial');
  assert.equal(replay.steps[4].eink.refreshClass, 'idle');
  const budget = replay.einkSummary;
  assert.equal(budget.partialCount + budget.fullCount + budget.idleCount, test.steps.length);
  const gate = await platform.checkWork('dev-user', work.id, work.rev);
  assert.equal(gate.ok, true, JSON.stringify(gate.js?.layout_errors ?? gate.js));
  assert.deepEqual(gate.js.regression_cases, [test.id, threeKeys.id]);
  console.log(`ok pomodoro: ${test.steps.length} locked steps pass Finish Gate; ${budget.partialCount} partial / ${budget.fullCount} full / ${budget.idleCount} idle, score ${budget.einkScore}`);
  assert.ok(threeKeys.steps.every(step => step.type === 'key' && ['up', 'down', 'ok'].includes(step.key)));
  const legacy = await (await request(endpoint + '/playtest', {base_rev: work.rev, case_id: threeKeys.id})).json();
  assert.equal(legacy.ok, true, legacy.error);
  assert.deepEqual(legacy.steps.map(step => step.state.scene), [0, 0, 1, 1, 1, 2, 0]);
  console.log('ok review: real WASM reaches Timer, Checklist and Daily Stats using only firmware up/down/ok');
  const touch = (x, y, changed, state) => ({type: 'touch', gesture: 'tap', x, y, expect: {changed, state}});
  const hint = await platform.callTool('run_playtest', {work_id: work.id, base_rev: work.rev, steps: [
    touch(222, 260, false, {scene: 0, seconds: 1500, running: false}),
    {type: 'key', key: 'up'},
    touch(60, 260, true, {running: true}),
    {type: 'tick', ms: 1000, expect: {state: {seconds: 299}}},
    touch(222, 260, true, {scene: 1, seconds: 299, running: true}),
    {type: 'tick', ms: 1000, expect: {changed: false, state: {scene: 1, seconds: 298, running: true}}},
    touch(60, 24, true, {scene: 0, seconds: 298}),
    touch(60, 260, true, {seconds: 298, running: false}),
    touch(300, 260, true, {scene: 0, seconds: 300, running: false}),
  ]}, {id: 'dev-user', works: null});
  assert.equal(hint.ok, true, JSON.stringify({step: hint.failed_step, error: hint.error}));
  console.log('ok review: tapping the right side of the checklist hint preserves the running countdown; pause and reset stay separate');

  const realVm = await Note4Vm.create(await readFile(join(root, 'wasm/note4_vm.wasm')),
    await readFile(join(root, 'firmware/main/js_font16.bin')), 300);
  let clock = Date.UTC(2026, 0, 1, 12);
  realVm.setClock(clock);
  assert.equal(realVm.start(work.spec.js.source, {}, 'clear'), 0, realVm.log());
  for (const step of test.steps) {
    let result;
    if (step.type === 'key') result = realVm.key(step.key);
    if (step.type === 'touch') result = realVm.playtestTouch('tap', step.x, step.y, step.x, step.y);
    if (step.type === 'tick') { clock += step.ms; realVm.setClock(clock); result = realVm.tick(); }
    assert.equal(result, 0, realVm.log());
  }
  const saved = realVm.store();
  assert.equal(realVm.start(work.spec.js.source, saved, 'clear'), 0, realVm.log());
  assert.equal(realVm.playtestState(), 0);
  const state = () => JSON.parse(realVm.playtestStateJson());
  assert.deepEqual(state(), {scene: 0, minutes: 25, seconds: 1500, running: false, tasks: 1, done: 1, rounds: 1, focus: 5});
  realVm.setClock(clock + 86400000);
  assert.equal(realVm.tick(), 0);
  assert.equal(realVm.playtestState(), 0);
  assert.deepEqual([state().tasks, state().done, state().rounds, state().focus], [1, 1, 0, 0]);
  console.log('ok persistence: checked task and focus minutes survive a WASM reload; day rollover resets stats only');

  assert.equal((await request(endpoint + '/green-diff')).status, 404);
  await platform.recordProjectGate('dev-user', work.id, work.rev, null, 'green', 'passed', test.id);
  const clean = await (await request(endpoint + '/green-diff')).json();
  assert.equal(clean.changed, false);
  const draft = platform.save('dev-user', {...work.spec, js: {...work.spec.js, files: {...files, 'project.md': '<s>新草稿</s>\n'}}},
    work.id, work.rev);
  const diff = await (await request(endpoint + '/green-diff')).json();
  assert.deepEqual([diff.revision, diff.green_revision, diff.summary.modified], [draft.rev, work.rev, 1]);
  const code = await readFile(join(root, 'web/studio.js'), 'utf8');
  const browser = runInNewContext(code.slice(0, code.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
    ({S, greenDiffButtonHtml, greenDiffHtml});
  `, {document: {body: {insertAdjacentHTML() {}}, querySelector: () => null, addEventListener() {}},
    window: {addEventListener() {}}, Note4USB: EventTarget, createSimHardwareVoice: () => ({})});
  assert.equal(browser.greenDiffButtonHtml(), '');
  browser.S.work = draft;
  assert.match(browser.greenDiffButtonHtml(), /对比绿灯/);
  assert.match(browser.greenDiffHtml(clean), /一致/);
  assert.match(browser.greenDiffHtml(diff), /&lt;s&gt;新草稿&lt;\/s&gt;/);
  assert.doesNotMatch(browser.greenDiffHtml(diff), /<s>|manifest\.json/);
  console.log('ok Studio: missing or identical baseline, current snapshot deltas and escaped preview');
  console.log('V2.5 PASS: virtual project diff, three benchmark entries, and Pomodoro on NOTE4 WASM.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
