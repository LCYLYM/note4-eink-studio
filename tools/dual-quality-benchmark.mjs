import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {encode} from '../server/node_modules/fast-png/lib/index.js';
import {legacyQualitySource, nextQualityData, qualityProject, resolveNamedRows, resolveRoomGrid} from '../shared/unified-app/quality-project.mjs';
import {Note4Vm} from '../web/vm.js';
import {fixtures, views} from './dual-quality-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFile(join(root, path));
const args = process.argv.slice(2);
const output = args.find(arg => arg.startsWith('--output='))?.slice(9);
const live = args.includes('--live');
const diagnostic = args.includes('--diagnose-numeric');
const {MODEL_NAME: model, MODEL_API_KEY: key, MODEL_BASE_URL: base} = process.env;
if (live && (!model || !base || !key || !output)) throw Error('Live replay requires MODEL_* and --output=<existing directory>.');
const clang = process.env.NOTE_WASM_CC ?? 'clang';
const temp = await mkdtemp(join(tmpdir(), 'dual-quality-'));
try {
  const compiled = await build({stdin: {resolveDir: root, contents: "export {compile,defaults} from './server/src/compiler.ts'; export {APP_UI_SOURCE} from './server/src/app-ui.ts';"},
    bundle: true, write: false, platform: 'node', format: 'esm', loader: {'.wasm': 'binary'}});
  const {compile, defaults, APP_UI_SOURCE} = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
  const iconSource = APP_UI_SOURCE.slice(0, APP_UI_SOURCE.indexOf('\nfunction n4Label'));
  const iconPaths = {
    ids: ['up','down','check','back','next','play','plus','clock','drop','gauge','chest','restart'],
    paths: [
      [[8,4,3,11],[8,4,13,11]], [[8,12,3,5],[8,12,13,5]],
      [[3,8,7,12],[7,12,13,4]], [[4,8,11,3],[4,8,11,13]], [[12,8,5,3],[12,8,5,13]],
      [[4,3,12,8],[12,8,4,13],[4,13,4,3]], [[3,8,13,8],[8,3,8,13]],
      [[5,2,11,2],[11,2,14,5],[14,5,14,11],[14,11,11,14],[11,14,5,14],[5,14,2,11],[2,11,2,5],[2,5,5,2],[8,5,8,8],[8,8,11,9]],
      [[8,2,3,9],[3,9,5,13],[5,13,11,13],[11,13,13,9],[13,9,8,2]],
      [[2,12,2,8],[2,8,5,4],[5,4,11,4],[11,4,14,8],[14,8,14,12],[14,12,2,12],[8,11,11,7]],
      [[2,5,14,5],[14,5,14,12],[14,12,2,12],[2,12,2,5],[2,8,14,8],[8,7,8,11]],
      [[4,6,7,3],[7,3,11,3],[11,3,14,6],[14,6,14,10],[14,10,11,13],[11,13,6,13],[3,3,3,8],[3,8,8,8]],
    ],
  };
  const font = await read('firmware/main/js_font16.bin');
  const aa = await read('firmware/main/js_fonts_aa.bin');
  const asciiFont = await read('firmware/main/zectrix_ascii_font_8x16.h');
  const vm = await Note4Vm.create(await read('wasm/note4_vm.wasm'), font, 300, aa);
  const keys = ['up', 'down', 'ok'];
  const state = () => {
    assert.equal(vm.playtestState(), 0, vm.log());
    return JSON.parse(vm.playtestStateJson()).state;
  };
  const start = source => {
    assert.equal(vm.start(source, {}, 'fast'), 0, vm.log());
    assert.ok(vm.dirty(), 'NOTE4: no initial frame');
  };
  const gameIcons = ['', 'up', 'down', 'chest', 'restart'];
  const legacyIcons = new Map(gameIcons.map(icon => {
    start(iconSource + `\nfunction on_start(){ui.clear(15);n4Icon("${icon}",24,24,0,2);ui.present();}`);
    return [icon, regionMask(vm.pixels(false), 400, 24, 24, 32, 32)];
  }));
  const frame = (target, pixels, previous, changed) => {
    assert.ok(pixels.some(pixel => pixel !== pixels[0]), target + ': blank frame');
    if (previous) assert.equal(Buffer.compare(Buffer.from(previous), Buffer.from(pixels)) !== 0, changed,
      target + ': a state transition must redraw, and a no-op must keep the frame. Give each reachable state a distinct title or value.');
    return pixels.slice();
  };
  function pixel(pixels, width, x, y) {
    const i = y * width + x;
    return width === 400 ? pixels[i] : (pixels[i >> 2] >> ((3 - (i & 3)) * 2) & 3);
  }
  function regionMask(pixels, width, x, y, w, h) {
    return Uint8Array.from({length: w*h}, (_, i) => pixel(pixels, width, x+i%w, y+Math.floor(i/w)));
  }
  function regionInk(pixels, width, x, y, w, h) {
    let ink = 0;
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
      ink += pixel(pixels, width, col, row) < (width === 400 ? 8 : 2);
    }
    return ink;
  }
  function inkRegion(pixels, width, x, y, w, h, target, region) {
    assert.ok(regionInk(pixels, width, x, y, w, h) >= 12, target + ': missing visible ' + region);
  }
  function nextIconMask(icon, scale) {
    const size = 16*scale, mask = new Uint8Array(size*size).fill(3);
    for (const [a,b,c,d] of iconPaths.paths[iconPaths.ids.indexOf(icon)] ?? []) {
      const steps = Math.max(Math.abs(c-a), Math.abs(d-b))*scale;
      for (let i = 0; i <= steps; i++) {
        const x = a*scale + Math.trunc((c-a)*scale*i/steps);
        const y = b*scale + Math.trunc((d-b)*scale*i/steps);
        for (let row = y; row < y+scale; row++) mask.fill(0, row*size+x, row*size+x+scale);
      }
    }
    return mask;
  }
  async function verify(id, input, expected, grid) {
    const rows = qualityProject(input);
    assert.deepEqual(rows.map(row => row[1]), expected.map(row => row[1]), 'Match the required values in order.');
    assert.deepEqual(rows.map(row => row.slice(2)), expected.map(row => row.slice(2)), 'Match the required key behavior; expected [up,down,ok] per row: ' + JSON.stringify(expected.map(row => row.slice(2))));
    assert.deepEqual(rows.map(row => row[0].toLowerCase()), expected.map(row => row[0].toLowerCase()),
      'Match the page titles in order: ' + expected.map(row => row[0]).join(', '));
    const spec = defaults('js');
    const presentation = grid ? resolveRoomGrid(grid, rows, fixtures[id].rooms) : views[id] ?? views.game;
    spec.js.source = legacyQualitySource(rows, presentation, iconSource);
    const pack = compile(spec, 'dual-quality');
    const payloadOffset = 12 + new DataView(pack.bytes.buffer, pack.bytes.byteOffset).getUint32(4, true);
    const source = new TextDecoder().decode(pack.bytes.subarray(payloadOffset));
    const data = nextQualityData(rows, presentation, asciiFont.toString('utf8'), iconPaths);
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
      if (key === 0) {
        for (const [name, a, b] of [
          ['title icon', [24,11,32,32], [32,42,48,48]],
          ...(!grid ? [
            ['metric label', [43,91,215,21], [56,188,360,40]],
            ['value', [43,115,220,48], [56,257,340,100]],
            ...(presentation[from][3] ? [['gauge', [43,180,210,12], [56,411,360,52]]] : []),
          ] : []),
        ]) {
          inkRegion(legacyBefore, 400, ...a, 'NOTE4', name);
          inkRegion(nextBefore, 480, ...b, 'NOTE Next', name);
        }
        if (!grid && presentation[from][3]) {
          const numeral = regionMask(nextBefore, 480, 56, 257, 340, 96);
          assert.ok(numeral.some(gray => gray === 1 || gray === 2), 'NOTE Next: missing antialiased numeral edge tones');
        }
      }
      const actionX = [24,81,344][key];
      const footer = Array.from({length: 32}, (_, x) => regionInk(legacyBefore, 400, actionX+x, 262, 1, 32));
      if (from === to) assert.ok(footer.every(ink => ink === 0), 'NOTE4: no-op has a footer pictogram');
      else assert.ok(footer.findLastIndex(Boolean) - footer.findIndex(Boolean) + 1 >= 16 && footer.some(Boolean),
        'NOTE4: footer pictogram must span at least 16 pixels');
      assert.equal(vm.key(keys[key]), 0, vm.log());
      assert.equal(state(), to, 'NOTE4: wrong destination');
      assert.equal(next.quality_event(key + 1), to, 'NOTE Next: wrong destination or frame out of bounds');
      frame('NOTE4', legacyPixels(), legacyBefore, from !== to);
      frame('NOTE Next', nextPixels(), nextBefore, from !== to);
      if (grid) {
        const expectedIcon = from === to ? '' : key < 2 ? keys[key] : from === rows.length - 1 ? 'restart' : 'chest';
        assert.deepEqual(regionMask(legacyBefore, 400, actionX, 262, 32, 32), legacyIcons.get(expectedIcon),
          'NOTE4: game footer must match the replayed action');
        const [nx, ny, scale] = [[42,701,3],[118,701,3],[381,696,4]][key];
        assert.deepEqual(regionMask(nextBefore, 480, nx, ny, 16*scale, 16*scale), nextIconMask(expectedIcon, scale),
          'NOTE Next: game footer must match the replayed action');
        if (key < 2 && from !== to) {
          for (const [side, width, before, after, region] of [
            ['NOTE4', 400, legacyBefore, legacyPixels(), [66,17,310,23]],
            ['NOTE Next', 480, nextBefore, nextPixels(), [96,44,352,40]],
          ]) assert.deepEqual(regionMask(after, width, ...region), regionMask(before, width, ...region),
            side + ': in-room movement must keep the place title');
        }
        for (const [side, width, pixels] of [['NOTE4', 400, legacyPixels()], ['NOTE Next', 480, nextPixels()]]) {
          for (const [, , cell] of presentation) {
            const x = cell % 4, y = Math.floor(cell / 4);
            const head = width === 400 ? [117+x*52,75+y*52,10,4] : [73+x*106,194+y*130,16,7];
            assert.equal(regionInk(pixels, width, ...head) >= 12, cell === presentation[to][2],
              side + ': player marker must occupy only the destination cell');
          }
        }
      }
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
      const nextImage = () => Uint8Array.from({length: 480 * 800}, (_, i) => (px[i >> 2] >> ((3 - (i & 3)) * 2) & 3) * 85);
      await Promise.all([
        png('note4', 400, 300, legacyPixels().map(g => g * 17)),
        png('note-next', 480, 800, nextImage()),
        writeFile(join(output, id + '.nd4a'), pack.bytes),
        writeFile(join(output, id + '-preview.wasm'), wasm),
        writeFile(join(output, id + '-project.json'), JSON.stringify(rows)),
        copyFile(join(root, 'device-next/quality-preview.c'), join(projectSrc, 'quality-preview.c')),
        copyFile(join(root, 'device-next/quality-sdk-entry.c'), join(projectSrc, 'quality-sdk-entry.c')),
        copyFile(join(root, 'firmware/licenses/INTER-OFL.txt'), join(project, 'INTER-OFL.txt')),
        copyFile(join(root, 'firmware/licenses/TRMNL_FONT_LICENSE.txt'), join(project, 'TRMNL_FONT_LICENSE.txt')),
        writeFile(join(projectSrc, 'quality-data.inc'), data),
        writeFile(join(project, 'note-app.json'), JSON.stringify({
          source_dirs: ['src'], include_dirs: ['src'], heap_bytes: 262144, wasm_stack_bytes: 32768,
        })),
      ]);
      if (grid) {
        assert.equal(vm.key('down'), 0);
        assert.equal(next.quality_event(2), rows[0][3]);
        await Promise.all([
          png('moved-note4', 400, 300, legacyPixels().map(g => g * 17)),
          png('moved-note-next', 480, 800, nextImage()),
          writeFile(join(output, id + '-grid.json'), JSON.stringify(grid)),
        ]);
      }
    }
    return routes.length * 3;
  }
  if (!live) {
    assert.throws(() => qualityProject([['One', '0', 0, 0, 0], ['Two', '1', 0, 0, 0]]), /no-ops/);
    assert.throws(() => qualityProject(fixtures.game.rows.map((row, i) => i === 0 ? ['X'.repeat(21), ...row.slice(1)] : row)), /title/);
    await assert.rejects(verify('bad', fixtures.game.rows.map((row, i) => i === 1 ? [...row.slice(0, 2), 1, 2, 3] : row), fixtures.game.rows), /Match|required/);
  }
  const results = [];
  for (const [id, {rows, brief, ids, grid, rooms}] of Object.entries(fixtures)) {
    let repair, calls = 0;
    const rejected = [];
    for (let round = 0; round < (live ? 14 : 1); round++) {
      try {
        let candidate = rows;
        let map = grid;
        if (live) {
          calls++;
          const endpoint = base.replace(/\/+$/, '');
          const url = endpoint.endsWith('/chat/completions') ? endpoint : endpoint + (endpoint.endsWith('/v1') ? '' : '/v1') + '/chat/completions';
          const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
            signal: AbortSignal.timeout(120000), body: JSON.stringify({model, max_tokens: 4096, thinking: {type: 'disabled'},
              messages: [{role: 'user', content: brief + (diagnostic
                ? ' Return only a JSON array of state rows [title,value,up,down,ok]. Index from zero (initial state). Use ASCII, max 20 chars for title, max 5 for numeric value. A no-op points to the same row. Both targets render these rows; do not output app code.'
                : ' Map the states in the brief, in order, to these IDs: ' + ids.join(', ') + '. Return a JSON object with these keys; each value is [exact title, numeric value as a string, up target ID, down target ID, ok target ID]. For a no-op use that state’s own ID. Use the exact titles from the brief. No code or prose.'
                  + (grid ? ' Wrap the state object under "states" and add "grid": design a room map as exactly three 4-character strings. Place ' + rooms.join(', ') + ' once each (T is treasure); fill unused cells with # walls. Put A, B, C in the same column from top to bottom. Put T immediately left or right of B.' : '')) + (repair ? ' Repair: ' + repair : '')}]})});
          if (!response.ok) throw Object.assign(Error('model HTTP ' + response.status), {fatal: true});
          const {choices} = await response.json();
          if (choices?.[0]?.finish_reason === 'length') throw Error('Output truncated: return only the requested short JSON.');
          candidate = JSON.parse(choices?.[0]?.message?.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, '') ?? '');
          if (!diagnostic) {
            if (grid) {
              map = candidate?.grid;
              assert.ok(Array.isArray(map), 'Return a grid alongside states.');
              candidate = candidate?.states;
            }
            candidate = resolveNamedRows(candidate, ids);
          }
        }
        const actions = await verify(id, candidate, rows, map);
        results.push({id, passed: true, firstPass: round === 0, calls, actionsPerTarget: actions, rejected});
        break;
      } catch (error) {
        if (!live || error.fatal) throw error;
        repair = error instanceof SyntaxError ? 'Return valid JSON only.' : String(error.message).replaceAll(key, '[redacted]').slice(0, 450);
        rejected.push(repair);
        if (round === 13) results.push({id, passed: false, firstPass: false, calls, rejected});
      }
    }
    console.log(JSON.stringify(results.at(-1)));
  }
  if (output) await writeFile(join(output, 'dual-results.json'), JSON.stringify(results, null, 2));
  if (results.some(row => !row.passed)) process.exitCode = 1;
} finally {
  await rm(temp, {recursive: true, force: true});
}
