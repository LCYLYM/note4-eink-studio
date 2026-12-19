import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {zipSync} from '../server/node_modules/fflate/esm/index.mjs';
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
      "export {checkProjectContracts} from './server/src/agent-symbols.ts';",
      "export {prepareRenameRepair} from './server/src/agent-changeset.ts';",
      "export {defaults, compile} from './server/src/compiler.ts';",
      "export {inspectSdkMigration, sdkMigrationCandidate} from './server/src/sdk-migration.ts';",
      "export {checkJs} from './server/src/vm-check.ts';",
    ].join('\n')}}),
    build({...opts, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform, runAgent, defaults, compile, buildAgentRound, projectWiki, boundToolResult, checkProjectContracts,
    prepareRenameRepair, inspectSdkMigration, sdkMigrationCandidate, checkJs} = await import(pathToFileURL(outfile));
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  platform.inspectTargetState = undefined;
  const auth = {id: 'dev-user', works: null};
  async function request(path, method = 'GET', body) {
    const result = await platform.fetch(new Request('http://localhost/api' + path, {method,
      ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})}));
    return {status: result.status, body: await result.json()};
  }
  async function importProject(payload) {
    const preview = await request('/project-bundles/preview', 'POST', payload);
    if (preview.status !== 200) return preview;
    return request('/project-bundles', 'POST', {preview_token: preview.body.preview_token});
  }
  for (const transport of ['wifi', 'usb']) {
    const device_id = 'offline-ring-' + transport;
    platform.put('device', {id: device_id, owner: auth.id, transport});
    const route = '/devices/' + device_id + '/green-ring';
    assert.deepEqual(await request(route), {status: 200,
      body: {source: 'device', device_id, supported: false, reason: 'firmware_unsupported'}});
    const blocked = await request(route + '/switch', 'POST', {});
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'GREEN_RING_UNSUPPORTED');
  }
  assert.equal((await request('/devices/unknown/green-ring')).status, 403);
  assert.equal(platform.all('operation').length, 0);
  const imported = [];
  for (const item of packages) {
    const result = await importProject({bundle: item.raw});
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
  const bad = await importProject({bundle: '{"broken":true}'});
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /工程文件格式/);
  assert.equal(platform.owned('work', auth.id).length, 3);
  const source = 'function on_start(){ui.clear(15);ui.rect(25,25,50,30,0);ui.refresh();}function on_key(){on_start();}';
  const countBefore = platform.owned('work', auth.id).length;
  const preview = await request('/project-bundles/preview', 'POST', {source});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(platform.owned('work', auth.id).length, countBefore);
  const pasted = await request('/project-bundles', 'POST', {preview_token: preview.body.preview_token});
  assert.equal(pasted.status, 201, JSON.stringify(pasted.body));
  assert.equal(pasted.body.spec.js.sdk_abi, 3);
  assert.equal(pasted.body.lineage.kind, 'source');
  assert.equal(pasted.body.lineage.digest, createHash('sha256').update(source).digest('hex'));
  assert.equal(pasted.body.lineage.rootId, pasted.body.lineage.lineageId);
  assert.equal(pasted.body.lineage.generation, 0);
  assert.equal(pasted.body.lineage.source_abi, 3);
  assert.deepEqual(pasted.body.lineage, preview.body.lineage);
  assert.equal((await request('/project-bundles', 'POST', {preview_token: preview.body.preview_token})).body.code, 'IMPORT_STALE');
  const shortLived = await request('/project-bundles/preview', 'POST', {source});
  storage.db.prepare('UPDATE studio_confirm SET expires=0 WHERE token=?').run(shortLived.body.preview_token);
  assert.equal((await request('/project-bundles', 'POST', {preview_token: shortLived.body.preview_token})).body.code, 'IMPORT_EXPIRED');
  const artifact = compile(pasted.body.spec, 'import-fixture');
  assert.equal(artifact.manifest.sdk_abi, 3);
  const dropped = await importProject({nd4a: Buffer.from(artifact.bytes).toString('base64')});
  assert.equal(dropped.status, 201, JSON.stringify(dropped.body));
  assert.notEqual(dropped.body.spec.js.app_id, pasted.body.spec.js.app_id);
  assert.equal(dropped.body.spec.js.source, source);
  assert.equal(dropped.body.lineage.kind, 'nd4a');
  assert.equal(dropped.body.lineage.digest, createHash('sha256').update(artifact.bytes).digest('hex'));
  assert.equal(dropped.body.lineage.artifactId, pasted.body.spec.js.app_id);
  assert.notEqual(dropped.body.lineage.rootId, pasted.body.lineage.rootId);
  const importedWiki = (await request('/works/' + dropped.body.id)).body.project_wiki;
  assert.equal(importedWiki.sdk.source_abi, dropped.body.spec.js.sdk_abi);
  assert.deepEqual(importedWiki.lineage, dropped.body.lineage);
  assert.deepEqual(importedWiki.files.map(({path}) => path), ['source']);
  const invalid = await importProject({source: source.replace('ui.refresh()', 'ui["refreshh"]()')});
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /Unknown NOTE4 SDK API ui\.refreshh.*ui\.present|Unknown NOTE4 SDK API ui\.refreshh.*present\(mode\)/);
  const shadows = '\nfunction helper(ui){return ui.custom();}' +
    '\nfunction nested(){function inner(){net["custom"]();}var net={custom:function(){}};inner();}' +
    '\nfunction caught(){try{throw {custom:function(){}};}catch(store){store.custom();}}';
  assert.equal((await importProject({source: source + shadows})).status, 201);
  const globalTypo = await importProject({source: source + shadows + '\nfunction globalTypo(){net.custom();}'});
  assert.equal(globalTypo.status, 400);
  assert.match(globalTypo.body.error, /Unknown NOTE4 SDK API net\.custom at line 5/);
  console.log('ok review: SDK checks distinguish local names and inherited scopes from global device namespaces');
  assert.equal((await importProject({nd4a: 'TkQ0QQ=='})).status, 400);
  const paddedSource = source + '\n//';
  const maxSource = paddedSource.padEnd(65536, 'a');
  const tooLarge = await importProject({source: maxSource});
  assert.equal(tooLarge.status, 400);
  assert.match(tooLarge.body.error, /App source exceeds 64KiB/);
  const sdkBytes = Buffer.from(artifact.bytes).readUInt32LE(8) - Buffer.byteLength(source);
  const fits = await importProject({source: maxSource.slice(0, -sdkBytes)});
  assert.equal(fits.status, 201, JSON.stringify(fits.body.error));
  assert.equal(Buffer.from(compile(fits.body.spec, 'size-fixture').bytes).readUInt32LE(8), 65536);
  console.log('ok review: Studio import uses the compiled source limit including the SDK preamble');
  console.log('ok API: imports are independent new works, exports match owner snapshots, invalid bundles create nothing');

  const backupSpec = defaults('js');
  delete backupSpec.js.sdk_abi;
  const backupPayload = Buffer.from(backupSpec.js.source);
  const backupManifest = Buffer.from(JSON.stringify({abi: 3, template: 'js', build_id: 'portable',
    app_id: backupSpec.js.app_id, refresh: 'fast', lease_ms: 180000, inputs: {jump: ['ok.short']},
    gesture_feedback: {enabled: false, x: 280, y: 8, style: 'icon', icon_set: 'hand'}}));
  const backupHeader = Buffer.alloc(12);
  backupHeader.write('ND4A');
  backupHeader.writeUInt32LE(backupManifest.length, 4);
  backupHeader.writeUInt32LE(backupPayload.length, 8);
  const legacyArtifact = Buffer.concat([backupHeader, backupManifest, backupPayload]);
  const importBackup = async artifact => {
    const preview = await platform.fetch(new Request('http://localhost/api/import/preview', {method: 'POST',
      body: zipSync({'manifest.json': Buffer.from('{"format":"note4.work/1"}'),
        'work.json': Buffer.from(JSON.stringify(backupSpec)), 'artifact.nd4a': artifact})}));
    if (preview.status !== 200) return preview;
    const {preview_token} = await preview.json();
    return platform.fetch(new Request('http://localhost/api/import', {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({preview_token})}));
  };
  const legacyBackup = await importBackup(legacyArtifact);
  assert.equal(legacyBackup.status, 201, await legacyBackup.clone().text());
  assert.equal((await legacyBackup.json()).spec.js.source, backupSpec.js.source);
  const tamperedArtifact = Buffer.from(legacyArtifact);
  tamperedArtifact[tamperedArtifact.length - 1] ^= 1;
  const tamperedBackup = await importBackup(tamperedArtifact);
  assert.equal(tamperedBackup.status, 400);
  assert.match((await tamperedBackup.json()).error, /Compiled artifact differs from definition/);
  backupSpec.js.sdk_abi = pasted.body.spec.js.sdk_abi;
  const aliasManifest = Buffer.from(JSON.stringify({abi: 3, sdk_abi: 3, ...JSON.parse(backupManifest)}));
  const aliasPayload = Buffer.concat([Buffer.from('ui.refresh=ui.present;\n'), backupPayload]);
  const aliasHeader = Buffer.from(backupHeader);
  aliasHeader.writeUInt32LE(aliasManifest.length, 4);
  aliasHeader.writeUInt32LE(aliasPayload.length, 8);
  assert.equal((await importBackup(Buffer.concat([aliasHeader, aliasManifest, aliasPayload]))).status, 201);
  assert.equal((await importBackup(compile(backupSpec, 'portable').bytes)).status, 201);
  assert.equal((await importBackup(legacyArtifact)).status, 400);
  backupSpec.js.sdk_abi = 4;
  const currentBackup = await (await importBackup(compile(backupSpec, 'portable').bytes)).json();
  assert.equal(currentBackup.spec.js.sdk_abi, 4);
  assert.equal((await request('/works/' + currentBackup.id, 'DELETE')).status, 200);
  console.log('ok review: legacy and current ZIP artifacts import only when bytes exactly match their definition');

  const beforeMigration = pasted.body, migrationPath = '/works/' + beforeMigration.id + '/sdk-migration';
  const inspection = await inspectSdkMigration(beforeMigration, 4);
  assert.equal(inspection.status, 'verified', JSON.stringify(inspection));
  assert.equal(inspection.compatibility[0].replacement, 'ui.present');
  assert.equal(Object.hasOwn(inspection, 'migration_token'), false);
  const ambiguous = await inspectSdkMigration({...beforeMigration, spec: {...beforeMigration.spec,
    js: {...beforeMigration.spec.js, source: source + 'function dormant(){ return this.ui.refresh(); }'}}}, 4);
  assert.equal(ambiguous.status, 'guidance');
  const oversizedMigrationSource = source + '\n/*' + 'x'.repeat(65530 - Buffer.byteLength(source)) + '*/';
  const oversized = {...beforeMigration, id: 'sdk-oversized', spec: {...beforeMigration.spec,
    js: {...beforeMigration.spec.js, source: oversizedMigrationSource}}};
  const {candidate} = sdkMigrationCandidate(oversized.spec, 3, 4);
  assert.ok(Buffer.byteLength(candidate.js.source) < 65536);
  assert.equal((await checkJs(candidate)).finish_gate_passed, true);
  assert.throws(() => compile(candidate, 'check'), /App source exceeds 64KiB/);
  platform.put('work', oversized);
  const blockedMigration = await request('/works/' + oversized.id + '/sdk-migration/preview', 'POST',
    {base_rev: oversized.rev, to_abi: 4});
  assert.equal(blockedMigration.body.status, 'blocked', JSON.stringify(blockedMigration.body));
  assert.equal(blockedMigration.body.evidence, 'finish_gate_failed');
  assert.equal(Object.hasOwn(blockedMigration.body, 'migration_token'), false);
  const proposal = await request(migrationPath + '/preview', 'POST', {base_rev: beforeMigration.rev, to_abi: 4});
  assert.equal(proposal.body.evidence, 'finish_gate_passed', JSON.stringify(proposal.body));
  assert.equal(platform.work(auth.id, beforeMigration.id).spec.js.source, source);
  const applied = await request(migrationPath + '/apply', 'POST', {migration_token: proposal.body.migration_token});
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.spec.js.sdk_abi, 4);
  assert.match(applied.body.spec.js.source, /ui\.present\(\)/);
  assert.equal(applied.body.sdk_migration.source_rev, beforeMigration.rev);
  assert.equal(applied.body.lineage.source_abi, 3);
  assert.equal((await request(migrationPath + '/apply', 'POST', {migration_token: proposal.body.migration_token})).body.code, 'MIGRATION_STALE');
  assert.equal((await request(migrationPath + '/preview', 'POST', {base_rev: beforeMigration.rev, to_abi: 4})).body.code, 'MIGRATION_STALE');
  assert.equal((await request(migrationPath + '/preview', 'POST', {base_rev: applied.body.rev, to_abi: 99})).body.fix_hints[0].code, 'SDK_UNSUPPORTED_ABI');
  console.log('ok V3.5 SDK: read-only exact-revision inspection, explicit and single-use apply, preserved source ABI and both backup ABIs');

  const browserCode = await readFile(join(root, 'web/studio.js'), 'utf8');
  const downloads = [], toasts = [], opened = [], confirmations = [];
  let downloadedBlob, revoked, editor, review;
  const browser = runInNewContext(browserCode.slice(0, browserCode.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
    ({S, exportProjectBundle, importProjectBundle, ACTS,
      wire(request, open, notify) { api = request; openWork = open; tell = notify; }});
  `, {
    document: {body: {insertAdjacentHTML() {}}, querySelector: selector => selector === '#source' ? editor : null, addEventListener() {},
      createElement: () => ({click() { downloads.push({href: this.href, filename: this.download}); }})},
    window: {addEventListener() {}, confirm(message) { confirmations.push(message); return false; }},
    createStudioEcosystem: options => ({open: async (mode, payload) => {
      assert.equal(mode, 'project');
      const preview = await options.api('/project-bundles/preview', 'POST', payload);
      review = {options, preview};
    }}),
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
  const confirmProject = async () => {
    if (review.options.getContext().dirty || review.options.getContext().busy) return false;
    const work = await review.options.api('/project-bundles', 'POST', {preview_token: review.preview.preview_token});
    await review.options.changed(work);
    return true;
  };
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
  assert.equal(opened.length, 0, 'a valid file opens a preview, never creates or switches works');
  assert.equal(typeof review.preview.preview_token, 'string');
  await confirmProject();
  assert.deepEqual(opened[0].work.spec.js.files, packages[0].files);
  assert.notEqual(opened[0].id, imported[2].id);
  assert.deepEqual(toasts, []);
  assert.equal(confirmations.length, 0);
  console.log('ok Studio: downloads and invalid picks preserve recording; valid imports preview before explicit token confirmation');

  const initial = platform.save(auth.id, defaults('js'));
  browser.S.work = initial;
  browser.S.recording = null;
  editor = {readOnly: false, value: initial.spec.js.source};
  const file = {size: packages[0].raw.length, text: async () => packages[0].raw};
  const draft = editor.value + '\n// unsaved draft';
  const importing = browser.importProjectBundle(file);
  editor.value = draft;
  await importing;
  assert.equal(await confirmProject(), false);
  assert.deepEqual(confirmations, []);
  assert.equal(opened.length, 1);
  assert.equal(browser.S.work, initial);
  assert.equal(editor.value, draft);
  editor.value = initial.spec.js.source;
  await browser.importProjectBundle(file);
  assert.equal(confirmations.length, 0);
  await confirmProject();
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[1].work.spec.js.files, packages[0].files);
  console.log('ok review: unsaved source blocks confirmation without replacing the draft; clean source permits the explicit import');

  const clean = 'score = 2; ui.clear(15); ui.rect(80,10,20,20,0); cue(0);';
  const broken = 'score = 1; ui.clear(0); ui.rect(80,10,20,20,15); cue(15);';
  const steps = [{type: 'key', key: 'ok', expect: {state: {score: 2}}}];
  const files = {
    'project.md': '# 专注回执\n确认键后必须保存分数 2。',
    'ui.js': [
      'var score = 0;',
      'function cue(g){ui.line(19,270,29,270,g,2);ui.line(24,265,24,275,g,2);}',
      'function on_start(){ui.clear(15);ui.rect(10,10,20,20,0);cue(0);ui.present();}',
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
    {name: 'layout_spec', args: {screens: [{id: 'score', actions: [{input: 'ok', target: 'score', primary: true, pictogram: {icon: 'plus', x: 16, y: 262}}], components: [
      {region: 'main', kind: 'board', x: 16, y: 48, w: 368, h: 204, purpose: '显示分数状态'},
      {region: 'footer', kind: 'icon', x: 16, y: 262, w: 16, h: 16, purpose: '加分'},
    ]}]}},
    {name: 'patch_work', args: {...ref(initial.rev), spec: {...initial.spec, js: {...initial.spec.js, refresh: 'clear', files}}}},
    replay(firstRev), '已验证。']);
  assert.equal(first.state, 'completed', first.error);
  assert.equal(first.steps.find(step => step.tool === 'run_playtest').result.ok, true);
  assert.equal(platform.work(auth.id, initial.id).last_green_rev, firstRev);
  assert.deepEqual(first.agent_state.targets, {
    'note4-nd4a': {work_id: initial.id, rev: firstRev, target: 'note4-nd4a',
      verification: 'verification_unavailable', last_green_rev: firstRev},
    'next-zxa': {work_id: initial.id, rev: firstRev, target: 'next-zxa', verification: 'verification_unavailable'},
  });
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
  assert.deepEqual(second.agent_state.targets['note4-nd4a'].rollback, {source_rev: firstRev, requires_approval: true});
  assert.equal(second.agent_state.targets['next-zxa'].rollback, undefined);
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
  const repair = platform.save(auth.id, {...defaults('js'), js: {...defaults('js').js, sdk_abi: 3, source}});
  const repairTask = {id: 'sdk-repair-task', owner: auth.id, work_id: repair.id, base_rev: repair.rev,
    state: 'queued', message: '修好并验证绘图', steps: []};
  platform.put('task', repairTask);
  let repairRound = 0;
  platform.router.complete = async (_key, payload) => {
    let message;
    if (++repairRound === 1) message = toolTurn('break-sdk', 'edit_source', {
      work_id: repair.id, base_rev: repair.rev, edits: [{old_text: 'ui.refresh()', new_text: 'ui.refreshh()'}],
    });
    else if (repairRound === 2) {
      assert.equal(platform.work(auth.id, repair.id).rev, repair.rev);
      const receipt = JSON.parse(payload.messages.findLast(item => item.role === 'tool').content);
      assert.equal(receipt.fix_hints[0].code, 'SDK_UNKNOWN_API');
      assert.match(receipt.fix_hints[0].fix, /present/);
      message = toolTurn('keep-compatible-sdk', 'edit_source', {
        work_id: repair.id, base_rev: repair.rev, edits: [{old_text: 'ui.rect(25,', new_text: 'ui.rect(26,'}],
      });
    } else if (repairRound === 3) message = toolTurn('check-compatible-sdk', 'check_work', {
      work_id: repair.id, base_rev: repair.rev + 1,
    });
    else if (repairRound === 4) {
      const receipt = JSON.parse(payload.messages.findLast(item => item.role === 'tool').content);
      const hint = receipt.js?.fix_hints?.[0] ?? receipt.fix_hints?.[0];
      assert.equal(hint?.code, 'SDK_DEPRECATED_API');
      assert.match(hint.fix, /present/);
      message = toolTurn('repair-sdk-' + repairRound, 'edit_source', {
        work_id: repair.id, base_rev: platform.work(auth.id, repair.id).rev,
        edits: [{old_text: hint.subject + '()', new_text: 'ui.present()'}],
      });
    } else message = textTurn('已修复并验证。');
    return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  await runAgent(platform, repairTask, auth);
  assert.equal(repairTask.state, 'completed', repairTask.error);
  assert.equal(repairRound, 5);
  assert.match(platform.work(auth.id, repair.id).spec.js.source, /ui\.present\(\)/);
  const digest = char => char.repeat(64);
  const remixed = {
    ...dropped.body,
    lineage: {...dropped.body.lineage, lineageId: digest('a'), rootId: digest('b'), parentId: digest('c'),
      generation: 3, ancestorIds: [digest('b')], source_abi: 3, remix_receipt: 'private-remix-fixture'},
    sdk_migration: {source_rev: 1, from_abi: 3, to_abi: 4, diagnostics_digest: digest('d'),
      applied_fixes: [{path: 'source', api: 'ui.refresh', replacement: 'ui.present', line: 1}]},
  };
  const remixedWiki = await projectWiki(remixed, importedWiki);
  assert.equal(remixedWiki.lineage.rootId, digest('b'));
  assert.equal(remixedWiki.lineage.parentId, digest('c'));
  assert.equal(remixedWiki.lineage.source_abi, 3);
  assert.equal(remixedWiki.sdk_migration.to_abi, 4);
  assert.doesNotMatch(JSON.stringify(remixedWiki), /private-remix-fixture/);
  const networkWork = {...remixed, spec: {...remixed.spec, js: {...remixed.spec.js, conn_mode: 'public',
    source: 'function probe(){ net.request({url:"https://api.open-meteo.com/v1/forecast?latitude=1",method:"GET"}); }'}}};
  const adapterWiki = await projectWiki(networkWork);
  assert.equal(adapterWiki.adapters[0].id, 'open_meteo_weather');
  assert.equal(adapterWiki.adapters[0].permission, 'browser-anonymous-read');
  assert.deepEqual(adapterWiki.adapters[0].response, {current: 'object'});
  assert.doesNotMatch(JSON.stringify(adapterWiki), /latitude=/);
  const {id: work_id, rev: base_rev} = dropped.body;
  const migrationRef = {work_id, base_rev, to_abi: importedWiki.sdk.current_abi};
  const migrationTask = {id: 'v35-migration-preview', owner: auth.id, ...migrationRef,
    is_resume: true, state: 'queued', message: '请只检查 SDK 迁移，不写入', steps: [],
    context: {sdk: {...importedWiki.sdk, registry_version: 'old-fixture'},
      messages: [{role: 'user', content: 'old SDK transcript fixture'}]}};
  platform.put('task', migrationTask);
  const platformInspection = platform.inspectSdkMigration;
  assert.equal(platformInspection, inspectSdkMigration);
  platform.inspectSdkMigration = async (work, abi) => {
    assert.equal(work.id, work_id);
    assert.equal(work.rev, base_rev);
    return {...await platformInspection(work, abi), migration_token: 'must-not-leak'};
  };
  let migrationRound = 0;
  platform.router.complete = async (_key, payload) => {
    const conversation = JSON.stringify(payload.messages);
    assert.doesNotMatch(conversation, /old SDK transcript fixture|must-not-leak/);
    const checkpoint = JSON.parse(payload.messages.find(item => item.role === 'user').content);
    assert.equal(checkpoint.sdk.source_abi, dropped.body.spec.js.sdk_abi);
    assert.equal(checkpoint.lineage.digest, dropped.body.lineage.digest);
    const message = ++migrationRound === 1 ? toolTurn('preview-sdk', 'preview_sdk_migration', migrationRef) : textTurn('已检查，未写入。');
    return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  await runAgent(platform, migrationTask, auth);
  platform.inspectSdkMigration = platformInspection;
  assert.equal(migrationTask.state, 'completed', migrationTask.error);
  assert.ok(migrationTask.agent_state.recovery.some(event => event.code === 'SDK_CONTEXT_REBUILT'));
  assert.equal(migrationTask.agent_state.sdk_migration.evidence, 'finish_gate_passed');
  assert.equal(migrationTask.agent_state.sdk_migration.source_rev, base_rev);
  assert.doesNotMatch(JSON.stringify(migrationTask.agent_state), /must-not-leak/);
  assert.equal(platform.work(auth.id, work_id).rev, base_rev);
  console.log('ok V3.5 SDK Agent: pre-save rejection, imported lineage and adapters, stale context reset, read-only WASM migration evidence');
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
  assert.deepEqual(boundToolResult({}), {});
  const diagnostics = {ok: false, failed_step: 12, error: 'Playtest state mismatch: score', revision: 9,
    einkSummary: {fullCount: 3, ghostingRisk: false, coachingHints: ['改成局部刷新']}, coachingHints: ['检查分数']};
  const playtestResult = {steps: [{frame: '墨'.repeat(12000)}], ...diagnostics};
  const trimmed = boundToolResult(playtestResult);
  assert.equal(trimmed.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed)) <= 16384);
  for (const [key, value] of Object.entries(diagnostics)) assert.deepEqual(trimmed[key], value);
  const tight = boundToolResult(playtestResult, 64);
  assert.equal(tight.ok, false);
  assert.equal(tight.failed_step, 12);
  assert.ok(Buffer.byteLength(JSON.stringify(tight)) <= 64);
  console.log('ok review: long Playtest results keep failure and e-ink diagnostics within the byte budget');
  console.log('ok Agent round: deterministic budget, pinned wiki and constraints, compacted history and paired tool results');

  const helperBefore = {'logic.js': 'function paint() {}\nfunction redraw() { paint(); }'};
  assert.throws(() => checkProjectContracts(helperBefore, {'logic.js': 'function redraw() { paint(); }'}),
    /logic\.js:1: still calls removed project symbol paint/);
  assert.doesNotThrow(() => checkProjectContracts(helperBefore, {'logic.js': 'function redraw(paint) { paint(); }'}));
  assert.doesNotThrow(() => checkProjectContracts(helperBefore, {
    'logic.js': 'function redraw() { paint(); }', 'ui.js': 'function paint() {}',
  }));
  console.log('ok review: same-file dangling calls are rejected without rejecting moved or shadowed helpers');

  const rename = {path: 'logic.js', old: 'paint', new: 'draw'};
  const renameBase = {'logic.js': 'function paint() {}', 'ui.js': 'function redraw() { paint(); }'};
  const localAssignment = {...renameBase, 'setup.js': 'function setup(paint) { paint = function() {}; }'};
  assert.equal(prepareRenameRepair(localAssignment, rename, 1)?.files['ui.js'], 'function redraw() { draw(); }');
  const globalAssignment = {...renameBase, 'setup.js': 'function setup() { paint = function() {}; }'};
  assert.equal(prepareRenameRepair(globalAssignment, rename, 1), undefined);
  assert.throws(() => checkProjectContracts(globalAssignment, {...globalAssignment,
    'logic.js': 'function draw() {}', 'ui.js': 'function redraw() { draw(); }',
  }), /setup\.js:1: still references removed project symbol paint/);
  console.log('ok review: rename repair refuses global reassignments but allows shadowed local assignments');

  const storeBefore = {
    'keys.js': 'var SCORE_KEY = "score";',
    'logic.js': 'function saveScore(){store.set(SCORE_KEY, 1);}',
    'ui.js': 'function display(){return store.get(SCORE_KEY);}',
  };
  const storeAfter = {...storeBefore, 'logic.js': 'function saveScore(){store.set("other", 1);}'};
  assert.throws(() => checkProjectContracts(storeBefore, storeAfter),
    /ui\.js:1: reads a store key no longer written by logic\.js/);
  assert.doesNotThrow(() => checkProjectContracts(storeBefore, {...storeAfter, 'ui.js': 'function display(){return store.get("other");}'}));
  assert.doesNotThrow(() => checkProjectContracts(storeBefore, {...storeAfter, 'ui.js': 'function display(SCORE_KEY){return store.get(SCORE_KEY);}'}));
  const mutable = {...storeBefore, 'setup.js': 'function setup(){SCORE_KEY = "alternate";}'};
  assert.doesNotThrow(() => checkProjectContracts(mutable, {...storeAfter, 'setup.js': mutable['setup.js']}));
  console.log('ok review: Store contracts resolve shared keys across files but not shadowed or mutable bindings');
  const localWriter = {...storeBefore, 'logic.js': 'function saveScore(){var KEY="score";store.set(KEY, 1);}'};
  assert.doesNotThrow(() => checkProjectContracts(storeBefore, localWriter));
  const localReader = {...localWriter, 'ui.js': 'function display(){var KEY="score";return (function(){return store.get(KEY);})();}'};
  assert.throws(() => checkProjectContracts(localReader, {...localReader, 'logic.js': storeAfter['logic.js']}),
    /ui\.js:1: reads a store key no longer written by logic\.js/);
  assert.doesNotThrow(() => checkProjectContracts(localReader, {...localReader,
    'logic.js': storeAfter['logic.js'], 'ui.js': 'function display(next){var KEY="score";KEY=next;return store.get(KEY);}',
  }));
  console.log('ok review: moving Store keys into function scope preserves valid reader and writer contracts');
  for (const source of [
    'function display(store){return store.get(SCORE_KEY);}',
    'function display(cache){var store=cache;return (function(){return store.get(SCORE_KEY);})();}',
  ]) {
    const localStoreReader = {...storeBefore, 'ui.js': source};
    assert.doesNotThrow(() => checkProjectContracts(localStoreReader, {...storeAfter, 'ui.js': source}));
  }
  assert.throws(() => checkProjectContracts(storeBefore, {...storeAfter,
    'logic.js': 'function saveScore(store){store.set(SCORE_KEY, 1);}',
  }), /ui\.js:1: reads a store key no longer written by logic\.js/);
  console.log('ok review: locally shadowed store calls neither require nor supply device Store writers');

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
  assert.deepEqual(atomic.agent_state.recovery.find(event => event.kind === 'changeset_rolled_back').target,
    {work_id: coordinated.id, rev: before + 2, target: 'note4-nd4a'});
  const currentWiki = (await request('/works/' + coordinated.id)).body.project_wiki;
  assert.equal(currentWiki.last_green_rev, before + 2);
  assert.equal(currentWiki.files.find(file => file.path === 'logic.js').last_changed_round, 6);
  assert.deepEqual(platform.work(auth.id, coordinated.id).spec.js.files, coordinated.spec.js.files);
  assert.doesNotMatch(JSON.stringify(atomic.agent_state), /Keep painting|function paint|一起改/);
  const stream = await platform.fetch(new Request('http://localhost/api/ai/tasks/' + atomicTask.id + '/events'));
  assert.deepEqual(JSON.parse((await stream.text()).trim().slice(6)).agent_state, atomic.agent_state);
  console.log('ok Agent changesets: reject partial/stale edits, commit one revision, roll back, and expose bounded poll/SSE state');

  const repairBase = platform.save(auth.id, coordinated.spec);
  const repairRef = {work_id: repairBase.id, base_rev: repairBase.rev};
  const makeRepair = async (id, name) => {
    let calls = 0;
    platform.router.complete = async () => {
      assert.equal(++calls, 1, 'verified proposal must pause without another model turn');
      return {data: {choices: [{message: toolTurn(id, 'apply_changeset', {...repairRef,
        changes: [{path: 'logic.js', action: 'edit', old: 'paint', new: name}]})}]}, route: {known_tokens: 0, request_attempts: 1}};
    };
    const task = {id, owner: auth.id, ...repairRef, state: 'queued', message: '重命名共享绘制方法', steps: []};
    platform.put('task', task);
    await runAgent(platform, task, auth);
    assert.equal(task.state, 'paused', task.error);
    assert.equal(calls, 1);
    assert.equal(platform.work(auth.id, repairBase.id).rev, repairBase.rev);
    const proposal = task.agent_state.repair;
    assert.equal(proposal.status, 'pending');
    assert.equal(proposal.evidence, 'finish_gate_passed');
    assert.deepEqual(proposal.files, [{path: 'logic.js', action: 'edit'}, {path: 'ui.js', action: 'edit'}]);
    assert.deepEqual(proposal.diagnostics[0], {kind: 'symbol', path: 'ui.js', line: 1, related_paths: ['logic.js'], symbol: 'paint'});
    return proposal;
  };
  const rejectable = await makeRepair('repair-reject', 'drawRejected');
  const acceptable = await makeRepair('repair-approve', 'drawApproved');
  const stale = await makeRepair('repair-stale', 'drawStale');
  const expired = await makeRepair('repair-expired', 'drawExpired');
  const expiredTask = platform.get('task', 'repair-expired');
  expiredTask.agent_state.repair.expires_at = Date.now() - 1;
  platform.put('task', expiredTask);
  const repairPlatform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const decision = (taskId, action, proposal) => repairPlatform.fetch(new Request('http://localhost/api/ai/tasks/' + taskId +
    '/repair/' + action, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({
      base_rev: proposal.target.revision, proposal_id: proposal.proposal_id,
    })}));
  assert.equal((await decision('repair-approve', 'approve', rejectable)).status, 409);
  assert.equal((await decision('repair-expired', 'approve', expired)).status, 409);
  assert.equal((await request('/ai/tasks/repair-approve/resume', 'POST', {})).status, 409);
  const reject = await decision('repair-reject', 'reject', rejectable);
  assert.equal(reject.status, 200);
  assert.equal((await reject.json()).agent_state.repair.status, 'rejected');
  assert.equal((await decision('repair-reject', 'approve', rejectable)).status, 409);
  assert.equal(platform.work(auth.id, repairBase.id).rev, repairBase.rev);
  const approve = await decision('repair-approve', 'approve', acceptable);
  assert.equal(approve.status, 200, approve.status === 200 ? undefined : await approve.text());
  const appliedRepair = await approve.json();
  assert.equal(appliedRepair.state, 'paused');
  assert.equal(appliedRepair.agent_state.repair.status, 'applied');
  assert.equal(appliedRepair.agent_state.repair.applied_revision, repairBase.rev + 1);
  assert.doesNotMatch(JSON.stringify(appliedRepair), /drawApproved|agent_repair_recipe/);
  assert.equal((await decision('repair-approve', 'approve', acceptable)).status, 409);
  assert.equal((await decision('repair-stale', 'approve', stale)).status, 409);
  const repairedWork = repairPlatform.work(auth.id, repairBase.id);
  assert.equal(repairedWork.rev, repairBase.rev + 1);
  assert.equal(repairedWork.last_green_rev, repairBase.last_green_rev);
  assert.match(repairedWork.spec.js.files['logic.js'], /function drawApproved\(/);
  assert.match(repairedWork.spec.js.files['ui.js'], /drawApproved\(\)/);
  console.log('ok Contract repair: isolated WASM, private recipe, explicit approve/reject, exact proposal and revision, expiry and restart');

  repairPlatform.router.configured = () => true;
  let resumedCalls = 0;
  repairPlatform.router.complete = async () => {
    resumedCalls++;
    return {data: {choices: [{message: textTurn('修复已核验。')}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  const resumeRepair = () => repairPlatform.fetch(new Request('http://localhost/api/ai/tasks/repair-approve/resume',
    {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}));
  const repairResumeResponse = await resumeRepair();
  assert.equal(repairResumeResponse.status, 202);
  const resumedRepairId = (await repairResumeResponse.json()).id;
  await Promise.all(storage.pending);
  const verifiedRepair = repairPlatform.get('task', resumedRepairId);
  assert.equal(resumedCalls, 1);
  assert.equal(verifiedRepair.state, 'completed', verifiedRepair.error);
  assert.equal(verifiedRepair.check.ok, true);
  assert.equal(verifiedRepair.last_green_rev, repairedWork.rev);
  assert.equal(repairPlatform.work(auth.id, repairedWork.id).rev, repairedWork.rev);
  assert.equal(repairPlatform.work(auth.id, repairedWork.id).last_green_rev, repairedWork.rev);
  assert.equal(verifiedRepair.agent_state.follow_up.status, 'pending');
  assert.deepEqual(verifiedRepair.agent_state.follow_up.target,
    {work_id: repairedWork.id, revision: repairedWork.rev, evidence: 'wasm', require_green: true});
  assert.ok(repairPlatform.followUps.nextCheck() <= verifiedRepair.agent_state.follow_up.next_check_at);

  const newerDraft = repairPlatform.save(auth.id, {...repairedWork.spec, title: 'Newer draft'}, repairedWork.id, repairedWork.rev);
  const staleResume = await resumeRepair();
  assert.equal(staleResume.status, 202);
  const staleResumeId = (await staleResume.json()).id;
  await Promise.all(storage.pending);
  assert.equal(repairPlatform.get('task', staleResumeId).state, 'completed');
  assert.equal(repairPlatform.get('task', staleResumeId).agent_state.follow_up, undefined);
  assert.equal(repairPlatform.work(auth.id, newerDraft.id).last_green_rev, repairedWork.rev);
  console.log('ok review: accepted repair resume finalizes the exact revision without another edit, not a newer draft');

  const lockedWork = platform.save(auth.id, coordinated.spec);
  const lockedSuite = JSON.stringify({cases: [{id: 'locked-key', regression: true, steps: [{type: 'key', key: 'ok'}]}]});
  const lockedRef = {work_id: lockedWork.id, base_rev: lockedWork.rev + 1};
  const lockedTurns = [
    toolTurn('add-test', 'apply_changeset', {...lockedRef, base_rev: lockedWork.rev,
      changes: [{path: 'tests/playtest.json', action: 'add', new: lockedSuite}]}),
    toolTurn('plan-test', 'plan', {steps: [{id: 'verify-key', title: '核验按键', verify_case: 'locked-key'}]}),
    toolTurn('start-test', 'plan_step', {id: 'verify-key', action: 'start', base_rev: lockedRef.base_rev}),
    toolTurn('verify-test', 'plan_step', {id: 'verify-key', action: 'verify', base_rev: lockedRef.base_rev}),
    toolTurn('undo-locked', 'rollback_changeset', lockedRef),
    textTurn('已保留已验证的回归测试。'),
  ];
  let lockedCalls = 0;
  platform.router.complete = async () => ({
    data: {choices: [{message: lockedTurns[lockedCalls++]}]}, route: {known_tokens: 0, request_attempts: 1},
  });
  const lockedTask = {id: 'locked-rollback-task', owner: auth.id, work_id: lockedWork.id, base_rev: lockedWork.rev,
    message: '验证并保留按键回归', state: 'queued', steps: []};
  platform.put('task', lockedTask);
  await runAgent(platform, lockedTask, auth);
  assert.equal(lockedTask.state, 'completed', lockedTask.error);
  assert.equal(lockedCalls, lockedTurns.length);
  assert.match(lockedTask.steps.find(step => step.tool === 'rollback_changeset').result.error,
    /Locked Playtest regression case cannot be removed or changed: locked-key/);
  const stillLocked = platform.work(auth.id, lockedWork.id);
  assert.equal(stillLocked.rev, lockedRef.base_rev);
  assert.equal(stillLocked.last_green_rev, stillLocked.rev);
  assert.equal(stillLocked.spec.js.files['tests/playtest.json'], lockedSuite);
  console.log('ok review: rollback cannot remove a regression locked by a verified plan step');

  const draftSpec = structuredClone(stillLocked.spec);
  draftSpec.js.files['ui.js'] = draftSpec.js.files['ui.js'].replace('function on_key()', 'function no_key()');
  const layoutDraft = platform.save(auth.id, draftSpec, stillLocked.id, stillLocked.rev);
  await assert.rejects(platform.checkWork(auth.id, layoutDraft.id, layoutDraft.rev), /No key changes the screen/);
  const draftRef = {work_id: layoutDraft.id, base_rev: layoutDraft.rev};
  const draftTurns = [
    toolTurn('fix-draft', 'apply_changeset', {...draftRef,
      changes: [{path: 'ui.js', action: 'edit', old: 'function no_key()', new: 'function on_key()'}]}),
    toolTurn('restore-draft', 'rollback_changeset', {...draftRef, base_rev: layoutDraft.rev + 1}),
    textTurn('已恢复草稿。'), textTurn('已恢复草稿。'), textTurn('已恢复草稿。'),
  ];
  platform.router.complete = async () => ({
    data: {choices: [{message: draftTurns.shift()}]}, route: {known_tokens: 0, request_attempts: 1},
  });
  const draftTask = {id: 'draft-rollback-task', owner: auth.id, ...draftRef,
    message: '修复后恢复原草稿', state: 'queued', steps: []};
  platform.put('task', draftTask);
  await runAgent(platform, draftTask, auth);
  assert.equal(draftTask.steps.find(step => step.tool === 'apply_changeset').result.ok, true);
  assert.equal(draftTask.steps.find(step => step.tool === 'rollback_changeset').result.ok, true);
  assert.equal(draftTask.state, 'paused', draftTask.error);
  const restoredDraft = platform.work(auth.id, layoutDraft.id);
  assert.equal(restoredDraft.rev, layoutDraft.rev + 2);
  assert.deepEqual(restoredDraft.spec.js.files, draftSpec.js.files);
  assert.equal(restoredDraft.last_green_rev, stillLocked.rev);
  console.log('ok review: rollback restores an existing draft with layout errors when locked regressions are intact');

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
  const originalRequest = '按顺序检查绘制。'.repeat(60) + '最后保留触控交互和离线存档。';
  const resumedPrompts = [];
  platform.put('task', {...atomicTask, message: originalRequest, requirements: [{id: 'original', text: originalRequest}],
    state: 'running', agent_state: {...atomic.agent_state,
    changeset: {...atomic.agent_state.changeset, status: 'checking', revision: undefined}}});
  const restarted = new Platform(storage.ctx, {DEV_MODE: 'true', MODEL_NAME: 'test-model', MODEL_BASE_URL: 'https://example.test/v1',
    MODEL_API_KEY: 'test-only-key', modelFetch: async (_url, request) => {
      resumedPrompts.push(JSON.parse(JSON.parse(request.body).messages[1].content));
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
  assert.ok(resumedPrompts.every(prompt => prompt.request === originalRequest &&
    prompt.resume_instruction === 'Continue the saved task; fix remaining errors.'));
  assert.deepEqual(resumed.agent_state.recovery.slice(-2).map(event => event.kind), ['resumed', 'model_retry']);
  assert.equal(restarted.work(auth.id, coordinated.id).rev, before + 2);
  console.log('ok Agent recovery: persisted interruption, explicit resume, and transient provider retry without replaying file writes');
  console.log('ok review: resumed model rounds retain original instructions beyond 320 characters');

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
  assert.equal(follow.observe_until - follow.next_check_at, 5 * 60 * 1000);
  restarted.router.complete = async () => ({
    data: {choices: [{message: textTurn('这个应用可以离线使用。')}]}, route: {known_tokens: 0, request_attempts: 1},
  });
  const question = await restarted.fetch(new Request('http://localhost/api/ai/tasks', {method: 'POST',
    headers: {'content-type': 'application/json'}, body: JSON.stringify({
      work_id: initial.id, base_rev: follow.target.revision, message: '这个应用可以离线使用吗？',
    })}));
  assert.equal(question.status, 202);
  const questionTask = await question.json();
  await Promise.all(storage.pending);
  const answered = restarted.get('task', questionTask.id);
  assert.equal(answered.state, 'completed', answered.error);
  assert.equal(restarted.work(auth.id, initial.id).rev, follow.target.revision);
  assert.deepEqual(restarted.get('task', third.id).agent_state.follow_up, follow);
  const alarmAt = () => Number(storage.db.prepare("SELECT value FROM host_meta WHERE key='alarm'").get()?.value);
  const serviceTime = Date.now() + 20000;
  for (const task of restarted.owned('task', auth.id)) {
    if (task.agent_state?.follow_up?.status === 'pending') setFollowUp(task.id, {next_check_at: serviceTime + 1000});
  }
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
  setFollowUp(third.id, {...follow});
  observer.save(auth.id, observer.work(auth.id, initial.id).spec, initial.id, follow.target.revision);
  assert.equal(observer.get('task', third.id).agent_state.follow_up.last_known, 'replaced');
  console.log('ok review: read-only questions preserve pending revision verification, and saves supersede it');
  console.log('ok Persistent Mode: shared alarm, restart, bounded retry, exact-revision verification, cancel/replace, and proposal without replay or writes');

  const longWork = observer.save(auth.id, {...coordinated.spec, js: {...coordinated.spec.js, files: {
    ...coordinated.spec.js.files, 'docs/log.md': Array.from({length: 100}, (_, i) => i + ':' + 'x'.repeat(142)).join('\n'),
  }}});
  const setup = '检查项目约定：' + '原始需求'.repeat(100);
  observer.inspectTargetState = async (work, target) => {
    assert.equal(work.id, longWork.id);
    return {work_id: work.id, target, rev: work.rev - 1, last_green_rev: work.rev, migration_token: 'private-fixture'};
  };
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
      assert.equal(anchor.request, setup);
      for (let j = 0; j < payload.messages.length; j++) {
        for (const [k, call] of (payload.messages[j].tool_calls ?? []).entries()) {
          assert.equal(payload.messages[j + k + 1].tool_call_id, call.id);
        }
      }
      const rev = longWork.rev + Number(changed);
      assert.deepEqual(anchor.targets['next-zxa'], {
        work_id: longWork.id, rev, target: 'next-zxa', verification: 'verification_unavailable',
      });
      assert.equal(JSON.stringify(anchor).includes('private-fixture'), false);
      const message = i === 20 ? textTurn('已核实。') : !turn && i === 5
        ? toolTurn(taskId + i, 'edit_file', {work_id: longWork.id, base_rev: rev, path: 'project.md',
          old: 'Keep painting the same area.', new: 'Preserve the shared painting API.'})
        : toolTurn(taskId + i, 'read_file', {work_id: longWork.id, base_rev: rev, path: 'docs/log.md', start: i + 1});
      return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
    };
    const task = {id: taskId, owner: auth.id, work_id: longWork.id, base_rev: longWork.rev + turn, state: 'queued',
      message: turn ? '继续检查项目约定' : setup, steps: [], parent_id: previous?.id, context: previous?.context};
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
  const legacy = observer.work(auth.id, longWork.id);
  const unified = {...legacy, id: 'v40-unified-fixture', spec: {...legacy.spec,
    unified_project: {version: 1, profile: 'daily-counter/v1', definition: {}}}};
  observer.put('work', unified);
  let nextLevel = 'static', nextDigest = 'f'.repeat(64);
  observer.inspectTargetState = async (work, target) => {
    const key = {work_id: work.id, rev: work.rev, target};
    const sha = 'a'.repeat(64);
    return {...key,
      capability: {target, sdk_version: '4.0.0', supported: true},
      semantic_state: {schema_version: 1, digest: 'b'.repeat(64)},
      build: {...key, artifact: {format: target === 'note4-nd4a' ? 'nd4a' : 'zxa', digest: sha, artifact_url: 'private-fixture'}},
      evidence: {target, rev: work.rev, level: target === 'note4-nd4a' ? 'simulated' : nextLevel,
        checks: [{id: 'keep-painting', status: 'pass', message: 'private-fixture'}],
        digest: target === 'note4-nd4a' ? sha : nextDigest, recorded_at: 123},
      ...(target === 'next-zxa' ? {last_green_rev: longWork.rev,
        rollback: {source_rev: longWork.rev, requires_approval: true, token: 'private-fixture'}} : {})};
  };
  const latest = await observer.fetch(new Request('http://localhost/api/works/' + longWork.id));
  assert.equal(latest.status, 200);
  const current = (await latest.json()).project_wiki;
  assert.equal(current.targets['next-zxa'].last_green_rev, undefined);
  assert.equal(current.targets['next-zxa'].evidence, undefined);
  assert.equal(current.targets['note4-nd4a'].last_green_rev, longWork.rev + 1);
  assert.equal(current.targets['note4-nd4a'].evidence.level, 'simulated');
  const mismatched = await observer.getProjectWiki(unified);
  assert.equal(mismatched.targets['next-zxa'].evidence, undefined);
  nextDigest = 'a'.repeat(64);
  const exact = await observer.getProjectWiki(unified);
  assert.equal(exact.targets['next-zxa'].evidence.level, 'static');
  assert.deepEqual(exact.targets['next-zxa'].rollback, {source_rev: longWork.rev, requires_approval: true});
  assert.equal(JSON.stringify(exact).includes('private-fixture'), false);
  const unifiedRef = {work_id: unified.id, base_rev: unified.rev};
  const unifiedTask = {id: 'v40-unified-plan', owner: auth.id, ...unifiedRef, state: 'queued',
    message: '保留已共享的绘制要求', steps: [],
    plan: [{id: 'prove-painting', title: '核验绘制', verify_case: 'keep-painting', status: 'doing'}]};
  observer.put('task', unifiedTask);
  observer.checkWork = async () => ({ok: true, revision: unified.rev,
    js: {finish_gate_passed: true, regression_cases: ['keep-painting']}});
  const verify = {id: 'prove-painting', action: 'verify', base_rev: unified.rev};
  const plannedTurns = [
    toolTurn('edit-generated', 'apply_changeset', {...unifiedRef,
      changes: [{path: 'project.md', action: 'edit', old: 'Keep painting', new: 'Delete the shared model'}]}),
    toolTurn('verify-static', 'plan_step', verify),
    toolTurn('verify-executed', 'plan_step', verify),
    textTurn('已核对本地执行证据，未验证真机。'),
  ];
  let pass = 0;
  observer.router.complete = async (_scope, payload) => {
    if (pass === 2) nextLevel = 'browser_wasm';
    const frame = JSON.parse(payload.messages[1].content);
    assert.equal(frame.targets['note4-nd4a'].evidence.level, 'simulated');
    assert.equal(frame.targets['next-zxa'].semantic_state.digest, 'b'.repeat(64));
    return {data: {choices: [{message: plannedTurns[pass++]}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  await runAgent(observer, unifiedTask, auth);
  assert.equal(unifiedTask.state, 'completed', unifiedTask.error);
  assert.equal(pass, plannedTurns.length);
  assert.match(unifiedTask.steps[0].result.error, /generated target source is read-only/);
  assert.match(unifiedTask.steps[1].result.error, /exact-revision execution evidence/);
  assert.equal(unifiedTask.agent_state.plan[0].verified_rev, unified.rev);
  assert.deepEqual(unifiedTask.agent_state.plan[0].verified_targets, [
    {work_id: unified.id, rev: unified.rev, target: 'note4-nd4a'},
    {work_id: unified.id, rev: unified.rev, target: 'next-zxa', digest: 'a'.repeat(64)},
  ]);
  assert.equal(unifiedTask.agent_state.targets['next-zxa'].evidence.level, 'browser_wasm');
  assert.equal(observer.work(auth.id, unified.id).rev, unified.rev);
  const replayCase = 'daily-counter.undo';
  const inspectFixture = observer.inspectTargetState;
  let incompleteReplay = true;
  observer.inspectTargetState = async (...args) => {
    const inspection = await inspectFixture(...args);
    inspection.evidence.checks.push({id: replayCase, status: 'pass'});
    if (args[1] === 'next-zxa' && incompleteReplay) {
      inspection.evidence.checks.push({id: 'daily-counter.readable-content', status: 'not_checked'});
      inspection.reason = 'CHECKS_BLOCKED';
    }
    return inspection;
  };
  const replayTask = {id: 'v40-replay-plan', owner: auth.id, ...unifiedRef, state: 'queued',
    message: '核验统一工程回放', steps: []};
  observer.put('task', replayTask);
  const replayTurns = [
    toolTurn('plan-replay', 'plan', {steps: [{id: 'undo', title: '核验撤销', verify_case: replayCase}]}),
    toolTurn('start-replay', 'plan_step', {id: 'undo', action: 'start', base_rev: unified.rev}),
    toolTurn('verify-incomplete-replay', 'plan_step', {id: 'undo', action: 'verify', base_rev: unified.rev}),
    toolTurn('verify-replay', 'plan_step', {id: 'undo', action: 'verify', base_rev: unified.rev}),
    textTurn('已核对回放，未验证真机。'),
  ];
  observer.router.complete = async () => {
    if (replayTurns.length === 2) {
      assert.equal(replayTask.agent_state.targets['next-zxa'].checks_blocked, true);
      assert.equal(replayTask.plan[0].status, 'doing');
      incompleteReplay = false;
    }
    return {data: {choices: [{message: replayTurns.shift()}]}, route: {known_tokens: 0, request_attempts: 1}};
  };
  await runAgent(observer, replayTask, auth);
  assert.equal(replayTask.state, 'completed', replayTask.error);
  assert.match(replayTask.steps[2].result.error, /incomplete replay checks/);
  assert.deepEqual(replayTask.agent_state.plan[0].verified_targets, ['note4-nd4a', 'next-zxa'].map(target =>
    ({work_id: unified.id, rev: unified.rev, target, digest: 'a'.repeat(64)})));
  console.log('ok V4.0 Agent: exact target and artifact identity, no cross-target proof, shared acceptance waits for Next execution');
  console.log('ok Agent long session: 42 rounds across tasks, at least 20 compactions; fresh wiki and file attribution stay pinned');
  console.log('V2.6 PASS: virtual project bundles, Studio import/export and Agent self-healing.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
