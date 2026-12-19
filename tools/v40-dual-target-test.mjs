import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {decode} from '../server/node_modules/fast-png/lib/index.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {prepareSdkProject} from './m3-run-host.mjs';
import waterV1 from '../shared/unified-app/water-tracker-v1.json' with {type: 'json'};
import waterV2 from '../shared/unified-app/water-tracker-v2.json' with {type: 'json'};

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note4-v40-'));
const storage = createStorage(':memory:');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const packageFixture = new TextEncoder().encode('fixture: pinned verifier boundary, not a real ZXA');
const pkgSha = hash(packageFixture);
const elfSha = hash('fixture ELF metadata');
const wasmSha = hash('fixture Wasm metadata');
const packed = new Uint8Array(120 * 800).fill(0b00011011);
let available = false, wrongReplayDigest = false;
let failedCase = false, oldReplay = false;
let generatorRevision = hash('fixture generator v1');
const checkIds = ['daily-counter.cold-start', 'daily-counter.increment', 'daily-counter.undo',
  'daily-counter.readable-content', 'daily-counter.visible-count-change'];

try {
  const outfile = join(temp, 'platform.mjs');
  await build({
    stdin: {contents: "export {Platform} from './server/src/index.ts'; export {compile, defaults} from './server/src/compiler.ts'; export {nextPins, inspectTargetState} from './server/src/target-state.ts'; export {note4TargetFrame} from './server/src/vm-check.ts';", resolveDir: root},
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'},
  });
  const {Platform, compile, defaults, nextPins, inspectTargetState, note4TargetFrame} = await import(pathToFileURL(outfile));
  const upgraded = createStorage(':memory:');
  try {
    const {db, ctx} = upgraded;
    new Platform(ctx, {DEV_MODE: 'true'});
    const triggers = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN ('usage_insert','usage_update','usage_delete')").all();
    assert.equal(triggers.length, 3);
    for (const {name, sql} of triggers) db.exec('DROP TRIGGER ' + name + '; ' + sql.replaceAll(",'target_artifact'", ''));
    const put = db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(type,id) DO UPDATE SET data=excluded.data');
    const size = owner => db.prepare('SELECT artifact_bytes FROM storage_usage WHERE owner=?').get(owner)?.artifact_bytes;
    put.run('build', 'legacy', JSON.stringify({owner: 'alice', byte_length: 40}));
    put.run('target_artifact', 'prior', JSON.stringify({owner: 'alice', byte_length: 60}));
    assert.equal(size('alice'), 40);
    new Platform(ctx, {DEV_MODE: 'true'});
    assert.equal(size('alice'), 100);
    new Platform(ctx, {DEV_MODE: 'true'});
    assert.equal(size('alice'), 100);
    put.run('target_artifact', 'new', JSON.stringify({owner: 'alice', byte_length: 20}));
    assert.equal(size('alice'), 120);
    put.run('target_artifact', 'new', JSON.stringify({owner: 'bob', byte_length: 70}));
    assert.equal(size('alice'), 100);
    assert.equal(size('bob'), 70);
    db.prepare("DELETE FROM records WHERE type='target_artifact' AND id='new'").run();
    assert.equal(size('bob'), 0);
  } finally { upgraded.close(); }
  const binding = {async fetch(request) {
    if (!available) return new Response(null, {status: 503});
    switch (new URL(request.url).pathname) {
      case '/capabilities':
        return Response.json({supported: true, sdk_version: '0.5.1', toolchain: nextPins, generator_revision: generatorRevision});
      case '/build': {
        const body = await request.json();
        assert.equal(body.target, 'next-zxa');
        assert.equal(body.generator_revision, generatorRevision);
        assert.equal(body.definition.id, waterV1.id);
        return new Response(packageFixture, {headers: {'x-source-sha256': body.source_digest, 'x-generator-revision': generatorRevision}});
      }
      case '/verify': {
        if (hash(new Uint8Array(await request.arrayBuffer())) !== pkgSha) return new Response(null, {status: 400});
        return Response.json({package_abi: 'note-app-4', digest: pkgSha, elf_sha256: elfSha, wasm_sha256: wasmSha});
      }
      case '/replay': {
        assert.equal(hash(new Uint8Array(await request.arrayBuffer())), pkgSha);
        return new Response(packed, {headers: {'x-package-sha256': wrongReplayDigest ? elfSha : pkgSha, 'x-wasm-sha256': wasmSha,
          'x-replay-checks': JSON.stringify(checkIds.slice(0, oldReplay ? 3 : undefined)
            .map(id => ({id, status: failedCase && id === checkIds.at(-1) ? 'fail' : 'pass'})))}});
      }
      default: throw Error('Unexpected private binding call');
    }
  }};
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true', NEXT_TARGET: binding});
  const call = (path, body, method = body === undefined ? 'GET' : 'POST', headers = {}) =>
    platform.fetch(new Request('http://localhost/api' + path, {method, headers,
      ...(body === undefined ? {} : {body: body instanceof Uint8Array ? body : JSON.stringify(body)})}));
  const json = async (promise, status = 200) => {
    const response = await promise, data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data).slice(0, 400));
    return data;
  };
  const legacy = 'note4-nd4a', next = 'next-zxa';
  assert.equal((await json(call('/capabilities'))).v40.targets.find(x => x.target === next).reason, 'TOOLCHAIN_UNAVAILABLE');
  const {dual_target_starters: [starter]} = await json(call('/benchmarks'));
  assert.equal(starter.id, 'water-tracker-dual');
  assert.deepEqual(starter.unified_project.definition, waterV1);
  assert.deepEqual(await json(call('/benchmarks/' + starter.id)), starter);
  assert.deepEqual(Object.keys(starter).sort(), ['id', 'title', 'unified_project']);
  const initial = await json(call('/works', {kind: 'js'}), 201);
  const rootPath = '/works/' + initial.id;
  const targetPath = (target, suffix = '') => rootPath + '/targets/' + target + suffix;
  const preflight = (target, rev) => json(call(targetPath(target, '/build/preflight'), {rev}));
  const legacyOnly = await preflight(next, initial.rev);
  assert.equal(legacyOnly.reason, 'WORK_TARGET_UNAVAILABLE');
  assert.equal(legacyOnly.build_token, undefined);
  const spec = {...initial.spec, unified_project: starter.unified_project};
  const patch = (spec, base_rev, confirm_unified) => call(rootPath, {spec, base_rev, confirm_unified}, 'PATCH');
  assert.equal((await json(patch(spec, initial.rev), 409)).code, 'UNIFIED_CONFIRM_REQUIRED');
  const unified = await json(patch(spec, initial.rev, true));
  const {rev} = unified;
  assert.equal(rev, initial.rev + 1);
  assert.notEqual(unified.spec.js.source, initial.spec.js.source);
  assert.equal(unified.spec.js.app_id, initial.spec.js.app_id);
  const withoutText = {...unified.spec, js: {...unified.spec.js,
    source: 'function omitText(){}\n' + unified.spec.js.source.replaceAll('ui.text(', 'omitText(')
      .replace('drawNumber(10, 58,', 'omitText(10, 58,')}};
  const noGlyphs = await note4TargetFrame(compile(withoutText, 'blocking-visual-test').bytes.buffer, starter.unified_project.definition);
  assert.deepEqual(noGlyphs.checks, checkIds.map((id, i) => ({id, status: i < 3 ? 'pass' : 'fail'})));
  const emptyCups = {...unified.spec, js: {...unified.spec.js,
    source: unified.spec.js.source.replace('drawCups(screen.count, screen.target)', 'drawCups(0, screen.target)')}};
  const noFill = await note4TargetFrame(compile(emptyCups, 'blocking-cup-test').bytes.buffer, starter.unified_project.definition);
  assert.deepEqual(noFill.checks, checkIds.map((id, i) => ({id, status: i < 4 ? 'pass' : 'fail'})));
  for (const goal of [49, 999]) {
    const definition = structuredClone(waterV1);
    Object.assign(definition.params.dailyTarget, {default: goal, max: goal});
    const large = await json(call('/works', {spec: {...spec, unified_project: {...starter.unified_project, definition}}}), 201);
    const result = await note4TargetFrame(compile(large.spec, 'large-cup-test').bytes.buffer, definition);
    assert.deepEqual(result.checks, checkIds.map(id => ({id, status: 'pass'})));
    const unchanged = {...large.spec, js: {...large.spec.js,
      source: large.spec.js.source.replace('drawCups(screen.count, screen.target)', 'drawCups(0, screen.target)')}};
    const empty = await note4TargetFrame(compile(unchanged, 'empty-large-cup-test').bytes.buffer, definition);
    assert.equal(empty.checks.at(-1).status, 'fail', 'a still-empty cup must fail at goal ' + goal);
  }
  const touching = {...unified.spec, js: {...unified.spec.js,
    source: unified.spec.js.source.replace('drawCups(screen.count, screen.target);',
      'drawCups(screen.count, screen.target); ui.rect(10, 126, 1, 4, 0);')}};
  const noGap = await note4TargetFrame(compile(touching, 'blocking-gap-test').bytes.buffer, starter.unified_project.definition);
  assert.deepEqual(noGap.checks, checkIds.map((id, i) => ({id, status: i === 3 ? 'fail' : 'pass'})));
  const noMargin = {...unified.spec, js: {...unified.spec.js,
    source: unified.spec.js.source.replace('ui.present();', 'ui.rect(10, 299, 1, 1, 0); ui.present();')}};
  const bottomInk = await note4TargetFrame(compile(noMargin, 'blocking-margin-test').bytes.buffer, starter.unified_project.definition);
  assert.deepEqual(bottomInk.checks, checkIds.map((id, i) => ({id, status: i === 3 ? 'fail' : 'pass'})));
  assert.deepEqual((await json(call(rootPath))).spec.unified_project, starter.unified_project);
  assert.equal((await json(patch(initial.spec, rev), 400)).code, 'INVALID_REQUEST');
  assert.equal((await json(patch({...unified.spec, js: {...unified.spec.js, source: 'not generated'}}, rev), 400)).code, 'INVALID_REQUEST');
  for (const profile of ['game/v1', 'cockpit/v1']) {
    const candidate = {...spec, unified_project: {...starter.unified_project, profile}};
    assert.equal((await json(call('/works', {spec: candidate}), 422)).code, 'UNSUPPORTED_PROFILE');
  }
  assert.equal((await preflight(next, rev)).build_token, undefined);
  assert.equal((await json(call('/target-imports/preview?target=' + next, packageFixture), 422)).code, 'UNSUPPORTED');
  available = true;
  const toolDiscovery = await platform.callTool('discover_capabilities', {}, {id: 'dev-user', works: null});
  assert.equal(toolDiscovery.v40.targets[1].supported, true);
  const legacyToken = (await preflight(legacy, rev)).build_token;
  const nextToken = (await preflight(next, rev)).build_token;
  const executeBuild = (target, build_token, status = 201, revToBuild = rev) =>
    json(call(targetPath(target, '/build'), {rev: revToBuild, build_token}), status);
  const wrongTarget = await executeBuild(next, legacyToken, 409);
  assert.equal(wrongTarget.code, 'BUILD_STALE');
  assert.equal(wrongTarget.snapshot.target, next);
  const oldBuild = await executeBuild(legacy, legacyToken);
  const newBuild = await executeBuild(next, nextToken);
  assert.equal((await executeBuild(next, nextToken, 409)).code, 'BUILD_STALE');
  assert.equal((await executeBuild(next, (await preflight(next, rev)).build_token, 200)).build.build_id, newBuild.build.build_id);
  assert.notEqual(oldBuild.build.build_id, newBuild.build.build_id);
  assert.equal(oldBuild.build.artifact.format, 'nd4a');
  assert.deepEqual(newBuild.build.artifact.payloads, {elf_sha256: elfSha, wasm_sha256: wasmSha});
  for (const record of [oldBuild, newBuild]) {
    const response = await call(record.build.artifact.artifact_url.slice(4));
    assert.equal(response.status, 200);
    assert.equal(hash(new Uint8Array(await response.arrayBuffer())), record.evidence.digest);
    assert.equal(record.evidence.level, 'static');
    assert.equal(record.deliverable, false);
  }
  const preview = (target, build_id, status) => json(call(targetPath(target, '/preview'), {rev, build_id}), status);
  assert.equal((await preview(next, oldBuild.build.build_id, 409)).code, 'PREVIEW_STALE');
  wrongReplayDigest = true;
  assert.equal((await preview(next, newBuild.build.build_id)).preview.reason, 'REPLAY_FAILED');
  wrongReplayDigest = false;
  failedCase = true;
  const failure = await preview(next, newBuild.build.build_id);
  assert.equal(failure.reason, 'CHECKS_BLOCKED');
  assert.deepEqual(failure.evidence.checks.at(-1), {id: checkIds.at(-1), status: 'fail'});
  failedCase = false;
  oldReplay = true;
  const oldEvidence = await preview(next, newBuild.build.build_id);
  assert.equal(oldEvidence.reason, 'CHECKS_BLOCKED');
  assert.deepEqual(oldEvidence.evidence.checks.slice(-2), checkIds.slice(-2).map(id => ({id, status: 'not_checked'})));
  oldReplay = false;
  assert.equal((await preview(next, newBuild.build.build_id)).reason, 'NO_NATIVE_EVIDENCE');
  for (const [target, record, renderer, level, width, height] of [
    [legacy, oldBuild, 'note4_vm', 'simulated', 400, 300], [next, newBuild, 'next_browser_wasm', 'browser_wasm', 480, 800]
  ]) {
    const result = await preview(target, record.build.build_id);
    assert.equal(result.preview.renderer, renderer, JSON.stringify(result.preview).slice(0, 160));
    const png = decode(Buffer.from(result.preview.image.split(',')[1], 'base64'));
    assert.deepEqual([png.width, png.height], [width, height]);
    if (target === next) assert.deepEqual([...png.data.slice(0, 4)], [0, 85, 170, 255]);
    assert.equal(result.evidence.level, level);
    assert.equal(result.evidence.digest, record.evidence.digest);
    const inspection = await inspectTargetState(platform.work('dev-user', initial.id), target);
    assert.equal(inspection.evidence.level, level);
    assert.deepEqual(inspection.evidence.checks.filter(c => c.id.startsWith('daily-counter.')),
      checkIds.map(id => ({id, status: 'pass'})));
    const detached = platform.inspectTargetState;
    assert.deepEqual(await detached({id: unified.id, rev, spec: unified.spec}, target), inspection);
    assert.equal(inspection.deliverable, false);
    assert.equal(inspection.last_green_rev, undefined);
  }
  const oldGeneratorToken = (await preflight(next, rev)).build_token;
  generatorRevision = hash('fixture generator v2');
  const staleBuild = await preflight(next, rev);
  assert.equal(staleBuild.reason, 'BUILD_STALE');
  assert.equal(staleBuild.build, null);
  assert.equal(staleBuild.evidence, null);
  assert.equal((await preview(next, newBuild.build.build_id, 409)).code, 'PREVIEW_STALE');
  assert.equal((await executeBuild(next, oldGeneratorToken, 409)).code, 'BUILD_STALE');
  const rebuilt = await executeBuild(next, staleBuild.build_token);
  assert.notEqual(rebuilt.build.build_id, newBuild.build.build_id);
  assert.equal(rebuilt.build.source_digest, newBuild.build.source_digest);
  assert.equal(rebuilt.build.generator_revision, generatorRevision);
  assert.equal(rebuilt.evidence.level, 'static');
  assert.equal((await preview(next, rebuilt.build.build_id)).evidence.level, 'browser_wasm');
  const stale = (await preflight(next, rev)).build_token;
  const updated = await json(patch({...unified.spec, unified_project: {...starter.unified_project, definition: waterV2}}, rev));
  assert.equal((await executeBuild(next, stale, 409, updated.rev)).code, 'BUILD_STALE');
  assert.equal((await json(call(targetPath(next, '?rev=' + updated.rev)))).evidence, null);
  assert.equal((await json(call(targetPath(next, '?rev=' + rev)))).evidence.level, 'browser_wasm');
  await platform.recordProjectGate('dev-user', initial.id, updated.rev, null, 'green', 'local', 'simulated');
  assert.equal((await inspectTargetState(platform.work('dev-user', initial.id), legacy)).last_green_rev, updated.rev);
  assert.equal((await inspectTargetState(platform.work('dev-user', initial.id), next)).last_green_rev, undefined);
  console.log('ok dual target: canonical water starter, reserved profiles, target/revision tokens, digest-bound artifacts, bounded PNGs and isolated evidence');

  const hello = await json(call('/device/hello', {boot_id: 'v40', simulated: true, capabilities: ['v34-atomic-publish', 'motion4']},
    'POST', {Authorization: 'Bearer dev-device:fixture-v40'}));
  await json(call('/devices/claim', {code: hello.pair_code}));
  const publishPath = '/devices/fixture-v40/target-publish';
  const target = {work_id: initial.id, rev, target: next, transport: 'wifi', action: 'rollback'};
  const blocked = await json(call(publishPath + '/preflight', target));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.publish_token, undefined);
  assert.equal(blocked.evidence.level, 'browser_wasm');
  const rejected = await json(call(publishPath, {...target, publish_token: crypto.randomUUID(), request_id: crypto.randomUUID()}), 409);
  assert.equal(rejected.code, 'PREFLIGHT_BLOCKED');
  assert.equal(rejected.preflight.deliverable, false);
  const legacyInstall = '/devices/fixture-v40/install';
  const buildForUnified = await json(call(rootPath + '/build', {base_rev: updated.rev}), 201);
  assert.equal((await json(call(legacyInstall, {build_id: buildForUnified.build_id}), 409)).code, 'PREFLIGHT_BLOCKED');
  assert.deepEqual(platform.all('operation'), []);
  console.log('ok native gate: browser replay and simulator capability cannot enqueue rollback');

  const malformed = await json(call('/target-imports/preview?target=' + next, new Uint8Array([0, 1])), 400);
  assert.equal(malformed.code, 'INVALID_REQUEST');
  const pkgPreview = await json(call('/target-imports/preview?target=' + next, packageFixture));
  const confirm = (target, status) => json(call('/target-imports', {target, preview_token: pkgPreview.preview_token}), status);
  assert.equal((await confirm(legacy, 409)).code, 'IMPORT_STALE');
  const pkg = await confirm(next, 201);
  assert.equal(pkg.work_id, null);
  assert.equal(pkg.evidence, null);
  assert.equal((await confirm(next, 409)).code, 'IMPORT_STALE');
  assert.equal(hash(new Uint8Array(await (await call(pkg.artifact_url.slice(4))).arrayBuffer())), pkgSha);
  const zip = new Uint8Array(await (await call(rootPath + '/export')).arrayBuffer());
  const zipPreview = await json(call('/import/preview', zip));
  assert.deepEqual(zipPreview.targets, [legacy, next]);
  const copy = await json(call('/import', {preview_token: zipPreview.preview_token}), 201);
  assert.notEqual(copy.id, initial.id);
  assert.deepEqual(copy.spec.unified_project.definition, waterV2);
  assert.equal((await inspectTargetState(platform.work('dev-user', copy.id), next)).evidence, null);
  const renamedGoal = structuredClone(waterV2);
  renamedGoal.params = {goal: renamedGoal.params.dailyTarget};
  renamedGoal.stateSchema.targetParam = 'goal';
  for (const action of Object.values(renamedGoal.actions)) if (action.op === 'setParam') action.param = 'goal';
  const renamed = await json(call('/works/' + copy.id, {base_rev: copy.rev,
    spec: {...copy.spec, unified_project: {...copy.spec.unified_project, definition: renamedGoal}}}, 'PATCH'));
  for (const [variant, generated] of [['A', 'assets/water-tracker.ink'], ['B', 'src/water-bundle.inc'], ['C', 'src/water-native.inc']]) {
    const before = join(temp, variant + '-canonical'), after = join(temp, variant + '-renamed');
    prepareSdkProject(variant, waterV2, before);
    prepareSdkProject(variant, renamed.spec.unified_project.definition, after);
    assert.deepEqual(await readFile(join(after, generated)), await readFile(join(before, generated)));
  }
  const restore = (targetRev, baseRev, status) => json(call(rootPath + '/restore', {rev: targetRev, base_rev: baseRev}), status);
  await restore(rev, rev, 409);
  assert.equal((await restore(initial.rev, updated.rev, 403)).code, 'FORBIDDEN');
  const restored = await restore(rev, updated.rev, 200);
  assert.equal(restored.rev, updated.rev + 1);
  assert.deepEqual(restored.spec.unified_project.definition, waterV1);
  assert.equal(restored.spec.js.source, unified.spec.js.source);
  assert.equal(restored.spec.js.app_id, unified.spec.js.app_id);
  const restoredGreen = await restore('last_green', restored.rev, 200);
  assert.equal(restoredGreen.rev, restored.rev + 1);
  assert.deepEqual(restoredGreen.spec.unified_project.definition, waterV2);
  assert.equal(restoredGreen.last_green_rev, updated.rev);
  assert.equal(platform.get('revision_gate', initial.id + ':' + restoredGreen.rev + ':green'), undefined);
  for (const target of [legacy, next]) {
    const inspection = await json(call(targetPath(target, '?rev=' + restoredGreen.rev)));
    assert.equal(inspection.evidence, null);
    assert.equal(inspection.deliverable, false);
  }
  const standalone = await json(call('/works', {spec: defaults('js')}), 201);
  const buildForStandalone = await json(call('/works/' + standalone.id + '/build', {base_rev: standalone.rev}), 201);
  assert.equal((await json(call(legacyInstall, {build_id: buildForStandalone.build_id}), 201)).build_id, buildForStandalone.build_id);
  const oldZip = new Uint8Array(await (await call('/works/' + standalone.id + '/export')).arrayBuffer());
  assert.deepEqual((await json(call('/import/preview', oldZip))).targets, [legacy]);
  console.log('ok import: package-only confirmation binds target and bytes; unified ZIP round-trips without evidence; legacy ZIP remains NOTE4-only');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
