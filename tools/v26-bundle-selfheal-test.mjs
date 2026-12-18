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
      "export {buildAgentRound, projectWiki, boundToolResult} from './server/src/agent-round.ts';",
      "export {defaults} from './server/src/compiler.ts';",
    ].join('\n')}}),
    build({...opts, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform, runAgent, defaults, buildAgentRound, projectWiki, boundToolResult} = await import(pathToFileURL(outfile));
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
      'function on_playtest_state(){return JSON.stringify({score:score});}',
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

  const coordinated = platform.save(auth.id, {...initial.spec, js: {...initial.spec.js, refresh: 'clear', files: {
    'logic.js': 'function paint(){ui.rect(1,1,10,10,0);}',
    'ui.js': 'function on_start(){ui.clear(15);paint();ui.present();}\n' +
      'var selected=0;function on_key(){selected=1-selected;ui.clear(15);ui.rect(40+selected*20,10,10,10,0);ui.present();}\n' +
      'function untested(){paint();}',
    'project.md': '# Purpose\nKeep painting the same area.',
  }}});
  const textTurn = text => ({role: 'assistant', content: text});
  const toolTurn = (id, name, args) => ({role: 'assistant', tool_calls: [{id, type: 'function',
    function: {name, arguments: JSON.stringify(args)}}]});
  const wiki = await projectWiki(coordinated);
  const old = Array.from({length: 24}, (_, i) => [
    {role: 'user', content: 'Earlier constraint ' + i},
    toolTurn('old-' + i, 'read_file', {path:'ui.js'}),
    {role: 'tool', tool_call_id: 'old-' + i, content: JSON.stringify({text: 'x'.repeat(4000)})},
  ]).flat();
  const options = {system: 'constant instructions', work: coordinated, wiki, transcript: [...old,
    toolTurn('latest', 'check_work', {})], requirements: [{text: 'Keep input controls'}, {text: 'Current task'}],
    hints: {}, services: [], budget: 4200, tools: [{type: 'function'}]};
  const assembled = buildAgentRound(options);
  assert.deepEqual(buildAgentRound(options), assembled);
  assert.ok(assembled.used <= options.budget && assembled.compacted);
  const anchor = JSON.parse(assembled.messages[1].content);
  assert.match(anchor.project.project_md, /Keep painting/);
  assert.deepEqual(anchor.project.files[0].symbols, ['paint']);
  assert.deepEqual(anchor.pinned_requirements, ['Keep input controls']);
  assert.ok(anchor.earlier_history.length <= 8);
  assert.equal(assembled.messages.at(-1).tool_call_id, 'latest');
  assert.equal(JSON.parse(assembled.messages.at(-1).content).code, 'INTERRUPTED');
  for (let i = 0; i < assembled.messages.length; i++) {
    for (const [index, call] of (assembled.messages[i].tool_calls ?? []).entries()) {
      assert.equal(assembled.messages[i + index + 1].tool_call_id, call.id);
    }
  }
  const largeResult = boundToolResult({ok: true, path: 'ui.js', text: '\\'.repeat(24000)});
  assert.equal(largeResult.path, 'ui.js');
  assert.ok(largeResult.truncated && largeResult.preview.length > 0 && Buffer.byteLength(JSON.stringify(largeResult)) <= 16384);
  console.log('ok Agent round: deterministic budget, pinned wiki and constraints, compacted history and paired tool results');

  const before = coordinated.rev;
  const changeset = (id, base_rev, changes) => toolTurn(id, 'apply_changeset', {work_id: coordinated.id, base_rev, changes});
  const editPaint = {path: 'logic.js', action: 'edit', old: 'function paint()', new: 'function draw()'};
  const editUI = {path: 'ui.js', action: 'edit', old: coordinated.spec.js.files['ui.js'],
    new: coordinated.spec.js.files['ui.js'].replaceAll('paint()', 'draw()')};
  const atomicTurns = [
    {role: 'assistant', tool_calls: [{id: 'duplicate'}, {id: 'duplicate'}]},
    changeset('broken-contract', before, [editPaint]),
    changeset('bad-match', before, [editPaint, {...editUI, old: 'does not exist'}]),
    changeset('bad-gate', before, [{...editUI, new: editUI.old.replace('function on_key()', 'function no_key()')}]),
    changeset('good-batch', before, [editPaint, editUI, {path: 'project.md', action: 'edit', old: 'Keep painting', new: 'Draw'}]),
    toolTurn('undo', 'rollback_changeset', {work_id: coordinated.id, base_rev: before + 1}),
    textTurn('已恢复。'),
  ];
  let atomicCalls = 0;
  platform.router.complete = async () => {
    const i = atomicCalls++;
    const actual = platform.work(auth.id, coordinated.id).rev;
    assert.equal(actual, i <= 4 ? before : i === 5 ? before + 1 : before + 2);
    return {data: {choices: [{message: atomicTurns[i]}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  const atomicTask = {id: 'atomic-task', owner: auth.id, work_id: coordinated.id, base_rev: before, state: 'queued',
    message: '一起改共享绘制方法', steps: []};
  platform.put('task', atomicTask);
  await runAgent(platform, atomicTask, auth);
  const atomic = (await request('/ai/tasks/' + atomicTask.id)).body;
  assert.equal(atomic.state, 'completed', JSON.stringify({error: atomic.error, steps: atomic.steps}));
  assert.equal(atomicCalls, atomicTurns.length);
  assert.match(atomic.steps[0].result.error, /still calls removed project symbol paint/);
  assert.match(atomic.steps[1].result.error, /match exactly once/);
  assert.match(atomic.steps[2].result.error, /No key changes the screen/);
  assert.equal(atomic.steps[3].result.changeset.files.length, 3);
  assert.equal(atomic.agent_state.changeset.status, 'rolled_back');
  assert.equal(atomic.agent_state.checkpoint.revision, before + 2);
  assert.ok(atomic.agent_state.recovery.some(event => event.code === 'MALFORMED_RESPONSE'));
  const currentWiki = (await request('/works/' + coordinated.id)).body.project_wiki;
  assert.equal(currentWiki.last_green_rev, before + 2);
  assert.equal(currentWiki.files.find(file => file.path === 'logic.js').last_changed_round, 6);
  assert.deepEqual(platform.work(auth.id, coordinated.id).spec.js.files, coordinated.spec.js.files);
  assert.doesNotMatch(JSON.stringify(atomic.agent_state), /Keep painting|function paint|一起改/);
  const stream = await platform.fetch(new Request('http://localhost/api/ai/tasks/' + atomicTask.id + '/events'));
  assert.deepEqual(JSON.parse((await stream.text()).trim().slice(6)).agent_state, atomic.agent_state);
  console.log('ok Agent changesets: reject partial/stale edits, commit one revision, roll back, and expose bounded poll/SSE state');

  const weakWork = platform.save(auth.id, {...coordinated.spec, js: {...coordinated.spec.js, files: {
    ...coordinated.spec.js.files,
    'logic.js': coordinated.spec.js.files['logic.js'] + '\nfunction remember(){store.set("paint_slot", "1");}',
    'ui.js': coordinated.spec.js.files['ui.js'] + '\nfunction restore(){return store.get("paint_slot");}',
    'project.md': '# Purpose\nSee [reference](./guide.md).',
    'guide.md': 'Paint the same area.',
  }}});
  const weakRef = {work_id: weakWork.id, base_rev: weakWork.rev};
  const weakTool = (name, args) => ({role: 'assistant', tool_calls: {name, args}});
  const weakChanges = (changes) => weakTool('apply_changeset', {...weakRef, changes});
  const weakUi = weakWork.spec.js.files['ui.js'];
  const weakTurns = [
    weakTool('apply_changeset', '{"work_id":'),
    weakTool('apply_changeset', {...weakRef, edits: {file: 'ui.js', op: 'edit', find: 'paint()', content: 42}}),
    weakTool('ReadFile', '```json\n' + JSON.stringify({work: weakWork.id, rev: String(weakWork.rev), file: 'ui.js'}).replace(/}$/, ',}') + '\n```'),
    toolTurn('again', 'read_file', {...weakRef, path: 'ui.js'}),
    weakChanges([editPaint]),
    weakChanges([{path: 'guide.md', action: 'remove'}]),
    weakChanges([{path: 'logic.js', action: 'edit', old: 'store.set("paint_slot"', new: 'store.set("paint_v2"'}]),
    weakTool('Apply-Changeset', {workId: weakWork.id, revision: String(weakWork.rev), operations: [
      {file: 'logic.js', op: 'edit', find: weakWork.spec.js.files['logic.js'],
        content: weakWork.spec.js.files['logic.js'].replace('function paint()', 'function draw()')},
      {file: 'ui.js', op: 'edit', find: weakUi, content: weakUi.replaceAll('paint()', 'draw()')},
    ]}),
    textTurn('已同步并验证。'),
  ];
  let weakCalls = 0;
  const weakProvider = new Platform(storage.ctx, {DEV_MODE: 'true', MODEL_NAME: 'weak-model',
    MODEL_BASE_URL: 'https://example.test/v1', MODEL_API_KEY: 'test-only-key', modelFetch: async (_url, init) => {
      const i = weakCalls++;
      const payload = JSON.parse(init.body);
      const conversation = payload.messages.map(message => message.content).join('\n');
      assert.equal(weakProvider.work(auth.id, weakWork.id).rev, weakWork.rev + Number(i === 8));
      if (i === 1) assert.match(conversation, /apply_changeset contains invalid or incomplete JSON/);
      if (i === 2) {
        assert.match(conversation, /apply_changeset.changes\[0\].new must be string/);
        assert.deepEqual(payload.tools.map(tool => tool.function.name), ['read_file', 'check_work', 'apply_changeset']);
      }
      if (i === 4) {
        const reads = payload.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
        assert.equal(reads.filter(receipt => receipt.duplicate).length, 1);
        assert.equal(reads.filter(receipt => receipt.text === weakUi).length, 1);
        assert.ok(weakProvider.get('task', 'weak-provider').agent_state.context.deduped_tokens > 0);
      }
      if (i === 5) assert.match(conversation, /ui\.js:1: still calls removed project symbol paint from logic\.js/);
      if (i === 6) assert.match(conversation, /project\.md:2: still references removed project file guide\.md/);
      if (i === 7) {
        assert.match(conversation, /ui\.js:4: reads a store key no longer written by logic\.js/);
        const {name, args} = weakTurns[i].tool_calls;
        const frame = {choices: [{delta: {tool_calls: [{index: 0, function: {name, arguments: args}}]}, finish_reason: 'tool_calls'}],
          usage: {total_tokens: 90}};
        return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n',
          {headers: {'content-type': 'text/event-stream'}});
      }
      assert.ok(weakTurns[i], 'unexpected weak-model round ' + i);
      return Response.json({choices: [{message: weakTurns[i]}], usage: {total_tokens: 90}});
    }});
  const weakTask = {id: 'weak-provider', owner: auth.id, ...weakRef, message: '重命名绘制接口并保持所有调用同步', state: 'queued', steps: []};
  weakProvider.put('task', weakTask);
  await runAgent(weakProvider, weakTask, auth);
  assert.equal(weakTask.state, 'completed', weakTask.error);
  assert.equal(weakCalls, weakTurns.length);
  assert.equal(weakProvider.work(auth.id, weakWork.id).last_green_rev, weakWork.rev + 1);
  assert.deepEqual(weakTask.agent_state.project_wiki.contracts.map(({kind, from, to, symbol}) => [kind, from, to, symbol]), [
    ['symbol', 'ui.js', 'logic.js', 'draw'], ['store', 'ui.js', 'logic.js', undefined], ['file', 'project.md', 'guide.md', undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(weakTask.agent_state), /paint_slot/);
  console.log('ok Weak provider: malformed calls recover with focused tools; duplicate reads shrink; broken contracts cannot save; coordinated rename reaches green');

  let requests = 0;
  platform.put('task', {...atomicTask, state: 'running', agent_state: {...atomic.agent_state,
    changeset: {...atomic.agent_state.changeset, status: 'checking', revision: undefined}}});
  const restarted = new Platform(storage.ctx, {DEV_MODE: 'true', MODEL_NAME: 'test-model', MODEL_BASE_URL: 'https://example.test/v1',
    MODEL_API_KEY: 'test-only-key', modelFetch: async () => {
      if (++requests === 1) return new Response(null, {status: 503});
      return Response.json({choices: [{message: textTurn('已从检查点继续。')}], usage: {total_tokens: 90}});
    }});
  const interrupted = restarted.get('task', atomicTask.id);
  assert.equal(interrupted.state, 'paused');
  assert.equal(interrupted.agent_state.recovery.at(-1).kind, 'interrupted');
  assert.equal(interrupted.agent_state.changeset.status, 'rolled_back');
  assert.equal(interrupted.agent_state.changeset.revision, before + 2);
  const resume = await restarted.fetch(new Request('http://localhost/api/ai/tasks/' + atomicTask.id + '/resume', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: '{}',
  }));
  assert.equal(resume.status, 202);
  const resumedId = (await resume.json()).id;
  await Promise.all(storage.pending);
  const resumed = restarted.get('task', resumedId);
  assert.equal(resumed.state, 'completed', resumed.error);
  assert.equal(requests, 2);
  assert.deepEqual(resumed.agent_state.recovery.slice(-2).map(event => event.kind), ['resumed', 'model_retry']);
  assert.equal(restarted.work(auth.id, coordinated.id).rev, before + 2);
  console.log('ok Agent recovery: persisted interruption, explicit resume, and transient provider retry without replaying file writes');

  let repeated = 0;
  restarted.router.complete = async () => ({data: {choices: [{message: toolTurn('repeat-' + ++repeated, 'read_file',
    {work_id: coordinated.id, base_rev: before + 2, path: 'logic.js'})}]}, route: {known_tokens: 0, request_attempts: 1}});
  const stallTask = {id: 'stall-task', owner: auth.id, work_id: coordinated.id, base_rev: before + 2, state: 'queued',
    message: '修正绘制', steps: []};
  restarted.put('task', stallTask);
  await runAgent(restarted, stallTask, auth);
  assert.equal(repeated, 4);
  assert.equal(stallTask.state, 'paused');
  assert.equal(stallTask.agent_state.recovery.at(-1).kind, 'stalled');
  console.log('ok Agent stall guard: repeated successful reads pause without changing the work');

  const setFollowUp = (id, overrides = {}) => {
    const task = restarted.get('task', id);
    const copy = {...task, agent_state: {...task.agent_state, follow_up: {...task.agent_state.follow_up, ...overrides}}};
    restarted.put('task', copy);
    return copy;
  };
  const minted = restarted.get('task', third.id);
  const follow = minted.agent_state.follow_up;
  assert.equal(follow.status, 'pending');
  assert.deepEqual(follow.target, {work_id: initial.id, revision: brokenRev + 1, evidence: 'wasm', require_green: true});
  assert.ok(follow.next_check_at < follow.observe_until);
  const alarmAt = () => Number(storage.db.prepare("SELECT value FROM host_meta WHERE key='alarm'").get()?.value);
  const serviceTime = Date.now() + 20000;
  restarted.put('service', {id: 'alarm-coexist-test', owner: auth.id, state: 'published', next_run_at: serviceTime});
  await restarted.hosted.schedule();
  assert.equal(alarmAt(), serviceTime);
  restarted.put('service', {id: 'alarm-coexist-test', owner: auth.id, state: 'paused'});
  await restarted.hosted.schedule();
  assert.equal(alarmAt(), restarted.followUps.nextCheck());

  const due = Date.now() - 1;
  setFollowUp(third.id, {next_check_at: due});
  const checkWork = restarted.checkWork.bind(restarted);
  let busy = 0;
  restarted.checkWork = async (...args) => {
    if (args[1] === initial.id && ++busy === 1) throw Object.assign(Error('engine busy'), {code: 'CHECK_BUSY', status: 429});
    return checkWork(...args);
  };
  await restarted.alarm();
  const deferred = restarted.get('task', third.id).agent_state.follow_up;
  assert.equal(deferred.status, 'pending');
  assert.equal(deferred.last_known, 'engine_busy');
  assert.ok(deferred.next_check_at > due);
  const earliest = restarted.followUps.nextCheck();
  await restarted.ctx.storage.deleteAlarm();
  const observer = new Platform(storage.ctx, {DEV_MODE: 'true'});
  await Promise.all(storage.pending);
  assert.equal(alarmAt(), earliest);

  setFollowUp(third.id, {next_check_at: due});
  setFollowUp(first.id, {next_check_at: due});
  await observer.alarm();
  const verifiedFollowUpTask = observer.get('task', third.id);
  assert.equal(verifiedFollowUpTask.agent_state.follow_up.status, 'verified');
  assert.equal(verifiedFollowUpTask.agent_state.follow_up.next_check_at, undefined);
  assert.equal(verifiedFollowUpTask.reply, minted.reply);
  assert.deepEqual(verifiedFollowUpTask.steps, minted.steps);
  assert.equal(observer.get('task', first.id).agent_state.follow_up.last_known, 'replaced');
  assert.equal(observer.work(auth.id, initial.id).rev, brokenRev + 1);
  await observer.alarm();
  assert.deepEqual(observer.get('task', third.id), verifiedFollowUpTask);

  setFollowUp(third.id, {status: 'pending', next_check_at: due, observe_until: due});
  await observer.alarm();
  assert.equal(observer.get('task', third.id).agent_state.follow_up.last_known, 'verification_unavailable');
  setFollowUp(third.id, {status: 'pending', next_check_at: due, observe_until: follow.observe_until});
  const observerCheck = observer.checkWork.bind(observer);
  observer.checkWork = async () => ({ok: false});
  await observer.alarm();
  observer.checkWork = observerCheck;
  const blocked = observer.get('task', third.id).agent_state.follow_up;
  assert.equal(blocked.last_known, 'gate_failed');
  assert.deepEqual(blocked.proposal, {action: 'review_repair', requires_approval: true});
  assert.equal(observer.work(auth.id, initial.id).rev, brokenRev + 1);
  setFollowUp(third.id, {status: 'pending', next_check_at: due});
  const cancelled = await request('/ai/tasks/' + third.id + '/cancel', 'POST', {});
  assert.equal(cancelled.body.state, 'completed');
  assert.equal(cancelled.body.agent_state.follow_up.last_known, 'cancelled');
  console.log('ok Persistent Mode: shared alarm, restart, bounded retry, exact-revision verification, cancel/replace, and proposal without replay or writes');

  const longWork = observer.save(auth.id, {...coordinated.spec, js: {...coordinated.spec.js, files: {
    ...coordinated.spec.js.files, 'docs/log.md': Array.from({length: 100}, (_, i) => i + ':' + 'x'.repeat(142)).join('\n'),
  }}});
  observer.router.backends = () => [{context_tokens: 32768, max_output_tokens: 4096}];
  let previous;
  let rounds = 0;
  let compactions = 0;
  for (let turn = 0; turn < 2; turn++) {
    let index = 0;
    const taskId = 'long-context-' + turn;
    observer.router.complete = async (_scope, payload) => {
      const anchor = JSON.parse(payload.messages[1].content);
      const i = index++;
      const changed = turn > 0 || i >= 6;
      rounds++;
      assert.match(anchor.project.project_md, changed ? /Preserve the shared painting API/ : /Keep painting/);
      assert.deepEqual(anchor.project.files.find(file => file.path === 'logic.js').symbols, ['paint']);
      for (let j = 0; j < payload.messages.length; j++) {
        for (const [k, call] of (payload.messages[j].tool_calls ?? []).entries()) {
          assert.equal(payload.messages[j + k + 1].tool_call_id, call.id);
        }
      }
      const rev = longWork.rev + Number(changed);
      const message = i === 20 ? textTurn('已核实。') : !turn && i === 5
        ? toolTurn(taskId + i, 'edit_file', {work_id: longWork.id, base_rev: rev, path: 'project.md',
          old: 'Keep painting the same area.', new: 'Preserve the shared painting API.'})
        : toolTurn(taskId + i, 'read_file', {work_id: longWork.id, base_rev: rev, path: 'docs/log.md', start: i + 1});
      return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
    };
    const task = {id: taskId, owner: auth.id, work_id: longWork.id, base_rev: longWork.rev + turn, state: 'queued',
      message: '检查项目约定', steps: [], parent_id: previous?.id, context: previous?.context};
    observer.put('task', task);
    await runAgent(observer, task, auth);
    assert.equal(task.state, 'completed', task.error);
    const state = task.agent_state;
    assert.ok(state.context.pinned && state.context.used_tokens <= state.context.budget_tokens);
    assert.ok(state.recovery.length <= 12);
    assert.equal(state.project_wiki.files.find(file => file.path === 'project.md').last_changed_round, 6);
    assert.equal(state.project_wiki.files.find(file => file.path === 'logic.js').last_changed_round, undefined);
    assert.equal(state.project_wiki.revision, longWork.rev + 1);
    assert.ok(task.context.summary.length <= 8);
    compactions += state.context.compactions;
    previous = task;
  }
  assert.equal(rounds, 42);
  assert.ok(compactions >= 20, 'expected many compactions; got ' + compactions);
  console.log('ok Agent long session: 42 rounds across tasks, at least 20 compactions; fresh wiki and file attribution stay pinned');
  console.log('V2.6 PASS: virtual project bundles, Studio import/export and Agent self-healing.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
