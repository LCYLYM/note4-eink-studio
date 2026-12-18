import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {preflightVirtualProject} from '../shared/unified-app/eink-preflight.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(await readFile(join(root, 'examples/benchmarks.generated.json'), 'utf8'));
assert.deepEqual(catalog.map(item => item.id), ['sokoban-v22', 'dungeon-v22', 'pomodoro-v22']);
for (const {id, files} of catalog) assert.deepEqual(preflightVirtualProject(files), [], id);
console.log('ok benchmarks: all three virtual projects have zero preflight diagnostics');

const files = js => ({'manifest.json': '{}', 'project.md': '# Preflight', 'src/ui.js': js});
const modern = files([
  '// let nope = () => `class async`; for(;;){}',
  'var text = "const a = `x`; \\"quoted\\"";',
  '/* async function fake() {}',
  '   while(true) {} await ghost */',
  "var escaped = 'escaped \\' quote and class F';",
  'var re = /[\\/]`let x=>class C async function/;',
  'if (re) /let x=>class C/.test(text);',
  'let count = 1;',
  'const base = 2;',
  'var fn = () => base;',
  'var formatted = `hello const ${count}`;',
  'class Example {}',
  'async function load() {',
  '  await fetch("x");',
  '}',
  'var later = async value => value;',
].join('\r\n'));
const expected = [
  [8, 'es5-let'], [9, 'es5-const'], [10, 'es5-arrow'], [11, 'es5-template'],
  [12, 'es5-class'], [13, 'es5-async'], [14, 'es5-await'], [16, 'es5-async'], [16, 'es5-arrow'],
];
const diagnostics = preflightVirtualProject(modern);
assert.deepEqual(diagnostics.map(({line, code}) => [line, code]), expected);
assert.ok(diagnostics.every(({file, message}) => file === 'src/ui.js' && message.includes('ES5')));
assert.deepEqual(preflightVirtualProject(Object.fromEntries(Object.entries(modern).reverse())), diagnostics);
assert.deepEqual(preflightVirtualProject(files([
  'var async = 1, await = 2; var o = {"async": 3, class: 4}; o.class = async;',
  'var value = (await + 3) / 2;',
  'function done() {} /let x=>class C/.test("class");',
  'if (value) { /abc/.test("x"); } /const reb = `x`/.test("x");',
  'label: {} /let x=>class C/.test("ok");',
].join('\n'))), []);
assert.deepEqual(preflightVirtualProject(files('var of = 4; var value = of / 2; let x = 1;')).map(hint => hint.code), ['es5-let']);
assert.deepEqual(preflightVirtualProject(files('async function f(){ await /let x=>class C/.test(s); }')).map(hint => hint.code),
  ['es5-async', 'es5-await']);
console.log('ok syntax: exact file and CRLF line locations; strings, comments, and regex literals are ignored');

const afterStatements = files([
  'var value = 1',
  "function done() {} /['`]/.test('x');",
  'let count = 1',
  "{ value++; } /[`\"]/ .test('x');",
  'const base = 2;',
].join('\n'));
assert.deepEqual(preflightVirtualProject(afterStatements).map(({file, line, code}) => [file, line, code]),
  [['src/ui.js', 3, 'es5-let'], ['src/ui.js', 5, 'es5-const']]);
const division = files([
  'var a = function ()',
  '{} / 2; let x = 1;',
  'var b = {} / 2; const y = 2;',
  'var c = a / 2 + 4 / 2 + (4) / 2 + [4][0] / 2; var f = () => 1;',
].join('\n'));
assert.deepEqual(preflightVirtualProject(division).map(({line, code}) => [line, code]),
  [[2, 'es5-let'], [3, 'es5-const'], [4, 'es5-arrow']]);
console.log('ok review: regex literals after semicolon-free statements preserve later diagnostics; expression slashes remain division');

assert.deepEqual(preflightVirtualProject(files('while /* guard? */ (true) {}\nfor ( ; ; ) {}')).map(({line, code}) => [line, code]),
  [[1, 'unguarded-loop'], [2, 'unguarded-loop']]);
assert.deepEqual(preflightVirtualProject(files('function f(){ while (true) { break; } }')), []);
assert.deepEqual(preflightVirtualProject(files('function f(){ for (;;) { return; } }')), []);
assert.equal(preflightVirtualProject(files('while (true) { var s = "break; return;"; /return/.test(s); }'))[0]?.code, 'unguarded-loop');
assert.deepEqual(preflightVirtualProject({}).map(({file, code}) => [file, code]),
  [['manifest.json', 'missing-file'], ['project.md', 'missing-file']]);
const size = count => preflightVirtualProject({...files(''), 'data.json': '字'.repeat(count)}).map(hint => hint.code);
assert.deepEqual(size(38000), []);
assert.deepEqual(size(40000), ['size-near-limit']);
assert.deepEqual(size(44000), ['size-limit']);
console.log('ok hygiene: both loop forms, exits, missing files, and UTF-8 budget thresholds');

const temp = await mkdtemp(join(tmpdir(), 'note-v27-'));
try {
  const opts = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  const outfile = join(temp, 'check.mjs');
  await Promise.all([
    build({...opts, outfile, entryPoints: [join(root, 'server/src/vm-check.ts')]}),
    build({...opts, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {checkJs, runPlaytest} = await import(pathToFileURL(outfile));
  const broken = {js: {files: files('// old project\nconst bad = 1;')}};
  await assert.rejects(checkJs(broken), error =>
    /src\/ui\.js:2:/.test(error.message) && /预检提示：\nsrc\/ui\.js:2 const/.test(error.message) &&
    error.message.split('预检提示：').length === 2);
  const source = 'function on_start(){ui.clear(15);ui.rect(1,1,4,4,0);ui.present();}\nfunction on_key(k){}';
  const steps = [{type: 'key', key: 'ok'}];
  const legacy = await runPlaytest({js: {source}}, steps);
  assert.equal(legacy.ok, false);
  assert.match(legacy.error, /Frozen Playtest frame/);
  assert.doesNotMatch(legacy.error, /预检提示/);
  const virtual = {js: {files: {'src/ui.js': source}}};
  const failed = await runPlaytest(virtual, steps);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Frozen Playtest frame: expected screen change\n预检提示：\nmanifest\.json:1/);
  const passed = await runPlaytest(virtual, [{...steps[0], expect: {changed: false}}]);
  assert.equal(passed.ok, true);
  assert.equal(passed.error, undefined);
  console.log('ok WASM check: virtual compile and failing replay include hints; successful replay and legacy errors are unchanged');
} finally {
  await rm(temp, {recursive: true, force: true});
}
console.log('V2.7 PASS: dependency-free virtual preflight and VM failure hints.');
