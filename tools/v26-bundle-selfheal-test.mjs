import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {exportVirtualProjectBundle, importVirtualProjectBundle} from '../shared/unified-app/virtual-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(await readFile(join(root, 'examples/benchmarks.generated.json'), 'utf8'));
assert.deepEqual(catalog.map(item => item.id), ['sokoban-v22', 'dungeon-v22', 'pomodoro-v22']);
const packages = catalog.map(({id, files, title}) => {
  const meta = {title, exported_at: '2026-01-01T00:00:00.000Z'};
  const raw = exportVirtualProjectBundle(files, meta);
  assert.equal(raw, exportVirtualProjectBundle(Object.fromEntries(Object.entries(files).reverse()), meta));
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed.files), Object.keys(files).sort());
  assert.deepEqual(importVirtualProjectBundle(raw), {ok: true, title, files});
  assert.deepEqual(importVirtualProjectBundle(parsed), {ok: true, title, files});
  return {id, files, title, raw};
});
const pack = files => ({format: 'note4-virtual-project/v1', files});
for (const invalid of [
  '{', {}, {...pack({'ui.js': ''}), format: 'wrong'}, {...pack({'ui.js': ''}), title: 123}, pack({}),
  pack({'../x.js': ''}), pack({'/x.js': ''}), pack({'folder/../x.js': ''}), pack({'x.js': {}}),
  pack(Object.fromEntries(Array.from({length: 13}, (_, i) => ['x' + i + '.js', '']))),
  pack({'x.js': '字'.repeat(44000)}), pack({'project.md': '字'.repeat(1366)}),
]) {
  const result = importVirtualProjectBundle(invalid);
  assert.equal(result.ok, false);
  assert.match(result.error, /工程/);
}
assert.throws(() => exportVirtualProjectBundle({'../x.js': ''}), /工程文件无效/);
assert.deepEqual(importVirtualProjectBundle(exportVirtualProjectBundle({'ui.js': ''})), {ok: true, title: undefined, files: {'ui.js': ''}});
assert.equal(importVirtualProjectBundle(pack({'project.md': 'x'.repeat(4096), 'ui.js': 'x'.repeat(126976)})).ok, true);
console.log('ok bundles: three deterministic benchmark round trips, sorted keys, and malformed, traversal and UTF-8 limits');

