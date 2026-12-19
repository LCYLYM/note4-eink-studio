import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createUnifiedRuntime } from '../shared/unified-app/runtime.mjs';
import { validateApp } from '../shared/unified-app/validate.mjs';
import { glyphAt } from './m3-counter-glyphs.mjs';
import { displayGlyphs, displayNotice } from '../shared/unified-app/counter-display.mjs';
import v1 from '../shared/unified-app/water-tracker-v1.json' with { type: 'json' };
import v2 from '../shared/unified-app/water-tracker-v2.json' with { type: 'json' };

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'device-next/m3-comparison');
const variants = { A: 'a-shared-player', B: 'b-standalone-bundle', C: 'c-pure-native' };
const ids = { A: 'dev.note4.water.shared', B: 'dev.note4.water.bundle', C: 'dev.note4.water.native' };
const limits = { defaultHeap: 256 * 1024, maxHeap: 512 * 1024, zxa: 4 * 1024 * 1024 };
const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-Os'];
const run = (program, args, options) => execFileSync(program, args, { encoding: 'utf8', ...options });

function profile(app) {
  validateApp(app);
  const { targetParam, utcOffsetMinutes, historyLimit } = app.stateSchema;
  assert.deepEqual(Object.keys(app.params), [targetParam]);
  const text = type => app.components.find(c => c.type === type);
  const labels = [text('header').text, text('metric').label, text('progress').label, text('text')?.text ?? ''];
  const items = text('actionList').items.map(({ action, label }) => ({ label, ...app.actions[action] }));
  return { utcOffsetMinutes, historyLimit, targetParam, param: app.params[targetParam], labels, items };
}
function inkDefinition(app) {
  const { utcOffsetMinutes, historyLimit, param, labels, items } = profile(app);
  const header = Buffer.alloc(14);
  header.write('INK1');
  [param.default, param.min, param.max, utcOffsetMinutes + 720].forEach((n, i) => header.writeUInt16LE(n, 4 + i * 2));
  header[12] = historyLimit;
  header[13] = items.length;
  const labelBytes = label => {
    const bytes = Buffer.from(label);
    assert.ok(bytes.length <= 72);
    return Buffer.concat([Buffer.of(bytes.length), bytes]);
  };
  const codes = { increment: 1, undo: 2, setParam: 3, save: 4 };
  return Buffer.concat([header, ...labels.map(labelBytes), ...items.flatMap(({ op, label, delta }) => {
    assert.ok(Object.hasOwn(codes, op));
    const action = Buffer.of(codes[op], 0, 0);
    action.writeUInt16LE(999 + (delta ?? 0), 1);
    return [action, labelBytes(label)];
  })]);
}
function nativeConstants(app) {
  const { utcOffsetMinutes, historyLimit, targetParam, param, labels, items } = profile(app);
  assert.deepEqual(items.map(({ op, delta }) => delta ?? op), ['increment', 'undo', 1, -1, 'save']);
  assert.ok(items.filter(item => item.op === 'setParam').every(item => item.param === targetParam));
  const [header, metric, progress, hint] = labels.map(value => JSON.stringify(value));
  return [
    'enum { WATER_INITIAL = ' + param.default + ', WATER_TARGET_MIN = ' + param.min +
      ', WATER_TARGET_MAX = ' + param.max + ', WATER_OFFSET = ' + utcOffsetMinutes +
      ', WATER_HISTORY = ' + historyLimit + ' };',
    'static const WaterText water_native_text = {',
    '    .header = ' + header + ', .metric = ' + metric + ', .progress = ' + progress + ', .hint = ' + hint + ',',
    '    .labels = { ' + items.map(item => JSON.stringify(item.label)).join(', ') + ' }, .length = 5',
    '};', '',
  ].join('\n');
}
function materialize(variant, app, includeDir, assetDir, glyphApps = [app]) {
  const font = readFileSync(join(root, 'firmware/main/js_font16.bin'));
  const chars = new Set(glyphApps.map(definition => {
    const {labels, items} = profile(definition);
    return labels.join('') + items.map(item => item.label).join('');
  }).join(''));
  const glyphs = [...chars].map(char => {
    const code = char.codePointAt(0), glyph = glyphAt(font, code);
    assert.ok(glyph?.length === 32 && (char.trim() === '' || glyph.some(Boolean)), 'Unsupported display glyph: ' + char);
    return '{' + code + ',{' + [...glyph].join(',') + '}}';
  });
  writeFileSync(join(includeDir, 'water-glyphs.inc'),
    'static const struct { uint32_t code; uint8_t rows[32]; } water_glyphs[] = {\n' + glyphs.join(',\n') + '\n};\n');
  const display = [...'0123456789/ '].map(char => {
    const [advance, hex] = displayGlyphs[char];
    return '{' + advance + ',{' + [...Buffer.from(hex, 'hex')].join(',') + '}}';
  });
  writeFileSync(join(includeDir, 'water-display.inc'),
    'static const struct { uint8_t advance, pixels[816]; } display[] = {\n' + display.join(',\n') + '\n};\n');
  if (variant === 'C') writeFileSync(join(includeDir, 'water-native.inc'), nativeConstants(app));
  else {
    const binary = inkDefinition(app);
    if (variant === 'A') writeFileSync(join(assetDir, 'water-tracker.ink'), binary);
    else writeFileSync(join(includeDir, 'water-bundle.inc'),
      'static const uint8_t water_bundle[] = { ' + [...binary].join(', ') + ' };\n');
  }
}
function implementation(variant) {
  return ['water-store.c', 'preview.c', ...(variant === 'C' ? [] : ['ink-player.c']), variants[variant] + '/app.c'];
}
export function nextGeneratorRevision() {
  const hash = createHash('sha256');
  for (const file of [fileURLToPath(import.meta.url), join(root, 'tools/m3-counter-glyphs.mjs'),
    join(root, 'shared/unified-app/counter-display.mjs'),
    join(root, 'firmware/main/js_font16.bin'), ...['water.h', 'preview.h', 'ink-player.h', 'sdk-entry.c',
      ...implementation('A')].map(name => join(source, name))]) {
    hash.update(createHash('sha256').update(readFileSync(file)).digest());
  }
  return hash.digest('hex');
}
export function prepareSdkProject(variant, app, path, glyphApps) {
  assert.ok(Object.hasOwn(variants, variant) && path);
  const output = resolve(path);
  const actual = join(realpathSync(dirname(output)), relative(dirname(output), output));
  const repo = realpathSync(root);
  assert.ok(actual !== repo && !actual.startsWith(repo + sep), 'SDK project must be outside the repository');
  mkdirSync(actual);
  const src = join(actual, 'src');
  const assets = join(actual, 'assets');
  mkdirSync(src);
  mkdirSync(assets);
  for (const file of ['water.h', 'preview.h', 'sdk-entry.c', ...implementation(variant),
    ...(variant === 'C' ? [] : ['ink-player.h'])]) {
    cpSync(join(source, file), join(src, file.endsWith('/app.c') ? 'app.c' : file));
  }
  materialize(variant, app, src, assets, glyphApps);
  writeFileSync(join(assets, 'INTER-OFL.txt'), displayNotice);
  writeFileSync(join(actual, 'note-app.json'), JSON.stringify({
    source_dirs: ['src'], include_dirs: ['src'], heap_bytes: limits.defaultHeap, wasm_stack_bytes: 32768,
  }, null, 2) + '\n');
}

