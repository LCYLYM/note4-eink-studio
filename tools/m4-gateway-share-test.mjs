import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {decode} from '../server/node_modules/fast-png/lib/index.js';
import {createStorage} from '../server/scripts/storage.mjs';
import definition from '../shared/unified-app/water-tracker-v1.json' with {type: 'json'};

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note-m4-'));
let storage;
try {
  const outfile = join(temp, 'm4.mjs');
  await build({
    stdin: {contents: [
      "export {Platform} from './server/src/index.ts';",
      "export {NoteNext} from './server/src/note-next.ts';",
      "export * from './server/src/note-next-voice.ts';"
    ].join('\n'), resolveDir: root},
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24',
    loader: {'.wasm': 'binary'}
  });
  const {Platform, NoteNext, DeepSeekAsrProvider, OfflineAsrProvider, requestOverhead} = await import(pathToFileURL(outfile));
  storage = createStorage(':memory:');
  storage.db.exec('CREATE TABLE next_private_share (id TEXT PRIMARY KEY, owner TEXT NOT NULL, source TEXT NOT NULL, definition TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL)');
  let time = 1_000_000;
  const origin = 'https://studio.example.test';
  const base = origin + '/api/note-next/';
  const env = {DEV_MODE: 'false', API_TOKEN: 'owner-fixture', DEVICE_TOKENS: '{"device-fixture":"unit","other-fixture":"other"}', NOTE_NEXT_SHARE_ORIGIN: origin};
  let upstream = 0, adapterPcm, adapterSignal;
  const adapter = new DeepSeekAsrProvider('https://asr.example.test/api/v1/tools/asr', 'asr-fixture', async (url, init) => {
    upstream++;
    assert.equal(url, 'https://asr.example.test/api/v1/tools/asr');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['x-dsh-auth-token'], 'asr-fixture');
    adapterSignal = init.signal;
    const file = init.body.get('file');
    assert.equal(file.type, 'audio/wav');
    const wav = Buffer.from(await file.arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.deepEqual([wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)], [1, 1, 16000, 16]);
    assert.equal(wav.toString('ascii', 36, 40), 'data');
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    adapterPcm = wav.subarray(44);
    const decoded = JSON.stringify({text: 'adapter fixture'});
    return upstream === 1 ? new Response(decoded, {headers: {
      'content-encoding': 'gzip', 'content-length': String(gzipSync(decoded).byteLength)
    }}) : Response.json({text: 'adapter fixture'});
  });
  let calls = 0, hold, lastWav;
  const provider = {async transcribe(wav, signal) {
    calls++;
    lastWav = wav;
    if (hold) {
      hold(signal);
      return new Promise(() => {});
    }
    return adapter.transcribe(wav, signal);
  }};
  const instance = () => {
    const platform = new Platform(storage.ctx, env);
    platform.noteNext = new NoteNext(platform, provider, () => time, false);
    return platform;
  };
  let platform = instance();
  const check = async (request, status) => {
    const response = await platform.fetch(request);
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return body;
  };
  const chunk = (id, seq, {eof = false, pcm = Buffer.alloc(eof ? 16 : 2048, seq + 1), requestId = 'req-' + seq, headers = {}} = {}) => new Request(base + 'voice/chunk', {
    method: 'POST', body: pcm, duplex: 'half',
    headers: {authorization: 'Bearer device-fixture', 'x-recording-id': id, 'x-request-id': requestId, 'x-seq': String(seq),
      'content-type': 'application/octet-stream', ...(eof ? {'x-eof': '1', 'x-total-chunks': String(seq + 1)} : {}), ...headers}
  });
  const cancel = (id, credential = 'device-fixture') => new Request(base + 'voice/cancel', {
    method: 'POST', headers: {authorization: 'Bearer ' + credential, 'x-recording-id': id}
  });
  const padding = 4096 - 2048 - requestOverhead(chunk('serial', 0, {headers: {'x-padding': ''}}));
  assert.equal(requestOverhead(chunk('serial', 0, {headers: {'x-padding': 'x'.repeat(padding)}})) + 2048, 4096);
  await check(chunk('serial', 0, {headers: {'x-padding': 'x'.repeat(padding + 1)}}), 413);
  await check(chunk('serial', 0, {headers: {'content-length': '4097'}}), 413);
  await check(chunk('serial', 0, {headers: {authorization: 'Bearer invalid'}}), 401);
  const first = await check(chunk('serial', 0, {headers: {'x-padding': 'x'.repeat(padding)}}), 200);
  assert.deepEqual(await check(chunk('serial', 0), 200), first);
  await check(chunk('serial', 0, {pcm: Buffer.alloc(2048, 9)}), 409);
  await check(chunk('serial', 0, {requestId: 'conflict'}), 409);
  await check(chunk('another', 0), 409);
  const final = await check(chunk('serial', 1, {eof: true}), 200);
  assert.equal(final.transcript, 'adapter fixture');
  assert.deepEqual(await check(chunk('serial', 1, {eof: true}), 200), final);
  assert.deepEqual(await check(chunk('serial', 0), 200), first);
  assert.deepEqual(adapterPcm, Buffer.concat([Buffer.alloc(2048, 1), Buffer.alloc(16, 2)]));
  assert.equal(calls, 1);
  assert.ok(lastWav.every(b => b === 0));
  assert.ok(adapterSignal instanceof AbortSignal);
  const oversized = JSON.stringify({text: 'x'.repeat(16_384)});
  const oversizedAdapter = new DeepSeekAsrProvider('https://asr.example.test/api/v1/tools/asr', 'asr-fixture',
    async () => new Response(oversized, {headers: {
      'content-encoding': 'gzip', 'content-length': String(gzipSync(oversized).byteLength)
    }}));
  await assert.rejects(oversizedAdapter.transcribe(new Uint8Array(), new AbortController().signal), /Invalid ASR response/);
  assert.equal(await new OfflineAsrProvider().transcribe(new Uint8Array(), new AbortController().signal), 'offline mock');
  console.log('ok voice: serial upload, exact 4096 B boundary, authentication, same ack on retry, WAV adapter');

  const eof = await check(chunk('order', 2, {eof: true}), 200);
  assert.deepEqual(eof.missing, [0, 1]);
  assert.deepEqual((await check(chunk('order', 1), 200)).missing, [0]);
  assert.equal(calls, 1);
  assert.equal((await check(chunk('order', 0), 200)).state, 'complete');
  assert.deepEqual(adapterPcm, Buffer.concat([Buffer.alloc(2048, 1), Buffer.alloc(2048, 2), Buffer.alloc(16, 3)]));
  await check(chunk('empty', 0, {eof: true, pcm: Buffer.alloc(0)}), 400);
  await check(chunk('odd-pcm', 0, {eof: true, pcm: Buffer.alloc(3)}), 400);
  await check(chunk('oversized-pcm', 0, {pcm: Buffer.alloc(2050)}), 400);
  assert.equal((await check(chunk('missing', 1, {eof: true}), 200)).missing[0], 0);
  time += 60_000;
  assert.equal((await check(chunk('missing', 0), 410)).state, 'expired');
  assert.equal(calls, 2);
  console.log('ok voice: out-of-order reassembly, missing chunks, invalid PCM, idle TTL cleanup');

  let resumeRead, enteredRead;
  const reading = new Promise(resolve => { enteredRead = resolve; });
  const pending = check(chunk('busy', 0, {pcm: new ReadableStream({start(controller) {
    resumeRead = () => { controller.enqueue(Buffer.alloc(2048)); controller.close(); };
  }, pull() { enteredRead(); }}, {highWaterMark: 0})}), 200);
  await reading;
  await check(chunk('busy', 1, {eof: true}), 409);
  resumeRead();
  await pending;
  await check(cancel('busy', 'other-fixture'), 404);
  assert.equal((await check(cancel('busy'), 200)).state, 'cancelled');
  await check(chunk('busy', 1, {eof: true}), 410);
  for (const [id, state] of [['cancel-asr', 'cancelled'], ['timeout-asr', 'expired']]) {
    let signal;
    const entered = new Promise(resolve => { hold = value => { signal = value; resolve(); }; });
    const inFlight = check(chunk(id, 0, {eof: true}), 410);
    await entered;
    await check(chunk(id, 0, {eof: true}), 409);
    if (state === 'cancelled') await check(cancel(id), 200);
    else {
      time += 20_000;
      await check(cancel('unknown'), 404);
    }
    assert.equal((await inFlight).state, state);
    assert.equal(signal.aborted, true);
    assert.ok(lastWav.every(b => b === 0));
  }
  hold = undefined;
  const beforeRestart = calls;
  platform = instance();
  await check(chunk('cancel-asr', 0, {eof: true}), 409);
  assert.equal(calls, beforeRestart);
  assert.equal(upstream, 2);
  console.log('ok voice: overlapping POST denied, owner-scoped cancel, ASR abort/timeout and no duplicate ASR after restart');

  const share = (action, body, auth = '', host = base) => new Request(host + 'shares/' + action, {
    method: 'POST', body: JSON.stringify(body), headers: {'content-type': 'application/json', ...(auth && {authorization: 'Bearer ' + auth})}
  });
  const owner = 'owner-fixture';
  const create = (app = definition, ttlSeconds = 2) => share('create', {kind: 'declarative', definition: app, ttlSeconds}, owner);
  const resolve = link => share('import', {link});
  await check(share('create', {kind: 'declarative', definition}), 401);
  const valid = await check(create(), 201);
  assert.equal(valid.link, valid.qrPayload);
  const imported = await check(resolve(valid.link), 200);
  const resolveCode = code => share('import', {code});
  assert.deepEqual(imported.definition, definition);
  assert.equal(imported.digest, valid.digest);
  assert.deepEqual(await check(resolve(valid.qrPayload), 200), imported);
  assert.deepEqual(await check(resolve(valid.studioLink), 200), imported);
  assert.deepEqual(await check(resolve(valid.studioLink.replace('/wish.html', '/wish')), 200), imported);
  const redirect = await platform.fetch(new Request(valid.link));
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), '/wish.html');
  const preview = await check(share('preview', {link: valid.studioLink}), 200);
  assert.match(preview.image, /^data:image\/png;base64,/);
  const frame = decode(Buffer.from(preview.image.split(',')[1], 'base64'));
  assert.deepEqual([frame.width, frame.height], [400, 300]);
  assert.ok(frame.data.some(pixel => pixel !== frame.data[0]));
  assert.match(valid.code, /^N4(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
  assert.deepEqual(await check(resolveCode(valid.code.toLowerCase()), 200), imported);
  assert.equal(storage.db.prepare('SELECT code_hash FROM next_private_share').get().code_hash,
    createHash('sha256').update(valid.code).digest('hex'));
  await check(resolveCode('N4-0000-0000-0000-0000'), 404);
  await check(resolveCode('1234'), 400);
  await check(share('import', {code: valid.code, link: valid.link}), 400);
  await check(share('revoke', {code: valid.code}, owner), 400);
  assert.equal(storage.db.prepare('SELECT id FROM next_private_share').get().id,
    createHash('sha256').update(new URL(valid.link).hash.slice(1)).digest('hex'));
  const remix = await check(share('create', {kind: 'declarative', definition, parentDigest: valid.digest}, owner), 201);
  assert.equal((await check(resolve(remix.studioLink), 200)).parentDigest, valid.digest);
  const next = await check(share('create', {kind: 'declarative', definition, parentDigest: remix.digest, ancestors: [valid.digest]}, owner), 201);
  assert.deepEqual((await check(resolve(next.studioLink), 200)).ancestors, [valid.digest]);
  assert.equal(imported.generation, 0);
  assert.equal(imported.lineageId, imported.rootId);
  const child = await check(share('create', {kind: 'declarative', definition, remix_receipt: imported.remix_receipt}, owner), 201);
  const childCopy = await check(resolveCode(child.code), 200);
  const grandchild = await check(share('create', {kind: 'declarative', definition, remix_receipt: childCopy.remix_receipt}, owner), 201);
  const third = await check(share('preview', {link: grandchild.studioLink}), 200);
  assert.equal(third.rootId, imported.rootId);
  assert.equal(third.parentId, childCopy.lineageId);
  assert.equal(third.generation, 2);
  assert.deepEqual(third.ancestorIds, [imported.lineageId]);
  assert.notEqual(third.lineageId, imported.lineageId);
  assert.equal(third.digest, imported.digest);
  await check(share('create', {kind: 'declarative', definition, remix_receipt: 'A' + imported.remix_receipt.slice(1)}, owner), 403);
  await check(share('create', {kind: 'declarative', definition, parentDigest: valid.digest, ancestors: ['not-a-digest']}, owner), 400);
  await check(resolve(valid.link.replace(origin, 'https://untrusted.example.test')), 400);
  await check(share('import', {link: valid.link}, '', 'https://untrusted.example.test/api/note-next/'), 403);
  await check(resolve(valid.link + '?redirect=1'), 400);
  await check(resolve(valid.link.slice(0, -1) + (valid.link.endsWith('0') ? '1' : '0')), 404);
  await check(resolve(null), 400);
  time += 2000;
  await check(resolve(valid.link), 410);
  await check(resolveCode(valid.code), 410);
  await check(share('preview', {code: valid.code}), 410);
  const revoked = await check(create(), 201);
  await check(share('revoke', {link: revoked.link}), 401);
  await check(share('revoke', {link: revoked.link}, owner), 200);
  await check(resolve(revoked.qrPayload), 410);
  assert.equal((await check(resolveCode(revoked.code), 410)).code, 'SHARE_GONE');
  console.log('ok shares: same link/QR payload, origin pinning, expiry, revocation and hashed tokens');

  const badComponent = {...definition, components: [{type: 'script'}, ...definition.components.slice(1)]};
  for (const cap of ['network', 'voice', 'microphone', 'privateFile']) {
    await check(create({...definition, capabilities: [...definition.capabilities, cap]}), 400);
  }
  await check(create(badComponent), 400);
  await check(share('create', {kind: 'native', definition}, owner), 400);
  await check(create({...definition, name: 'x'.repeat(16_384)}), 413);
  await check(create({}), 400);
  await check(new Request(base + 'shares/import', {
    method: 'POST', body: '{', headers: {'content-type': 'application/json'}
  }), 400);
  const tampered = await check(create(), 201);
  const update = storage.db.prepare('UPDATE next_private_share SET definition=?, digest=? WHERE id=?');
  const tokenHash = createHash('sha256').update(new URL(tampered.link).hash.slice(1)).digest('hex');
  update.run(JSON.stringify({...definition, name: 'different'}), tampered.digest, tokenHash);
  await check(resolve(tampered.link), 400);
  for (const invalid of [badComponent, {...definition, capabilities: [...definition.capabilities, 'voice']}, {native: 'ELF'}, 'x'.repeat(16_384)]) {
    const text = JSON.stringify(invalid);
    update.run(text, createHash('sha256').update(text).digest('hex'), tokenHash);
    await check(resolve(tampered.qrPayload), 400);
  }
  platform.put('device', {id: 'unit', last_seen: time});
  const legacy = await platform.fetch(new Request(origin + '/api/device/next', {
    headers: {authorization: 'Bearer device-fixture'}
  }));
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).command, null);
  platform = new Platform(storage.ctx, env);
  await check(chunk('unconfigured', 0, {eof: true}), 503);
  console.log('ok shares: invalid schema, components, permissions, native binaries, oversized, malformed and digest mismatch denied');
  console.log('M4 PASS: NOTE next Worker routes, offline ASR adapter/mock and private import policy; no live ASR.');
} finally {
  storage?.close();
  await rm(temp, {recursive: true, force: true});
}