const temp = await mkdtemp(join(tmpdir(), 'note-v26-'));
const storage = createStorage(':memory:');
try {
  const opts = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  const outfile = join(temp, 'core.mjs');
  await Promise.all([
    build({...opts, outfile, stdin: {resolveDir: root, contents: [
      "export {Platform} from './server/src/index.ts';",
      "export {runAgent} from './server/src/agent.ts';",
      "export {defaults} from './server/src/compiler.ts';",
    ].join('\n')}}),
    build({...opts, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform, runAgent, defaults} = await import(pathToFileURL(outfile));
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const auth = {id: 'dev-user', works: null};
  async function request(path, method = 'GET', body) {
    const result = await platform.fetch(new Request('http://localhost/api' + path, {method,
      ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})}));
    return {status: result.status, body: await result.json()};
  }
  const imported = [];
  for (const item of packages) {
    const result = await request('/project-bundles', 'POST', {bundle: item.raw});
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const work = result.body;
    assert.equal(work.spec.title, item.title);
    assert.deepEqual(work.spec.js.files, item.files);
    const exported = await request('/works/' + work.id + '/project-bundle');
    assert.equal(exported.status, 200);
    assert.equal(exported.body.revision, work.rev);
    assert.equal(exported.body.bundle, exportVirtualProjectBundle(item.files, {title: item.title}));
    imported.push(work);
  }
  const bad = await request('/project-bundles', 'POST', {bundle: '{"broken":true}'});
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /工程文件格式/);
  assert.equal(platform.owned('work', auth.id).length, 3);
  console.log('ok API: imports are independent new works, exports match owner snapshots, invalid bundles create nothing');

  const browserCode = await readFile(join(root, 'web/studio.js'), 'utf8');
  const downloads = [], toasts = [], opened = [], confirmations = [];
  let downloadedBlob, revoked, editor, confirmSwitch = false;
  const browser = runInNewContext(browserCode.slice(0, browserCode.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
    ({S, exportProjectBundle, importProjectBundle, ACTS,
      wire(request, open, notify) { api = request; openWork = open; tell = notify; }});
  `, {
    document: {body: {insertAdjacentHTML() {}}, querySelector: selector => selector === '#source' ? editor : null, addEventListener() {},
      createElement: () => ({click() { downloads.push({href: this.href, filename: this.download}); }})},
    window: {addEventListener() {}, confirm(message) { confirmations.push(message); return confirmSwitch; }},
    Note4USB: EventTarget, createSimHardwareVoice: () => ({}), Blob,
    setTimeout: callback => callback(),
    URL: {createObjectURL(blob) { downloadedBlob = blob; return 'blob:project'; }, revokeObjectURL(url) { revoked = url; }},
  });
  browser.S.view = 'app';
  browser.S.work = imported[2];
  const recording = browser.S.recording = {active: true, steps: [{type: 'key', key: 'ok'}]};
  let calls = 0;
  browser.wire(async (...args) => {
    calls++;
    const response = await request(...args);
    if (response.status >= 400) throw Error(response.body.error);
    return response.body;
  }, (id, work) => opened.push({id, work}), text => toasts.push(text));
  await browser.ACTS.exportProjectBundle();
  assert.deepEqual(downloads, [{href: 'blob:project', filename: imported[2].id + '.note4proj.json'}]);
  assert.equal(revoked, 'blob:project');
  assert.deepEqual(importVirtualProjectBundle(await downloadedBlob.text()).files, packages[2].files);
  await browser.importProjectBundle();
  await assert.rejects(browser.importProjectBundle({size: 1024 * 1024 + 1, text: () => assert.fail('oversized file read')}), /过大/);
  assert.equal(calls, 1);
  await assert.rejects(browser.importProjectBundle({size: 1, text: async () => '{'}), /不是有效的 JSON/);
  assert.equal(calls, 1);
  await assert.rejects(browser.importProjectBundle({size: 2, text: async () => '{}'}), /不支持的工程文件格式/);
  await assert.rejects(browser.importProjectBundle({size: 1, text: async () => { throw Error('read failed'); }}), /无法读取工程文件/);
  assert.equal(browser.S.work, imported[2]);
  assert.equal(browser.S.recording, recording);
  assert.equal(opened.length, 0);
  await browser.importProjectBundle({size: packages[0].raw.length, text: async () => packages[0].raw});
  assert.deepEqual(opened[0].work.spec.js.files, packages[0].files);
  assert.notEqual(opened[0].id, imported[2].id);
  assert.deepEqual(toasts, ['已导入为新作品']);
  assert.equal(confirmations.length, 0);
  console.log('ok Studio: download, canceled and oversized picks, invalid import preserves recording, valid import opens new work');

  const initial = platform.save(auth.id, defaults('js'));
  browser.S.work = initial;
  browser.S.recording = null;
  editor = {readOnly: false, value: initial.spec.js.source};
  const file = {size: packages[0].raw.length, text: async () => packages[0].raw};
  const draft = editor.value + '\n// unsaved draft';
  const importing = browser.importProjectBundle(file);
  editor.value = draft;
  await importing;
  assert.deepEqual(confirmations, ['源码框中有未保存的修改，确定放弃修改切换作品吗？']);
  assert.equal(opened.length, 1);
  assert.equal(browser.S.work, initial);
  assert.equal(editor.value, draft);
  confirmSwitch = true;
  await browser.importProjectBundle(file);
  assert.equal(confirmations.length, 2);
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[1].work.spec.js.files, packages[0].files);
  console.log('ok review: import prompts for unsaved source before switching, preserves the draft on cancel, and switches on confirmation');

  const clean = 'score = 2; ui.clear(15); ui.rect(80,10,20,20,0);';
  const broken = 'score = 1; ui.clear(0); ui.rect(80,10,20,20,15);';
  const steps = [{type: 'key', key: 'ok', expect: {state: {score: 2}}}];
  const files = {
    'project.md': '# 专注回执\n确认键后必须保存分数 2。',
    'ui.js': [
      'var score = 0;',
      'function on_start(){ui.clear(15);ui.rect(10,10,20,20,0);ui.present();}',
      'function on_key(k){if(k==="ok"){' + clean + ' store.set("score",String(score)); ui.present();}}',
      'function on_playtest_state(){return JSON.stringify({score:score,screen:"score"});}',
    ].join('\n'),
    'tests/playtest.json': JSON.stringify({cases: [{id: 'score', regression: true, steps}]}),
  };
  const ref = base_rev => ({work_id: initial.id, base_rev});
  platform.router.backends = () => [{context_tokens: 32768, max_output_tokens: 4096}];
  async function round(id, message, turns) {
    let calls = 0;
    platform.router.complete = async (_key, payload) => {
      const item = turns[calls++];
      if (typeof item === 'function') item(payload.messages);
      const response = typeof item === 'function' ? '已完成。' : item;
      assert.ok(response, 'unexpected model call');
      return {data: {choices: [{message: typeof response === 'string' ? {role: 'assistant', content: response} :
        {role: 'assistant', content: '', tool_calls: [{id: id + '-' + calls, type: 'function',
          function: {name: response.name, arguments: JSON.stringify(response.args)}}]}}]},
        route: {known_tokens: 0, request_attempts: 1}};
    };
    const task = {id, owner: auth.id, ...ref(platform.work(auth.id, initial.id).rev), message, state: 'queued', steps: []};
    platform.put('task', task);
    await runAgent(platform, task, auth);
    assert.equal(calls, turns.length, task.error);
    return platform.get('task', id);
  }
  const firstRev = initial.rev + 1;
  const replay = revision => ({name: 'run_playtest', args: {...ref(revision), steps}});
  const edit = (revision, old, replacement) => ({name: 'edit_file', args: {...ref(revision), path: 'ui.js', old, new: replacement}});
  const first = await round('v26-create', '把这个作品做成有回归剧本的虚拟工程', [
    {name: 'layout_spec', args: {screens: [{id: 'score', actions: [{input: 'ok', target: 'score', primary: true}], components: [
      {region: 'main', kind: 'board', x: 16, y: 48, w: 368, h: 204, purpose: '显示分数状态'},
    ]}]}},
    {name: 'patch_work', args: {...ref(initial.rev), spec: {...initial.spec, js: {...initial.spec.js, refresh: 'clear', files}}}},
    replay(firstRev), '已验证。']);
  assert.equal(first.state, 'completed', first.error);
  assert.equal(first.steps.find(step => step.tool === 'run_playtest').result.ok, true);
  assert.equal(platform.work(auth.id, initial.id).last_green_rev, firstRev);
  const verified = platform.get('revision_gate', initial.id + ':' + firstRev + ':green');
  assert.match(verified.playtest_summary, /Playtest regressions passed: score/);

  const brokenRev = firstRev + 1;
  let modelSawFailure = false;
  const second = await round('v26-break', '修改确认键画面，但保留原有行为', [
    edit(firstRev, clean, broken), replay(brokenRev),
    messages => {
      const failure = messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content))
        .find(receipt => receipt.einkSummary?.heavyBlackRisk);
      assert.match(failure?.error, /state mismatch: score/);
      assert.match(failure.einkSummary.coachingHints.join(' '), /深色覆盖/);
      modelSawFailure = true;
    }, '已完成。', '已完成。']);
  assert.ok(modelSawFailure);
  assert.equal(second.state, 'paused', second.error);
  assert.match(second.error, /Playtest regression score failed/);
  assert.equal(platform.work(auth.id, initial.id).last_green_rev, firstRev);
  assert.equal(platform.get('revision_gate', initial.id + ':' + brokenRev + ':green'), undefined);
  assert.deepEqual(platform.get('revision_gate', verified.id), verified);

  const third = await round('v26-repair', '按上轮回执修复确认键分数和深色覆盖', [
    {name: 'read_file', args: {...ref(brokenRev), path: 'ui.js'}},
    edit(brokenRev, broken, clean), replay(brokenRev + 1), '已修复并验证。']);
  assert.equal(third.state, 'completed', third.error);
  assert.equal(third.steps.find(step => step.tool === 'run_playtest').result.ok, true);
  assert.equal(platform.work(auth.id, initial.id).last_green_rev, brokenRev + 1);
  assert.match(platform.get('revision_gate', initial.id + ':' + (brokenRev + 1) + ':green').playtest_summary, /Playtest regressions passed: score/);
  console.log('ok Agent: three offline model turns with real NOTE4 WASM create green, reject broken draft with coaching, and verify targeted repair');
  console.log('V2.6 PASS: virtual project bundles, Studio import/export and Agent self-healing.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
