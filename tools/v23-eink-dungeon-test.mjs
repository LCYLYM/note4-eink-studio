import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {bundleProject} from '../shared/unified-app/virtual-project.mjs';
import {Note4Vm} from '../web/vm.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note-v23-'));
const storage = createStorage(':memory:');
try {
  const options = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  const outfile = join(temp, 'core.mjs');
  await Promise.all([
    build({...options, outfile, stdin: {resolveDir: root, contents: [
      "export {Platform} from './server/src/index.ts';",
      "export {runAgent} from './server/src/agent.ts';",
      "export {toolReceipt} from './server/src/context.ts';",
      "export * from './server/src/playtest-eink.ts';",
    ].join('\n')}}),
    build({...options, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform, runAgent, toolReceipt, measureEinkFrame, summarizeEink, deriveSmartSuggestions} = await import(pathToFileURL(outfile));
  const empty = new Uint8Array(120000), drawn = empty.slice();
  const idle = measureEinkFrame(empty, empty, true);
  drawn[403] = drawn[805] = 15;
  const partial = measureEinkFrame(empty, drawn, true);
  assert.deepEqual(partial.dirtyRect, {x: 3, y: 1, w: 3, h: 2, areaRatio: 6 / 120000});
  assert.equal(partial.changedPixelRatio, 2 / 120000);
  const sparse = empty.slice(); sparse[0] = sparse[sparse.length - 1] = 1;
  const full = measureEinkFrame(empty, sparse, true);
  assert.deepEqual([idle.refreshClass, partial.refreshClass, full.refreshClass], ['idle', 'partial', 'full']);
  const eight = Array(8).fill(partial);
  assert.equal(summarizeEink(eight).ghostingRisk, false);
  const risk = summarizeEink([...eight, idle, partial, full, partial]);
  assert.equal(risk.maxPartialStreak, 9);
  assert.deepEqual([risk.idleCount, risk.partialCount, risk.fullCount, risk.ghostingRisk], [1, 10, 1, true]);
  assert.equal(risk.coachingHints.length, 3);
  assert.equal(summarizeEink([...eight, full, ...eight]).maxPartialStreak, 8);
  assert.equal(summarizeEink([]).einkScore, 100);
  assert.deepEqual(deriveSmartSuggestions(risk, true), ['缩小重绘区域', '调整清屏节奏', '新增一关']);
  assert.deepEqual(deriveSmartSuggestions(undefined, true), ['新增一关', '增加存档位']);
  assert.deepEqual(toolReceipt({ok: true, einkSummary: risk}).einkSummary, risk);
  console.log('ok eink: idle, partial, sparse full, streak threshold, coaching and deterministic suggestions');

  const paths = ['project.md', 'manifest.json', 'levels.json', 'state.js', 'logic.js', 'ui.js', 'tests/playtest.json'];
  const files = Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(join(root, 'examples/dungeon-v22', path), 'utf8')])));
  const bundle = bundleProject({files});
  const {cases} = JSON.parse(files['tests/playtest.json']);
  const {runtime, ...manifest} = JSON.parse(files['manifest.json']);
  assert.equal(runtime, 'game@1');
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const auth = {id: 'dev-user', works: null};
  const work = platform.save(auth.id, {...manifest, js: {...manifest.js, files}});
  const url = 'http://localhost/api/works/' + work.id + '/playtest';
  const request = async (case_id, base_rev = work.rev) => platform.fetch(new Request(url, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({case_id, base_rev}),
  }));
  assert.equal((await request('unknown')).status, 404);
  assert.equal((await request(cases[0].id, work.rev - 1)).status, 409);
  for (const invalidSuite of ['{broken', JSON.stringify({cases: [{...cases[0], id: 'with spaces'}]})]) {
    const draft = platform.save(auth.id, {...manifest, js: {...manifest.js, files: {...files, 'tests/playtest.json': invalidSuite}}});
    const invalid = await platform.fetch(new Request('http://localhost/api/works/' + draft.id + '/playtest', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({case_id: cases[0].id, base_rev: draft.rev}),
    }));
    assert.equal(invalid.status, 400, await invalid.clone().text());
    assert.match((await invalid.json()).error, /^Invalid tests\/playtest\.json: .+/);
  }
  console.log('ok replay route: malformed JSON and invalid suite fields return the validation error with HTTP 400');
  const gate = await platform.checkWork(auth.id, work.id, work.rev);
  assert.ok(gate.ok, gate.js.layout_errors?.join('\n'));
  assert.deepEqual(gate.js.regression_cases, cases.map(test => test.id));
  let mixed;
  for (const test of cases) {
    assert.equal(test.regression, true);
    const response = await request(test.id);
    assert.equal(response.status, 200, await response.clone().text());
    const replay = await response.json();
    assert.equal(replay.ok, true, test.id + ' step ' + replay.failed_step + ': ' + replay.error);
    assert.equal(replay.revision, work.rev);
    assert.equal(replay.initial.state.scene, 'title');
    const victory = replay.steps.find(step => step.state.scene === 'victory');
    assert.equal(victory.state.bestScore, 85);
    assert.ok(victory.memory.store_bytes > 0);
    const ink = replay.einkSummary;
    assert.equal(ink.partialCount + ink.fullCount + ink.idleCount, test.steps.length);
    assert.deepEqual([ink.partialCount, ink.fullCount, ink.idleCount, ink.ghostingRisk, ink.einkScore], [25, 3, 0, true, 70]);
    mixed ??= replay;
    console.log(`ok dungeon: ${test.id}, ${test.steps.length} steps; ${ink.partialCount} partial / ${ink.fullCount} full candidates; score ${ink.einkScore}`);
  }
  assert.equal(platform.work(auth.id, work.id).rev, work.rev);
  const realVm = await Note4Vm.create(await readFile(join(root, 'wasm/note4_vm.wasm')),
    await readFile(join(root, 'firmware/main/js_font16.bin')), 300);
  assert.equal(realVm.start(bundle.source, {}, 'fast'), 0, realVm.log());
  for (const step of cases[1].steps) assert.equal(realVm.key(step.key), 0, realVm.log());
  const save = realVm.store();
  assert.deepEqual(JSON.parse(save.dungeon), {floor: 3, score: 85});
  assert.equal(realVm.start(bundle.source, save, 'fast'), 0, realVm.log());
  assert.equal(realVm.playtestState(), 0);
  assert.equal(JSON.parse(realVm.playtestStateJson()).bestScore, 85);
  console.log('ok dungeon save: true WASM reload retains best floor and high score');
  const failureSteps = [{type: 'key', key: 'ok'}, {type: 'key', key: 'ok'}];
  for (const [expect, error] of [[{state: {keys: 99}}, 'Playtest state mismatch: keys'], [{changed: false}, 'Unexpected Playtest screen change']]) {
    const failed = await platform.callTool('run_playtest', {work_id: work.id, base_rev: work.rev,
      steps: [failureSteps[0], {...failureSteps[1], expect}, failureSteps[1]]}, auth);
    assert.equal(failed.ok, false);
    assert.equal(failed.failed_step, 2);
    assert.equal(failed.error, error);
    assert.equal(failed.steps.length, 2);
    assert.equal(failed.steps[1].state.keys, 1);
    assert.ok(failed.steps[1].eink.dirtyRect && failed.steps[1].eink.changedPixelRatio > 0);
    assert.equal(failed.steps[1].eink.refreshClass, 'partial');
    assert.equal(failed.einkSummary.partialCount, 1);
  }
  console.log('ok failed replay: state and screen assertions retain the failing frame and count its refresh');

  platform.router.backends = () => [{context_tokens: 32768, max_output_tokens: 4096}];
  const turns = [
    {name: 'edit_file', args: {work_id: work.id, base_rev: work.rev, path: 'project.md', old: '三层回合地牢', new: '三层回合地牢基准'}},
    {name: 'run_playtest', args: {work_id: work.id, base_rev: work.rev + 1, steps: cases[0].steps.slice(0, 3)}},
    '已完成。',
  ];
  platform.router.complete = async () => {
    assert.ok(turns.length, 'Unexpected model call');
    const turn = turns.shift();
    const message = typeof turn === 'string' ? {role: 'assistant', content: turn} : {role: 'assistant', content: '',
      tool_calls: [{id: 'tool-' + turns.length, type: 'function', function: {name: turn.name, arguments: JSON.stringify(turn.args)}}]};
    return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  const task = {id: 'eink-agent', owner: auth.id, work_id: work.id, base_rev: work.rev, state: 'queued', message: '更新说明', steps: []};
  platform.put('task', task);
  await runAgent(platform, task, auth);
  const completed = platform.get('task', task.id);
  assert.equal(completed.state, 'completed', completed.error);
  const receipt = completed.steps.find(step => step.tool === 'run_playtest').result;
  assert.equal(receipt.einkSummary.partialCount + receipt.einkSummary.fullCount + receipt.einkSummary.idleCount, 3);
  assert.deepEqual(platform.get('revision_gate', work.id + ':' + (work.rev + 1) + ':green').next_suggestions,
    deriveSmartSuggestions(gate.js.einkSummary, true));
  console.log('ok Agent: Playtest receipt exposes budget and omitted suggestions have a revision-bound fallback');

  const planFiles = {...files, 'tests/playtest.json': JSON.stringify({cases: [
    {...cases[0], id: 'budget-stress', regression: false},
  ]})};
  const planWork = platform.save(auth.id, {...manifest, js: {...manifest.js, files: planFiles}});
  assert.equal((await platform.checkWork(auth.id, planWork.id, planWork.rev)).js.einkSummary, undefined);
  const stage = action => ({name: 'plan_step', args: {id: 'budget', action, base_rev: planWork.rev}});
  turns.push({name: 'plan', args: {steps: [{id: 'budget', title: '检查墨水屏', verify_case: 'budget-stress'}]}},
    stage('start'), stage('verify'), '已验证。');
  const planTask = {...task, id: 'eink-plan', work_id: planWork.id, base_rev: planWork.rev, state: 'queued', steps: []};
  platform.put('task', planTask);
  await runAgent(platform, planTask, auth);
  assert.equal(planTask.state, 'completed', planTask.error);
  assert.deepEqual(platform.get('revision_gate', planWork.id + ':' + planWork.rev + ':green').next_suggestions,
    ['缩小重绘区域', '调整清屏节奏', '新增一关']);
  console.log('ok Agent plan: a named non-regression case contributes refresh warnings without a separate tool call');

  const studio = await readFile(join(root, 'web/studio.js'), 'utf8');
  const document = {body: {insertAdjacentHTML() {}}, querySelector: () => null, addEventListener() {}};
  const ui = runInNewContext(studio.slice(0, studio.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') +
    '\n({S, playtestDirtyStyle, playtestResultsHtml, playtestCaseIds, currentPlaytest});',
  {document, window: {addEventListener() {}}, Note4USB: EventTarget, createSimHardwareVoice: () => ({})});
  assert.equal(ui.playtestDirtyStyle({x: 40, y: 30, w: 120, h: 60}), 'left:10%;top:10%;width:30%;height:20%');
  assert.equal(ui.playtestDirtyStyle({x: 399, y: 0, w: 2, h: 1}), '');
  assert.equal(ui.playtestDirtyStyle(null), '');
  assert.deepEqual(Array.from(ui.playtestCaseIds(work)), cases.map(test => test.id));
  assert.equal(ui.playtestResultsHtml(null), '');
  assert.match(ui.playtestResultsHtml({result: mixed, selected: 0}), /墨水屏评分/);
  assert.match(ui.playtestResultsHtml({result: mixed, selected: 0}), /aria-pressed="true"/);
  const withState = state => ui.playtestResultsHtml({result: {...mixed, steps: [mixed.steps[0], {...mixed.steps[1], state}]}, selected: 1});
  assert.match(withState({hp: 8, keys: 0, '<name>': '<img>', alive: false}), /第 2 步状态：hp=8 · keys=0 · &lt;name&gt;=&lt;img&gt; · alive=false/);
  assert.match(withState('血量 < 3'), /血量 &lt; 3/);
  assert.doesNotMatch(withState({}), /步状态/);
  assert.doesNotMatch(withState(undefined), /步状态/);
  assert.match(ui.playtestResultsHtml({error: '<invalid>'}), /&lt;invalid&gt;/);
  ui.S.work = work;
  ui.S.playtest = {workId: work.id, revision: work.rev - 1, result: mixed};
  assert.equal(ui.currentPlaytest(), null);
  console.log('ok Studio: budget and step status, empty and escaped error states, bounded overlay and stale revision guard');
  console.log('V2.3 PASS: framebuffer refresh budget, three-floor dungeon and Studio Playtest inspector.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