const startTime = Date.UTC(2026, 11, 17, 15, 59);
const events = { start: 0, redraw: 1, up: 2, down: 3, ok: 4, tick: 5, suspend: 6, close: 7 };
const scenario = [
  { name: '冷启动', steps: ['start'] },
  { name: '加一', steps: ['ok'] },
  { name: '撤销', steps: ['down', 'ok', 'ok'] },
  { name: '改目标', steps: ['down', 'ok'] },
  { name: '断网保存', steps: ['up', 'up', 'ok', 'up', 'ok', 'close', 'start'] },
  { name: '跨日', steps: ['tick', 'tick'], advance: 60000 },
  { name: '更新', steps: ['ok', 'close', 'start'], version: 2 },
  { name: '回退', steps: ['close', 'start'], version: 1 },
];
let now = startTime;
function reference() {
  const host = { now: () => now, load: () => state, save: (_id, data) => { state = data; writes++; } };
  const expected = [];
  let state = null, runtime, writes = 0, version = 1;
  now = startTime;
  for (const { steps, advance = 0, version: incoming = version } of scenario) {
    now += advance;
    for (const event of steps) {
      if (event === 'close') continue;
      if (event === 'start') runtime = createUnifiedRuntime(incoming === 1 ? v1 : v2, host);
      else if (event === 'tick') runtime.tick();
      else runtime.key(event);
      const { focus, count, target, blocks } = runtime.screen();
      const labels = ['header', 'metric', 'progress', 'text'].map(type => blocks.find(b => b.type === type)?.text ?? '');
      labels.push(...blocks.find(b => b.type === 'actionList').items.map(item => item.label));
      expected.push({ state: JSON.parse(state), display: { focus, count, target, labels }, writes });
    }
    version = incoming;
  }
  return expected;
}
function staticSize(path) {
  const darwin = process.platform === 'darwin';
  const output = run('size', [darwin ? '-m' : '-A', path]);
  const lines = output.split('\n');
  const section = darwin ? /^\s*Section (?:\(__\w+, )?(__\w+)\)?:\s+(\d+)/ : /^\s*(\.\S+)\s+(\d+)/;
  const data = lines.map(line => section.exec(line)).filter(Boolean);
  assert.ok(data.length, 'missing section sizes from size: ' + output);
  const included = darwin ? /^__(const|cstring|data|bss|common|literal\d+)$/ : /^\.(rodata|data|bss)(\.|$)/;
  return data.reduce((sum, [, name, length]) => sum + (included.test(name) ? Number(length) : 0), 0);
}
function build(variant, version, dir) {
  mkdirSync(dir);
  materialize(variant, version === 1 ? v1 : v2, dir, dir, variant === 'A' ? [v1, v2] : undefined);
  const driver = join(dir, 'water');
  const objects = implementation(variant).map((file, i) => {
    const output = join(dir, 'app-' + i + '.o');
    run('clang', [...flags, '-I', source, '-I', dir, '-c', join(source, file), '-o', output]);
    return output;
  });
  run('clang', [...flags, ...objects, join(source, 'host-replay.c'), '-o', driver]);
  return {
    driver, asset: variant === 'A' ? join(dir, 'water-tracker.ink') : null,
    objectBytes: objects.reduce((sum, path) => sum + statSync(path).size, 0),
    binaryBytes: statSync(driver).size,
    staticBytes: objects.reduce((sum, path) => sum + staticSize(path), 0),
  };
}
function native(buildInfo, stateDir, input, mode = 'replay') {
  return run(buildInfo.driver, [stateDir, mode, ...(buildInfo.asset ? [buildInfo.asset] : [])], { input })
    .trim().split('\n').map(line => line === 'rejected' ? line : JSON.parse(line));
}
function event(name, time = startTime) {
  return events[name] + ' ' + time + '\n';
}
function replay(builds, stateDir) {
  const history = [];
  const metadata = [];
  let batch = '', version = 1, totalWrites = 0;
  now = startTime;
  function finish() {
    const output = native(builds[version - 1], stateDir, batch);
    metadata.push(output.pop());
    history.push(...output.map(record => ({ ...record, writes: record.writes + totalWrites })));
    totalWrites = history.at(-1).writes;
    batch = '';
  }
  for (const { steps, advance = 0, version: incoming = version } of scenario) {
    now += advance;
    for (const key of steps) {
      if (key === 'start' && version !== incoming) {
        finish();
        version = incoming;
      }
      batch += event(key, now);
    }
  }
  finish();
  return { history, metadata };
}
function compare() {
  const scratch = mkdtempSync(join(tmpdir(), 'note4-m3-'));
  try {
    const expected = reference();
    const sharedDisk = join(scratch, 'app-data');
    mkdirSync(sharedDisk);
    const packages = {};
    const outputs = {};
    for (const variant of Object.keys(variants)) {
      const first = build(variant, 1, join(scratch, variant + '1'));
      const second = variant === 'A' ? { ...first, asset: join(scratch, 'a-v2.ink') } :
        build(variant, 2, join(scratch, variant + '2'));
      if (variant === 'A') writeFileSync(second.asset, inkDefinition(v2));
      packages[variant] = [first, second];
    }
    for (const variant of Object.keys(variants)) {
      const builds = packages[variant];
      const result = replay(builds, sharedDisk);
      assert.deepEqual(result.history.map(({ pixels, ...values }) => values), expected, variant + ' vs M2');
      assert.ok(result.metadata.every(row => row.appId === ids[variant] && row.maxIo <= 2048));
      for (const prior of Object.values(outputs)) assert.deepEqual(result.history, prior.history);
      outputs[variant] = result;
    }

    const names = [];
    for (const variant of Object.keys(variants)) {
      const file = join(sharedDisk, ids[variant] + '.bin');
      names.push(file);
      assert.equal(statSync(file).size, 696);
      const isolated = join(scratch, 'test-' + variant);
      mkdirSync(isolated);
      const valid = packages[variant][0];
      const fault = native(valid, isolated, event('start') + event('ok'), 'failed-write');
      assert.deepEqual(fault[1], fault[0]);
      writeFileSync(join(isolated, ids[variant] + '.bin'), 'broken state');
      assert.deepEqual(native(valid, isolated, event('start'), 'reject'), ['rejected']);
      assert.equal(readFileSync(join(isolated, ids[variant] + '.bin'), 'utf8'), 'broken state');
    }
    assert.equal(new Set(names).size, 3);
    const invalidAsset = join(scratch, 'invalid.ink');
    writeFileSync(invalidAsset, Buffer.from('INK1'));
    assert.deepEqual(native({ ...packages.A[0], asset: invalidAsset }, sharedDisk, event('start'), 'reject'), ['rejected']);

    const titleAsset = join(scratch, 'title.ink');
    const titleFrame = title => {
      const app = structuredClone(v1);
      app.components.find(block => block.type === 'header').text = title;
      writeFileSync(titleAsset, inkDefinition(app));
      return native({ ...packages.A[0], asset: titleAsset }, sharedDisk, event('start'))[0].pixels;
    };
    for (const length of [9, 18]) {
      const prefix = '喝'.repeat(length - 1);
      assert.notEqual(titleFrame(prefix + '水'), titleFrame(prefix + '录'), 'last title glyph at length ' + length);
    }
    console.log('ok Next title: frame includes the final glyph at 9 and 18 Chinese characters');

    let index = 0;
    scenario.forEach(({ name, steps }, i) => {
      index += steps.filter(key => key !== 'close').length;
      const { state, display } = expected[index - 1];
      console.log('ok %s %s: A/B/C = M2, %d / %d, focus %d, history %d',
        String(i + 1).padStart(2, '0'), name, state.count, display.target, display.focus, state.history.length);
    });
    console.log('ok bounds: isolated app IDs, no network port, rejected corrupt state/asset, failed writes leave state unchanged, heap released');
    console.log('Limits: file I/O 2048 B; default/max heap %d/%d B; .zxa %d B (not measured)',
      limits.defaultHeap, limits.maxHeap, limits.zxa);
    console.log('Variant | State/display | Objects v1 B | Host binary v1 B | Definition v1/v2 B | Static v1 B | Peak heap B | Max I/O B');
    console.log('--- | --- | ---: | ---: | ---: | ---: | ---: | ---:');
    for (const variant of Object.keys(variants)) {
      const [first] = packages[variant];
      const { metadata } = outputs[variant];
      const heap = Math.max(...metadata.map(row => row.peakHeap));
      const maxIo = Math.max(...metadata.map(row => row.maxIo));
      const payload = variant === 'A' ? packages.A.map(info => statSync(info.asset).size) :
        [metadata[0].embedded, metadata[1].embedded];
      assert.ok(heap < limits.defaultHeap);
      console.log('%s | 100%% | %d | %d | %s | %d | %d | %d', variant,
        first.objectBytes, first.binaryBytes, payload.join('/'), first.staticBytes, heap, maxIo);
    }
    console.log('M3 PASS: 8/8 scenarios, %d state/display checkpoints per variant; Host C only.', expected.length);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === '--prepare-sdk') {
    const [variant, version, path] = args;
    assert.ok(['1', '2'].includes(version));
    prepareSdkProject(variant, version === '1' ? v1 : v2, path, variant === 'A' ? [v1, v2] : undefined);
    console.log('Prepared %s v%s (%s), no SDK files copied.', variant, version, ids[variant]);
  } else if (mode === '--wasm-fixture' && !args.length) console.log(JSON.stringify({ids, startTime, scenario, expected: reference()}));
  else if (mode === undefined) compare();
  else throw new Error('Expected no arguments, --wasm-fixture, or --prepare-sdk A|B|C 1|2 <new-project-directory>');
}
