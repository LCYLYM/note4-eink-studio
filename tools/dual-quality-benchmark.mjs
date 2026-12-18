import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {encode} from '../server/node_modules/fast-png/lib/index.js';
import {legacyQualitySource, nextQualityData, qualityProject} from '../shared/unified-app/quality-project.mjs';
import {Note4Vm} from '../web/vm.js';
import {fixtures} from './dual-quality-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFile(join(root, path));
const args = process.argv.slice(2);
const output = args.find(arg => arg.startsWith('--output='))?.slice(9);
const live = args.includes('--live');
const {MODEL_NAME: model, MODEL_API_KEY: key, MODEL_BASE_URL: base} = process.env;
if (live && (!model || !base || !key || !output)) throw Error('Live replay requires MODEL_* and --output=<existing directory>.');
const clang = process.env.NOTE_WASM_CC ?? 'clang';
const temp = await mkdtemp(join(tmpdir(), 'dual-quality-'));
try {
  const compiled = await build({stdin: {resolveDir: root, contents: "export {compile,defaults} from './server/src/compiler.ts';"},
    bundle: true, write: false, platform: 'node', format: 'esm', loader: {'.wasm': 'binary'}});
  const {compile, defaults} = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
  const font = await read('firmware/main/js_font16.bin');
  const vm = await Note4Vm.create(await read('wasm/note4_vm.wasm'), font, 300, await read('firmware/main/js_fonts_aa.bin'));
  const keys = ['up', 'down', 'ok'];
  const state = () => {
    assert.equal(vm.playtestState(), 0, vm.log());
    return JSON.parse(vm.playtestStateJson()).state;
  };
  const start = source => {
    assert.equal(vm.start(source, {}, 'fast'), 0, vm.log());
    assert.ok(vm.dirty(), 'NOTE4: no initial frame');
  };
  const frame = (target, pixels, previous, changed) => {
    assert.ok(pixels.some(pixel => pixel !== pixels[0]), target + ': blank frame');
    if (previous) assert.equal(Buffer.compare(Buffer.from(previous), Buffer.from(pixels)) !== 0, changed,
      target + ': a state transition must redraw, and a no-op must keep the frame. Give each reachable state a distinct title or value.');
    return pixels.slice();
  };
  async function verify(id, input, expected) {
    const rows = qualityProject(input);
    assert.deepEqual(rows.map(row => row[1]), expected.map(row => row[1]), 'Match the required values in order.');
    assert.deepEqual(rows.map(row => row.slice(2)), expected.map(row => row.slice(2)), 'Match the required key behavior; expected [up,down,ok] per row: ' + JSON.stringify(expected.map(row => row.slice(2))));
    assert.deepEqual(rows.map(row => row[0].toLowerCase()), expected.map(row => row[0].toLowerCase()),
      'Match the page titles in order: ' + expected.map(row => row[0]).join(', '));
    const spec = defaults('js');
    spec.js.source = legacyQualitySource(rows);
    const pack = compile(spec, 'dual-quality');
    const payloadOffset = 12 + new DataView(pack.bytes.buffer, pack.bytes.byteOffset).getUint32(4, true);
    const source = new TextDecoder().decode(pack.bytes.subarray(payloadOffset));
    const data = nextQualityData(rows, font);
    await writeFile(join(temp, 'quality-data.inc'), data);
    const wasmFile = join(temp, 'preview.wasm');
    try {
      execFileSync(clang, ['--target=wasm32', '-O2', '-fno-builtin', '-nostdlib', '-Wall', '-Wextra', '-Werror', '-Wl,--no-entry',
        '-Wl,--export=quality_event', '-Wl,--export=quality_pixels', '-I', temp, join(root, 'device-next/quality-preview.c'), '-o', wasmFile]);
    } catch (cause) {
      throw Object.assign(Error('NOTE Next preview compiler failed; set NOTE_WASM_CC to Clang with wasm32 and wasm-ld.', {cause}), {fatal: true});
    }
    const wasm = await readFile(wasmFile);
    const {instance: {exports: next}} = await WebAssembly.instantiate(wasm);
    const nextPixels = () => new Uint8Array(next.memory.buffer, next.quality_pixels(), 480 * 800 / 4);
    const legacyPixels = () => {
      assert.equal(vm.oob().count, 0, 'NOTE4: drawing outside 400×300');
      return vm.pixels(false);
    };
    const routes = [[0, []]];
    const discovered = new Set([0]);
    for (const [from, path] of routes) expected[from].slice(2).forEach((to, key) => {
      if (discovered.has(to)) return;
      discovered.add(to);
      routes.push([to, [...path, key]]);
    });
    for (const [from, path] of routes) for (const [key, to] of expected[from].slice(2).entries()) {
      start(source);
      assert.equal(next.quality_event(0), 0, 'NOTE Next: initial state or frame coordinates');
      for (const k of path) { assert.equal(vm.key(keys[k]), 0); assert.ok(next.quality_event(k + 1) >= 0); }
      assert.equal(state(), from, 'NOTE4: wrong starting state');
      const legacyBefore = frame('NOTE4', legacyPixels());
      const nextBefore = frame('NOTE Next', nextPixels());
      assert.equal(vm.key(keys[key]), 0, vm.log());
      assert.equal(state(), to, 'NOTE4: wrong destination');
      assert.equal(next.quality_event(key + 1), to, 'NOTE Next: wrong destination or frame out of bounds');
      frame('NOTE4', legacyPixels(), legacyBefore, from !== to);
      frame('NOTE Next', nextPixels(), nextBefore, from !== to);
    }
    if (output) {
      const project = join(output, id + '-sdk');
      const projectSrc = join(project, 'src');
      await mkdir(projectSrc, {recursive: true});
      start(source);
      next.quality_event(0);
      const png = (target, width, height, data) => writeFile(join(output, id + '-' + target + '.png'),
        encode({width, height, data, channels: 1}));
      const px = nextPixels();
      await Promise.all([
        png('note4', 400, 300, legacyPixels().map(g => g * 17)),
        png('note-next', 480, 800, Uint8Array.from({length: 480 * 800}, (_, i) => (px[i >> 2] >> ((3 - (i & 3)) * 2) & 3) * 85)),
        writeFile(join(output, id + '.nd4a'), pack.bytes),
        writeFile(join(output, id + '-preview.wasm'), wasm),
        writeFile(join(output, id + '-project.json'), JSON.stringify(rows)),
        copyFile(join(root, 'device-next/quality-preview.c'), join(projectSrc, 'quality-preview.c')),
        copyFile(join(root, 'device-next/quality-sdk-entry.c'), join(projectSrc, 'quality-sdk-entry.c')),
        writeFile(join(projectSrc, 'quality-data.inc'), data),
        writeFile(join(project, 'note-app.json'), JSON.stringify({
          source_dirs: ['src'], include_dirs: ['src'], heap_bytes: 262144, wasm_stack_bytes: 32768,
        })),
      ]);
    }
    return routes.length * 3;
  }
  if (!live) {
    assert.throws(() => qualityProject([['One', '0', 0, 0, 0], ['Two', '1', 0, 0, 0]]), /no-ops/);
    assert.throws(() => qualityProject(fixtures.game.rows.map((row, i) => i === 0 ? ['X'.repeat(21), ...row.slice(1)] : row)), /title/);
    await assert.rejects(verify('bad', fixtures.game.rows.map((row, i) => i === 1 ? [...row.slice(0, 2), 1, 2, 3] : row), fixtures.game.rows), /Match|required/);
  }
  const results = [];
  for (const [id, {rows, brief}] of Object.entries(fixtures)) {
    let repair, calls = 0;
    for (let round = 0; round < (live ? 14 : 1); round++) {
      try {
        let candidate = rows;
        if (live) {
          calls++;
          const endpoint = base.replace(/\/+$/, '');
          const url = endpoint.endsWith('/chat/completions') ? endpoint : endpoint + (endpoint.endsWith('/v1') ? '' : '/v1') + '/chat/completions';
          const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
            signal: AbortSignal.timeout(120000), body: JSON.stringify({model, max_tokens: 4096, thinking: {type: 'disabled'},
              messages: [{role: 'user', content: brief + ' Return only a JSON array of state rows [title,value,up,down,ok]. Index from zero (initial state). Use ASCII, max 20 chars for title, max 5 for numeric value. A no-op points to the same row. Both targets render these rows; do not output app code.' + (repair ? ' Repair: ' + repair : '')}]})});
          if (!response.ok) throw Object.assign(Error('model HTTP ' + response.status), {fatal: true});
          const {choices} = await response.json();
          if (choices?.[0]?.finish_reason === 'length') throw Error('Output truncated: return only the short JSON array.');
          candidate = JSON.parse(choices?.[0]?.message?.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, '') ?? '');
        }
        const actions = await verify(id, candidate, rows);
        results.push({id, passed: true, firstPass: round === 0, calls, actionsPerTarget: actions});
        break;
      } catch (error) {
        if (!live || error.fatal) throw error;
        repair = error instanceof SyntaxError ? 'Return valid JSON only.' : String(error.message).replaceAll(key, '[redacted]').slice(0, 450);
        if (round === 13) results.push({id, passed: false, firstPass: false, calls, repair});
      }
    }
    console.log(JSON.stringify(results.at(-1)));
  }
  if (output) await writeFile(join(output, 'dual-results.json'), JSON.stringify(results, null, 2));
  if (results.some(row => !row.passed)) process.exitCode = 1;
} finally {
  await rm(temp, {recursive: true, force: true});
}
