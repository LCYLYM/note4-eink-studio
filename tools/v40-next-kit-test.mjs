import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, relative, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {decode} from '../server/node_modules/fast-png/lib/index.js';
import {createNextTargetBinding} from '../server/scripts/next-target-local.mjs';
import {createStorage} from '../server/scripts/storage.mjs';

const {NOTE_SDK_ROOT, NOTE_NEXT_CHROME, NOTE_NEXT_EVIDENCE_DIR, NOTE_NEXT_OLD_PACKAGE} = process.env;
assert.ok(NOTE_SDK_ROOT && NOTE_NEXT_CHROME, 'Set NOTE_SDK_ROOT and NOTE_NEXT_CHROME outside the repo');
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const output = NOTE_NEXT_EVIDENCE_DIR && await realpath(NOTE_NEXT_EVIDENCE_DIR);
if (output) assert.ok(relative(root, output).startsWith('..' + sep), 'Write real-kit artifacts outside the repo');
const temp = await mkdtemp(join(tmpdir(), 'note4-v40-real-'));
const storage = createStorage(':memory:');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
try {
  const outfile = join(temp, 'platform.mjs');
  await build({stdin: {contents: "export {Platform} from './server/src/index.ts'; export {defaults} from './server/src/compiler.ts'; export {note4TargetFrame, grayscalePng} from './server/src/vm-check.ts';", resolveDir: root},
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}});
  const {Platform, defaults, note4TargetFrame, grayscalePng} = await import(pathToFileURL(outfile));
  const NEXT_TARGET = await createNextTargetBinding({sdkRoot: NOTE_SDK_ROOT, chrome: NOTE_NEXT_CHROME});
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true', NEXT_TARGET});
  const call = (path, body, raw = false) => platform.fetch(new Request('http://localhost/api' + path, {
    ...(body === undefined ? {} : {method: 'POST', body: raw ? body : JSON.stringify(body)})
  }));
  const json = async (pending, status = 200) => {
    const response = await pending, data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data).slice(0, 700));
    return data;
  };
  const {v40} = await json(call('/capabilities'));
  assert.equal(v40.targets.find(x => x.target === 'next-zxa')?.supported, true, JSON.stringify(v40));
  const {unified_project} = await json(call('/benchmarks/water-tracker-dual'));
  if (output) await mkdir(join(output, 'extremes'), {recursive: true});
  const work = await json(call('/works', {spec: {...defaults('js'), unified_project}}), 201);
  const {id: work_id, rev} = work;
  const results = [];
  for (const [target, width, height, level] of [['note4-nd4a', 400, 300, 'simulated'], ['next-zxa', 480, 800, 'browser_wasm']]) {
    const path = '/works/' + work_id + '/targets/' + target;
    const {build_token} = await json(call(path + '/build/preflight', {rev}));
    assert.ok(build_token);
    const {build: record, evidence: staticEvidence} = await json(call(path + '/build', {rev, build_token}), 201);
    assert.deepEqual([record.work_id, record.rev, record.target, staticEvidence.level], [work_id, rev, target, 'static']);
    const artifact = await call(record.artifact.artifact_url.slice(4));
    assert.equal(artifact.status, 200);
    const bytes = Buffer.from(await artifact.arrayBuffer());
    assert.equal(digest(bytes), record.artifact.digest);
    const scene = await json(call(path + '/preview', {rev, build_id: record.build_id}));
    assert.equal(scene.preview.status, 'ready', JSON.stringify(scene.preview));
    assert.equal(scene.deliverable, false);
    assert.deepEqual([scene.evidence.digest, scene.evidence.level], [record.artifact.digest, level]);
    const checks = scene.evidence.checks.filter(x => x.id.startsWith('daily-counter.'));
    assert.deepEqual(checks.map(x => [x.id, x.status]), [
      ['daily-counter.cold-start', 'pass'], ['daily-counter.increment', 'pass'], ['daily-counter.undo', 'pass'],
      ['daily-counter.readable-content', 'pass'], ['daily-counter.visible-count-change', 'pass']
    ]);
    const png = Buffer.from(scene.preview.image.split(',')[1], 'base64'), frame = decode(png);
    assert.deepEqual([frame.width, frame.height], [width, height]);
    assert.ok(frame.data.some(value => value !== frame.data[0]));
    let goalFrames;
    if (target === 'next-zxa') {
      assert.match(record.generator_revision, /^[0-9a-f]{64}$/);
      assert.equal(record.generator_revision, v40.targets.find(entry => entry.target === target).generator_revision);
      const imported = await json(call('/target-imports/preview?target=next-zxa', bytes, true));
      assert.equal(imported.digest, record.artifact.digest);
      const confirmed = await json(call('/target-imports', {target, preview_token: imported.preview_token}), 201);
      assert.equal(confirmed.work_id, null);
      assert.equal(confirmed.evidence, null);
      assert.match(record.artifact.payloads.elf_sha256, /^[0-9a-f]{64}$/);
      assert.match(record.artifact.payloads.wasm_sha256, /^[0-9a-f]{64}$/);
      const pkg = join(temp, 'goal-range.zxa');
      await writeFile(pkg, bytes, {mode: 0o600});
      const replay = JSON.parse(execFileSync(process.execPath, [join(root, 'tools/m3-replay-wasm.mjs'),
        NOTE_SDK_ROOT, temp, NOTE_NEXT_CHROME, pkg, '--goal-range'], {encoding: 'utf8', maxBuffer: 2 ** 21}));
      assert.equal(replay.digest, record.artifact.digest);
      assert.equal(replay.wasm_sha256, record.artifact.payloads.wasm_sha256);
      goalFrames = Object.fromEntries(Object.entries(replay.goalFrames).map(([name, packed]) => {
        const gray = new Uint8Array(width * height), data = Buffer.from(packed, 'base64');
        assert.equal(data.length * 4, gray.length);
        for (let i = 0; i < gray.length; i++) gray[i] = ((data[i >> 2] >> (6 - (i & 3) * 2)) & 3) * 85;
        return [name, grayscalePng(width, height, gray)];
      }));
    } else {
      ({goalFrames} = await note4TargetFrame(await new Blob([bytes]).arrayBuffer(), unified_project.definition, true));
    }
    assert.deepEqual(Object.keys(goalFrames), ['0-of-1', '0-of-8', '0-of-9', '0-of-24', '24-of-24', '999-of-24']);
    for (const [name, data] of Object.entries(goalFrames)) {
      const png = Buffer.from(data.split(',')[1], 'base64');
      if (name === '0-of-9') {
        const {data: pixels} = decode(png);
        const start = target === 'next-zxa' ? 290 : 130, pitch = target === 'next-zxa' ? 30 : 12;
        const rims = y => {
          let runs = 0;
          for (let x = 1; x < width; x++) if (pixels[y * width + x] === 0 && pixels[y * width + x - 1] === 255) runs++;
          return runs;
        };
        assert.deepEqual([rims(start), rims(start + pitch)], [5, 4]);
      }
      if (output) await writeFile(join(output, 'extremes', target + '-' + name + '.png'), png, {mode: 0o600});
    }
    console.log('%s GOAL RANGE PASS: all goals 1–24, full 24/24, over-goal 999/24, 5+4 reflow, and last action in bounds.', target);
    if (output) {
      await writeFile(join(output, target + '.' + record.artifact.format), bytes, {mode: 0o600});
      await writeFile(join(output, target + '.png'), png, {mode: 0o600});
    }
    results.push({record, evidence: scene.evidence});
    console.log('%s rev=%d %s %d bytes SHA-256 %s, %d×%d PNG, %d/5 named cases passed',
      target, rev, level, bytes.length, record.artifact.digest, width, height, checks.length);
    if (record.artifact.payloads) console.log('Verified ELF and Wasm SHA-256:', record.artifact.payloads);
  }
  assert.equal(results[0].record.source_digest, results[1].record.source_digest);
  if (NOTE_NEXT_OLD_PACKAGE) {
    const response = await NEXT_TARGET.fetch(new Request('https://next-target.internal/replay', {
      method: 'POST', body: await readFile(NOTE_NEXT_OLD_PACKAGE)
    }));
    assert.equal(response.status, 200);
    const checks = JSON.parse(response.headers.get('x-replay-checks'));
    assert.deepEqual(checks.map(x => x.status), ['pass', 'pass', 'pass', 'fail', 'fail']);
    console.log('Bars-only SDK package: 3 state checks passed, both visual checks failed.');
  }
  if (output) await writeFile(join(output, 'evidence.json'), JSON.stringify(results, null, 2), {mode: 0o600});
  console.log('REAL KIT PASS: same work, revision and source digest; SDK package import; no native-device evidence.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
