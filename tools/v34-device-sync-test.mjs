import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {LocalPublishTarget, verifyPublishArtifact} from '../web/device-transfer.js';
import {Note4USB} from '../web/usb.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note4-v34-'));
const storage = createStorage(':memory:');
try {
  const outfile = join(temp, 'device.mjs');
  await build({
    stdin: {contents: "export {Platform} from './server/src/index.ts'; export {defaults} from './server/src/compiler.ts';", resolveDir: root},
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'},
  });
  const {Platform, defaults} = await import(pathToFileURL(outfile));
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const call = (path, body, token, extra = {}) => platform.fetch(new Request('http://localhost/api' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {...(body === undefined ? {} : {'Content-Type': 'application/json'}),
      ...(token ? {Authorization: 'Bearer dev-device:' + token} : {}), ...extra},
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const json = async (promise, status = 200) => {
    const r = await promise, payload = await r.json();
    assert.equal(r.status, status, JSON.stringify(payload));
    return payload;
  };
  const pair = async (id, simulated, transport) => {
    const hello = await json(call('/device/hello', {boot_id: id + '-boot', simulated, simulated_transport: transport,
      capabilities: ['motion4', 'v34-atomic-publish', 'v34-state-sync']}, id));
    await json(call('/devices/claim', {code: hello.pair_code}));
    return '/devices/' + id;
  };
  const wifi = await pair('wifi-fixture', true, 'wifi');
  const usb = await pair('usb-fixture', true, 'usb');
  const older = await pair('old-fixture', false);
  const list = await json(call('/devices'));
  assert.equal(list.devices.find(x => x.id === 'old-fixture').device_sync.wifi.publish.supported, false);
  assert.equal(list.devices.find(x => x.id === 'wifi-fixture').device_sync.wifi.publish.resumable, true);
  assert.equal(list.devices.find(x => x.id === 'usb-fixture').device_sync.usb.publish.resumable, false);

  const base = defaults('js');
  let work = platform.save('dev-user', {...base, js: {...base.js,
    source: 'function on_start(){ui.clear(15);ui.rect(10,10,60,30,0);ui.present();}function on_key(){on_start();}',
  }});
  const target = (transport = 'wifi', rev = work.rev) => ({work_id: work.id, rev, transport});
  const makeGreen = w => platform.recordProjectGate('dev-user', w.id, w.rev, null, 'green', 'fixture', 'test');
  const request = (transport, rev) => ({...target(transport, rev), request_id: crypto.randomUUID()});
  const bad = await json(call(wifi + '/publish', request()), 409);
  assert.equal(bad.code, 'PREFLIGHT_BLOCKED');
  assert.equal(bad.preflight.diagnostics.find(x => x.check === 'green').status, 'blocked');
  assert.equal(platform.all('build').length, 0);
  await makeGreen(work);
  assert.equal((await json(call(older + '/publish', request()), 409)).code, 'UNSUPPORTED');
  const green = await json(call(wifi + '/publish/preflight', target()));
  assert.equal(green.ok, true);
  assert.equal(green.artifact.sdk_abi, 3);
  assert.ok(green.artifact.byte_length <= green.artifact.max_bytes);
  const unregistered = platform.save('dev-user', {...work.spec, js: {...work.spec.js, conn_mode: 'public',
    source: work.spec.js.source.replace('ui.present();', "net.request({key:'data',url:'https://fixture.invalid/data',method:'GET'});ui.present();"),
  }});
  await makeGreen(unregistered);
  const denied = await json(call(wifi + '/publish/preflight', {...target(), work_id: unregistered.id}));
  assert.equal(denied.diagnostics.find(x => x.check === 'adapter').code, 'API_UNREGISTERED');
  assert.equal(platform.all('build').length, 0);
  const firstRequest = request();
  const launch = await Promise.all([call(wifi + '/publish', firstRequest), call(wifi + '/publish', firstRequest)]);
  assert.deepEqual(launch.map(r => r.status).sort(), [200, 201]);
  const first = await launch[0].json();
  assert.equal(first.stage, 'queued');
  assert.equal((await json(call(usb + '/publish', {...firstRequest, transport: 'usb'}), 409)).code, 'IDEMPOTENCY_CONFLICT');
  const snapshot = p => json(call(wifi + '/publish/' + p.publish_id));
  const getCommand = async () => (await json(call('/device/next', undefined, 'wifi-fixture'))).command;
  const emit = (command, state, fields = {}) => json(call('/device/receipts', {
    command_id: command.command_id, build_id: command.build_id, run_id: command.run_id,
    state, boot_id: 'wifi-fixture-boot', ...fields,
  }, 'wifi-fixture'));

  let persisted = {};
  const reopen = () => new LocalPublishTarget(() => structuredClone(persisted), next => { persisted = structuredClone(next); });
  const handoff = async (publish, interrupt) => {
    const cmd = await getCommand();
    assert.deepEqual(cmd.publish_manifest, publish.manifest);
    const manifest = publish.manifest, total = manifest.byte_length, split = Math.floor(total / 2);
    let device = reopen();
    assert.deepEqual(device.begin(cmd.command_id, manifest, true), {offset: 0, installed: false});
    const firstResponse = await call('/builds/' + cmd.build_id + '/artifact', undefined, 'wifi-fixture', {Range: 'bytes=0-' + (split - 1)});
    assert.equal(firstResponse.status, 206);
    const part = new Uint8Array(await firstResponse.arrayBuffer());
    assert.equal(device.chunk(cmd.command_id, 0, part), split);
    assert.equal(device.chunk(cmd.command_id, 0, part), split);
    await emit(cmd, 'downloading', {received_bytes: split});
    assert.deepEqual((await snapshot(publish)).transfer, {received_bytes: split, total_bytes: total, resumable: true});
    if (interrupt) assert.equal(persisted.active.commandId, first.command_id);
    device = reopen();
    assert.deepEqual(device.begin(cmd.command_id, manifest, true), {offset: split, installed: false});
    const remainder = await call('/builds/' + cmd.build_id + '/artifact', undefined, 'wifi-fixture', {Range: 'bytes=' + split + '-'});
    assert.equal(remainder.headers.get('Content-Range'), `bytes ${split}-${total - 1}/${total}`);
    device.chunk(cmd.command_id, split, new Uint8Array(await remainder.arrayBuffer()));
    assert.equal((await emit(cmd, 'staged', {sha256: '0'.repeat(64)})).late, true);
    assert.equal((await snapshot(publish)).stage, 'transferring');
    await reopen().verify(cmd.command_id);
    await emit(cmd, 'staged', {sha256: manifest.sha256});
    assert.equal((await snapshot(publish)).stage, 'written');
    if (interrupt) assert.equal(persisted.active.commandId, first.command_id);
    await reopen().commit(cmd.command_id);
    assert.equal((await reopen().commit(cmd.command_id)).commandId, cmd.command_id);
    await emit(cmd, 'running', {sha256: manifest.sha256});
    assert.equal((await snapshot(publish)).stage, 'running');
  };
  await handoff(first, false);
  work = platform.save('dev-user', {...work.spec, title: 'Revised'}, work.id, work.rev);
  assert.equal((await json(call(wifi + '/publish', request()), 409)).code, 'PREFLIGHT_BLOCKED');
  assert.equal((await json(call(wifi + '/publish', request('wifi', 1)), 409)).code, 'REVISION_CONFLICT');
  assert.equal((await json(call(wifi + '/publish', firstRequest))).publish_id, first.publish_id);
  await makeGreen(work);
  const second = await json(call(wifi + '/publish', request()), 201);
  await handoff(second, true);
  assert.equal(persisted.previous.commandId, first.command_id);
  await assert.rejects(verifyPublishArtifact({...second.manifest, package_abi: 99}, persisted.active.bytes), /identity or ABI/);
  const corrupted = persisted.active.bytes.slice();
  corrupted[corrupted.length - 1] ^= 1;
  await assert.rejects(verifyPublishArtifact(second.manifest, corrupted), /digest/);
  console.log('ok Wi-Fi: exact green, idempotent build and install, verified receipts, Range resume and atomic offline bundle activation');

  const serial = await json(call(usb + '/publish', request('usb')), 201);
  const serialBytes = new Uint8Array(await (await call(serial.artifact_url.slice(4))).arrayBuffer());
  const browserUsb = new Note4USB();
  await assert.rejects(browserUsb.upload(serialBytes, {manifest: serial.manifest, buildId: serial.manifest.build_id,
    deviceId: 'usb-fixture', commandId: serial.command_id}), /USB设备身份不匹配/);
  const usbEvidence = (state, sha256) => ({device_id: 'usb-fixture', command_id: serial.command_id,
    status: {build_id: serial.manifest.build_id, run_id: serial.command_id, state, sha256}});
  assert.equal((await json(call('/usb/observed', usbEvidence('running', 'bad')), 409)).code, 'RECEIPT_MISMATCH');
  const targetUsb = reopen();
  targetUsb.begin(serial.command_id, serial.manifest, false);
  targetUsb.chunk(serial.command_id, 0, serialBytes.subarray(0, 16));
  assert.equal(reopen().begin(serial.command_id, serial.manifest, false).offset, 0);
  reopen().chunk(serial.command_id, 0, serialBytes);
  await reopen().commit(serial.command_id);
  await json(call('/usb/observed', usbEvidence('running', serial.manifest.sha256)));
  assert.equal((await json(call(usb + '/publish/' + serial.publish_id))).stage, 'running');
  console.log('ok USB: explicit simulated capability, matching port/device guard, restart from zero and digest-bound receipt');

  const syncPath = wifi + '/sync';
  const workQuery = '?work_id=' + work.id;
  const transportQuery = '&transport=wifi';
  const readSync = () => json(call(syncPath + workQuery + transportQuery));
  const state = count => ({schema: 'counter-v1', values: {count}});
  const publish_id = second.publish_id;
  const studio = count => call(syncPath + '/state' + transportQuery.replace('&', '?'), {work_id: work.id, publish_id, state: state(count)});
  const device = (count, state_seq, extra = {}) => call('/device/state-sync', {
    work_id: work.id, publish_id, state: state(count), state_seq, boot_id: 'wifi-fixture-boot', ...extra,
  }, 'wifi-fixture');
  assert.equal((await readSync()).reason, 'NO_DEVICE_SNAPSHOT');
  await json(studio(1));
  await json(device(1), 400);
  await json(device(1, 1));
  assert.equal((await readSync()).status, 'in_sync');
  await json(studio(2));
  const observedStudio = await readSync();
  assert.equal(observedStudio.status, 'studio_ahead');
  await json(device(3, 2));
  const conflict = await readSync();
  await json(device(3, 3));
  await json(device(3, 3));
  assert.equal((await json(device(1, 1), 409)).code, 'SYNC_STALE');
  assert.equal((await json(device(4, 3), 409)).code, 'SYNC_STALE');
  assert.deepEqual(await readSync(), conflict);
  console.log('ok state ordering: older and conflicting device reports cannot replace the newer snapshot or its token');
  assert.deepEqual(conflict.allowed_actions, ['push', 'pull']);
  assert.equal(conflict.status, 'conflict');
  const resolve = (action, sync_token) => ({work_id: work.id, transport: 'wifi', action, sync_token, request_id: crypto.randomUUID()});
  const stale = await json(call(syncPath, resolve('pull', observedStudio.sync_token)), 409);
  assert.equal(stale.code, 'SYNC_STALE');
  assert.equal(stale.snapshot.sync_token, conflict.sync_token);
  const push = resolve('push', conflict.sync_token);
  const pending = await json(call(syncPath, push), 202);
  assert.equal(pending.base.state_sha256, conflict.base.state_sha256);
  assert.equal((await json(call(syncPath, push), 202)).pending.request_id, push.request_id);
  const transfer = (await json(call('/device/state-sync' + workQuery, undefined, 'wifi-fixture'))).pending;
  assert.equal(transfer.expected.state_sha256, conflict.device.state_sha256);
  assert.deepEqual(transfer.state, state(2));
  const wifiArtifact = persisted.previous;
  persisted = {active: wifiArtifact, sync: {head: conflict.device, state: state(3)}};
  await assert.rejects(reopen().applySync({...transfer, expected: conflict.studio}, wifiArtifact.bytes), /head changed/);
  await assert.rejects(reopen().applySync({...transfer, state: state(999)}, wifiArtifact.bytes), /state digest/);
  const applied = await reopen().applySync(transfer, wifiArtifact.bytes);
  assert.equal(persisted.active.commandId, second.command_id);
  assert.deepEqual(await reopen().applySync(transfer, wifiArtifact.bytes), applied);
  assert.equal((await json(device(3, 4, {ack_request_id: push.request_id}), 409)).code, 'SYNC_STALE');
  await json(device(applied.values.count, 4, {ack_request_id: push.request_id}));
  await json(device(2, 4, {ack_request_id: push.request_id}));
  assert.equal((await readSync()).status, 'in_sync');
  await json(device(4, 5));
  assert.equal((await json(device(2, 4), 409)).code, 'SYNC_STALE');
  const current = await readSync();
  const pull = resolve('pull', current.sync_token);
  assert.equal((await json(call(syncPath, pull))).status, 'in_sync');
  assert.equal((await json(call(syncPath, {...pull, action: 'push'}), 409)).code, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual((await json(call(syncPath + '/state' + workQuery + transportQuery))).state, state(4));
  assert.equal(platform.work('dev-user', work.id).rev, work.rev);
  const usbSync = usb + '/sync';
  const usbState = count => ({work_id: work.id, publish_id: serial.publish_id, state: state(count)});
  await json(call(usbSync + '/state?transport=usb', usbState(1)));
  await json(call(usbSync + '/usb', {...usbState(1), state_seq: 1}));
  await json(call(usbSync + '/usb', {...usbState(1), state_seq: 2, state: {schema: 'counter-v1', values: {api_key: 'fixture'}}}), 400);
  await json(call(usbSync + '/usb', {...usbState(2), state_seq: 2}));
  assert.equal((await json(call(usbSync + '/usb', {...usbState(1), state_seq: 1}), 409)).code, 'SYNC_STALE');
  const usbAhead = await json(call(usbSync + workQuery + '&transport=usb'));
  assert.equal(usbAhead.status, 'device_ahead');
  assert.equal((await json(call(usbSync, {...resolve('pull', usbAhead.sync_token), transport: 'usb'}))).status, 'in_sync');
  assert.deepEqual((await json(call(usbSync + '/state' + workQuery + '&transport=usb'))).state, state(2));
  console.log('ok two-way app-state sync: exact conflicts, stale and replay protection, acknowledged push and draft-preserving pull');

  const installLocal = async (pub, bytes) => {
    const local = reopen();
    local.begin(pub.command_id, pub.manifest, false);
    local.chunk(pub.command_id, 0, bytes);
    await local.commit(pub.command_id);
  };
  const savedSync = structuredClone(persisted.sync);
  const updated = platform.save('dev-user', {...work.spec, title: 'After sync'}, work.id, work.rev);
  await makeGreen(updated);
  const update = await json(call(wifi + '/publish', request('wifi', updated.rev)), 201);
  await installLocal(update, new Uint8Array(await (await call(update.artifact_url.slice(4))).arrayBuffer()));
  assert.equal(persisted.active.manifest.rev, updated.rev);
  assert.deepEqual(persisted.sync, savedSync);
  assert.deepEqual(persisted.sync.state, state(2));
  const other = platform.save('dev-user', {...work.spec, title: 'Another work'});
  await makeGreen(other);
  const replacement = await json(call(wifi + '/publish', {...request('wifi', other.rev), work_id: other.id}), 201);
  await installLocal(replacement, new Uint8Array(await (await call(replacement.artifact_url.slice(4))).arrayBuffer()));
  assert.equal(persisted.active.manifest.work_id, other.id);
  assert.equal(persisted.sync, undefined, 'data from one app must not become another app’s sync state');
  console.log('ok simulator install: preserves synced app data across revisions without carrying it into another work');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
