import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {createApiAdapter} from '../web/api-adapter.js';
import {adapterSdkStatus} from '../web/sdk-compat.js';
import {adapterResponseMatches, publicAdapter} from '../web/public-adapters.js';
import {bundleProject, editProjectFile, projectTree, readProjectFile, resolveBundleLine} from '../shared/unified-app/virtual-project.mjs';

const files = {
  'ui.js': 'function on_start(){\n  ui.clear(15);\n  ui.rect(20,20,score,30,0);\n  ui.present();\n}\nfunction on_key(k){score++;on_start();}',
  'logic.js': 'score = score * data.multiplier;',
  'levels.json': '[{"id":1},\n{"id":2}]',
  'project.md': '守住分数规则\n',
  'state.js': 'var score = levels.length * 10;',
  'data.json': '{"multiplier":2, "separator":"\u2028"}',
  'tests/playtest.json': '{"cases":[{"id":"cold-start","regression":false,"steps":[{"type":"key","key":"ok"}]}]}',
};
const legacy = 'function on_start(){}\r\nfunction on_key(k){}';
assert.equal(bundleProject({source: legacy}).source, legacy);
assert.equal(resolveBundleLine(bundleProject({source: legacy}), 2).line, 2);
const bundle = bundleProject({files});
assert.deepEqual(bundleProject({files: Object.fromEntries(Object.entries(files).reverse())}), bundle);
assert.deepEqual(bundle.spans.map(span => span.path), ['data.json', 'levels.json', 'state.js', 'logic.js', 'ui.js']);
const sandbox = {ui: {clear() {}, rect() {}, present() {}}};
vm.runInNewContext(bundle.source + '\non_start();', sandbox);
assert.equal(sandbox.score, 40);
assert.equal(sandbox.data.separator, '\u2028');
const uiStart = bundle.spans.find(span => span.path === 'ui.js').start;
assert.deepEqual(resolveBundleLine(bundle, uiStart + 2), {path: 'ui.js', line: 3});
assert.equal(resolveBundleLine(bundle, uiStart - 1), null);
assert.equal(resolveBundleLine(bundle, 1.5), null);
assert.throws(() => bundleProject({files: {}}), /virtual files/);
assert.throws(() => bundleProject({files: {'project.md': ''}}), /executable/);
assert.throws(() => bundleProject({files: {...files, 'logic.js': '\nlet x = 1;'}}), /logic\.js:2/);
assert.throws(() => bundleProject({files: {...files, 'data.json': 'x'}}), /data\.json: invalid JSON/);
assert.throws(() => projectTree({...files, '../bad.js': ''}), /Invalid virtual file/);
assert.throws(() => projectTree({...files, 'project.md': '水'.repeat(1366)}), /4 KiB/);
assert.throws(() => projectTree({...files, 'state.js': 'x'.repeat(131072)}), /128 KiB/);
assert.throws(() => projectTree(Object.fromEntries(Array.from({length: 13}, (_, i) => [i + '.js', '']))), /12 virtual files/);
console.log('ok bundle: unchanged legacy bytes, deterministic ES5/data order, line mapping and rejected limits/syntax');

assert.deepEqual(readProjectFile(files, 'project.md', 1, 1), {path: 'project.md', start: 1, end: 1, total_lines: 2, text: '守住分数规则'});
assert.equal(readProjectFile({'project.md': ''}, 'project.md').text, '');
assert.throws(() => readProjectFile(files, 'missing.js'), /Unknown/);
assert.throws(() => readProjectFile(files, 'ui.js', 0, 1), /range/);
assert.deepEqual(readProjectFile(files, 'project.md', 1, 200), readProjectFile(files, 'project.md'));
assert.throws(() => readProjectFile(files, 'project.md', 3, 4), /range/);
assert.throws(() => readProjectFile(files, 'project.md', 1, 201), /range/);
const edited = editProjectFile(files, 'logic.js', 'data.multiplier', '3');
assert.equal(edited['logic.js'], 'score = score * 3;');
assert.equal(files['logic.js'], 'score = score * data.multiplier;');
assert.throws(() => editProjectFile(files, 'logic.js', 'score', 'other'), /exactly once/);
assert.throws(() => editProjectFile(files, 'logic.js', '', 'other'), /targeted edit/);
const windowsFiles = {'logic.js': 'head\r\nvar score = 1;\r\nscore++;\r\ntail\n'};
const selected = readProjectFile(windowsFiles, 'logic.js', 2, 3).text;
assert.equal(selected, 'var score = 1;\nscore++;');
assert.equal(editProjectFile(windowsFiles, 'logic.js', selected, 'var score = 2;\nscore += 2;')['logic.js'],
  'head\r\nvar score = 2;\r\nscore += 2;\r\ntail\n');
assert.equal(editProjectFile(windowsFiles, 'logic.js', selected.replace('\n', '\r\n'), '')['logic.js'], 'head\r\n\r\ntail\n');
assert.throws(() => editProjectFile({'logic.js': 'a\r\nb\na\nb'}, 'logic.js', 'a\nb', 'c'), /exactly once/);
assert.throws(() => editProjectFile(windowsFiles, 'logic.js', 'missing\nscore++;', 'c'), /exactly once/);
console.log('ok line endings: LF read slices edit CRLF files without rewriting untouched bytes; mixed duplicates rejected');
for (const eol of ['\n', '\r\n', '\r']) {
  const jsonFiles = {...files, 'data.json': ['{', '  "separator": "before"', '}'].join(eol)};
  const payload = '前\u2028中\u2029后';
  const withSeparators = editProjectFile(jsonFiles, 'data.json', '"before"', JSON.stringify(payload));
  assert.equal(withSeparators['data.json'], jsonFiles['data.json'].replace('before', payload));
  assert.equal(vm.runInNewContext(bundleProject({files: withSeparators}).source + '\ndata.separator;'), payload);
  const excerpt = readProjectFile(withSeparators, 'data.json', 2, 2);
  assert.equal(excerpt.total_lines, 3);
  assert.equal(excerpt.text, '  "separator": ' + JSON.stringify(payload));
  const removed = editProjectFile(withSeparators, 'data.json', excerpt.text, '  "separator": "again"');
  assert.deepEqual(JSON.parse(removed['data.json']), {separator: 'again'});
  assert.throws(() => editProjectFile(withSeparators, 'data.json', '前\n中\n后', 'incorrect match'), /exactly once/);
}
const jsSeparator = {'logic.js': 'var a=1;\u2028var b=2;\u2029'};
const jsRead = readProjectFile(jsSeparator, 'logic.js', 1, 2);
assert.equal(jsRead.total_lines, 3);
assert.equal(jsRead.text, 'var a=1;\u2028var b=2;');
assert.equal(editProjectFile(jsSeparator, 'logic.js', jsRead.text, 'var a=3;\u2028var b=2;')['logic.js'], 'var a=3;\u2028var b=2;\u2029');
console.log('ok Unicode separators: targeted JSON edits preserve literal U+2028/U+2029 under LF, CRLF and CR');

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note-v22-m4-'));
let storage;
try {
  const outfile = join(temp, 'core.mjs');
  await build({stdin: {contents: [
    "export {Platform} from './server/src/index.ts';",
    "export {defaults, Spec} from './server/src/compiler.ts';",
    "export {runAgent} from './server/src/agent.ts';",
    "export {compactContext} from './server/src/context.ts';",
    "export {runCheckDirect} from './server/src/vm-check.ts';",
    "export {JS_LAYOUT_RECIPES} from './server/src/js-templates.ts';",
    "export {taskSkills} from './server/src/skills.ts';",
    "export * from './server/src/project-agent.ts';",
  ].join('\n'), resolveDir: root}, outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24',
  loader: {'.wasm': 'binary'}});
  const {Platform, defaults, Spec, runAgent, compactContext, runCheckDirect, JS_LAYOUT_RECIPES, taskSkills, createPlan, advancePlan,
    trackProjectError, validateSuggestions, hashProjectFiles, pruneDeviceRevisions} = await import(pathToFileURL(outfile));
  const sample = defaults('js');
  assert.equal(Spec.parse({...sample, js: {...sample.js, source: legacy}}).js.source, legacy);
  delete sample.js.source;
  sample.js.files = files;
  assert.equal(Spec.parse(sample).js.source, bundle.source);
  const verified = await runCheckDirect(Spec.parse(sample));
  assert.equal(verified.finish_gate_passed, true);
  const badFiles = {...files, 'ui.js': files['ui.js'].replace('ui.rect(', 'missingFunction(')};
  const broken = Spec.parse({...sample, js: {...sample.js, font: 'sans', files: badFiles}});
  await assert.rejects(runCheckDirect(broken), /Virtual source: ui\.js:3/);
  console.log('ok WASM: actual NOTE4 VM runs the bundle and maps a runtime error through the font preamble');

  const uiSpec = (source) => {
    const spec = defaults('js');
    return {...spec, js: {...spec.js, source}};
  };
  const uiApp = (drawing, hooks = 'function on_key(){on_start();}') =>
    uiSpec('function on_start(){ui.clear(15);' + drawing + ';ui.present();}' + hooks);
  for (const draw of [
    'ui.rbox(390,40,11,16,3,0,1)',
    'ui.grad(0,0,401,300,0,15,0)',
    'ui.circle(394,30,6,0)',
    'ui.line(10,30,399,30,0,2)',
    'ui.text(384,285,"中",1,0)',
  ]) {
    await assert.rejects(runCheckDirect(uiApp(draw)), /on_start: out-of-bounds drawing near x=\d+, y=\d+ on the 400x300 screen/, draw);
  }
  const edge = await runCheckDirect(uiApp('ui.grad(0,0,400,300,0,15,0);ui.rbox(390,30,10,15,3,15,1);ui.line(0,50,399,50,15,1);ui.circle(394,30,5,15)'));
  assert.equal(edge.finish_gate_passed, true);
  await assert.rejects(runCheckDirect(uiApp('ui.rect(20,20,50,30,0)', 'function on_key(k){if(k==="up")ui.circle(394,30,6,0);else on_start();}')),
    /on_key\('up'\): out-of-bounds drawing near x=400, y=24/);
  await assert.rejects(runCheckDirect(uiApp('ui.rect(20,20,50,30,0);ui.tick(1000)',
    'function on_key(){on_start();}function on_tick(){ui.grad(0,0,400,301,0,15);}')),
    /on_tick: out-of-bounds drawing.*y=300/);
  await assert.rejects(runCheckDirect(uiApp('ui.rect(20,20,50,30,0);net.request({key:"data",url:"https://example.invalid/"})',
    'function on_key(){ui.present();}function on_net(k,s){if(s===200)ui.text(16,279,"一段必须换行的文字",1,0,32);}'),
    {data: {status: 200}}), /on_net\('data',200\) \[mock_net\]: out-of-bounds drawing/);

  const helpers = JS_LAYOUT_RECIPES.split('\n').filter(line => line.startsWith('function ')).join('\n');
  const example = JS_LAYOUT_RECIPES.split('\n').find(line => line.startsWith('例 A')).split('：')[1];
  const fitted = await runCheckDirect(uiApp(
    "var time='10:00',running=false;" + example.replace('ui.present();', '') +
      "block(30,160,340,50,'" + '一段很长的说明'.repeat(20) + "',0)",
    helpers + 'function on_key(){on_start();}',
  ));
  assert.equal(fitted.finish_gate_passed, true, fitted.layout_errors?.join('\n'));
  console.log('ok screen fit: clipped primitives, wrapped text, and tick/key/network callbacks fail with coordinates; exact edges and prompt helpers pass');

  const storageHost = createStorage(':memory:');
  storage = storageHost;
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const capabilities = await platform.fetch(new Request('http://localhost/api/capabilities')).then(response => response.json());
  const sdkPrompt = taskSkills('js')[1].text;
  assert.ok(sdkPrompt.includes(capabilities.sdk.template + ' ABI' + capabilities.sdk.abi));
  for (const {namespace, signatures} of capabilities.sdk.apis) {
    for (const signature of signatures) assert.ok(sdkPrompt.includes(namespace + '.' + signature));
  }
  console.log('ok SDK: capability discovery and Agent prompt use the VM SDK manifest');
  const registeredApp = uiApp('ui.rect(20,20,50,30,0);net.request({key:"data",url:"https://api.github.com/repos/owner/repo"})',
    'function on_key(){ui.present();}function on_net(){}');
  registeredApp.js.conn_mode = 'public';
  const fixture = {data: {status: 200, body: {full_name: 'owner/repo', stargazers_count: 5}}};
  assert.equal((await runCheckDirect(registeredApp, fixture)).mock_net_tested, 1);
  await assert.rejects(runCheckDirect(registeredApp, {data: {status: 200, body: {}}}), /Invalid fixture for github_repo/);
  await assert.rejects(runCheckDirect({...registeredApp, js: {...registeredApp.js,
    source: registeredApp.js.source.replace('api.github.com', 'example.invalid')}}, fixture), /Unregistered public API.*lookup_public_api/);
  assert.ok(capabilities.public_adapters.every(adapter => sdkPrompt.includes(adapter.id)));
  const stock = await platform.fetch(new Request('http://localhost/api/templates/stock')).then(response => response.json());
  const symbols = ['sh510300', 'sh600036', 'sh600519'];
  const stockBody = symbol => ({data: {[symbol]: {qfqday: [
    ['2026-11-18', '11', '12', '14', '10', '200'], ['2026-11-19', '12', '14', '15', '11', '300'],
  ]}}});
  const stockUrl = symbol => 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,60,qfq';
  const fetchStock = createApiAdapter({fetcher: async url => Response.json(stockBody(new URL(url).searchParams.get('param').split(',')[0]))});
  const stockRequest = url => fetchStock({url, method: 'GET', headers: {}, registered: true});
  assert.deepEqual((await Promise.all(symbols.map(symbol => stockRequest(stockUrl(symbol))))).map(r => r.status), [200, 200, 200]);
  assert.deepEqual(JSON.parse((await stockRequest(stockUrl(symbols[0]))).body), stockBody(symbols[0]));
  assert.equal((await stockRequest(stockUrl('sh000001'))).error, 'rate-limit');
  assert.equal((await stockRequest('https://web.ifzq.gtimg.cn/other')).error, 'unregistered-api');
  const stockApp = defaults('js');
  Object.assign(stockApp.js, {source: stock.source, refresh: stock.refresh, conn_mode: stock.conn_mode});
  assert.equal((await runCheckDirect(stockApp, Object.fromEntries(symbols.map((symbol, i) =>
    ['k' + i, {body: stockBody(symbol)}])))).mock_net_tested, 3);
  const stockScreen = async status => (await runCheckDirect(stockApp, Object.fromEntries(symbols.map((symbol, i) =>
    ['k' + i, {status, body: stockBody(symbol)}])))).mock_screen_sketch;
  const staleScreen = await stockScreen(adapterSdkStatus({status: 200, stale: true}));
  assert.ok(staleScreen);
  assert.notEqual(staleScreen, await stockScreen(404));
  console.log('ok review: stock renders cached quotes but rejects the same payload on HTTP 404');
  const stockStore = new Map();
  const stockLabels = [];
  let stockTime = Date.UTC(2026, 10, 19, 1, 30);
  const stockRuntime = vm.createContext({
    Date: {now: () => stockTime},
    ui: {text: (_x, _y, value) => stockLabels.push(value), clear() {}, rect() {}, present() {}},
    store: {get: key => stockStore.get(key), set: (key, value) => stockStore.set(key, value)},
    quote: JSON.stringify(stockBody(symbols[0])),
    staleStatus: adapterSdkStatus({status: 200, stale: true}),
  });
  vm.runInContext(stock.source, stockRuntime);
  vm.runInContext('on_net("k0",staleStatus,quote)', stockRuntime);
  assert.ok(stockStore.has('k0'));
  assert.equal(stockStore.has('at'), false);
  vm.runInContext('on_net("k0",200,quote)', stockRuntime);
  assert.equal(JSON.parse(stockStore.get('at')), '09:30');
  stockTime += 60000;
  vm.runInContext('on_net("k0",staleStatus,quote)', stockRuntime);
  assert.equal(JSON.parse(stockStore.get('at')), '09:30');
  assert.ok(stockLabels.includes('离线 09:30'));
  console.log('ok review: stale stock quotes render without creating or advancing the last fresh timestamp');
  for (const [url, body] of [
    ['https://open.er-api.com/v6/latest/CNY', {rates: {USD: 0.14}}],
    ['https://uapis.cn/api/v1/misc/hotboard?type=weibo', {list: []}],
    ['https://v2.xxapi.cn/api/oilPrice', {data: []}],
    ['https://v2.xxapi.cn/api/horoscope?type=aries&time=today', {data: {}}],
    ['https://v2.xxapi.cn/api/history', {data: []}],
  ]) {
    const adapter = publicAdapter({url, method: 'GET'});
    assert.ok(adapter && adapterResponseMatches(adapter, JSON.stringify(body)), url);
    assert.equal(adapterResponseMatches(adapter, '{}'), false);
  }
  console.log('ok review: public gallery endpoints are registered and stock preview and WASM accept all three requests');
  let now = 0, status = 200;
  const fetchRemoved = createApiAdapter({now: () => now, fetcher: async () => {
    if (!status) throw Error('Offline');
    return Response.json(stockBody(symbols[0]), {status});
  }});
  const removedRequest = () => fetchRemoved({url: stockUrl(symbols[0]), method: 'GET', headers: {}, registered: true});
  assert.equal((await removedRequest()).status, 200);
  assert.equal((await removedRequest()).status, 200);
  now += 60000;
  status = 404;
  assert.equal((await removedRequest()).status, 404);
  assert.deepEqual(await removedRequest(), {status: 0, body: '', error: 'rate-limit', state: 'unavailable', adapter_id: 'tencent_stock_kline'});
  now += 60000;
  status = 0;
  assert.deepEqual(await removedRequest(), {status: 0, body: '', error: 'network', state: 'unavailable', adapter_id: 'tencent_stock_kline'});
  console.log('ok review: rejected adapter resources are not served from cache on rate-limited or offline retries');
  for (const transient of [408, 429]) {
    status = 200;
    now += 60000;
    const fresh = await removedRequest();
    status = transient;
    now += 60000;
    const stale = {status: 200, body: fresh.body, stale: true, error: 'http', state: 'stale',
      adapter_id: 'tencent_stock_kline', last_success_at: fresh.last_success_at};
    assert.deepEqual(JSON.parse(fresh.body), stockBody(symbols[0]));
    assert.deepEqual(await removedRequest(), stale);
    assert.deepEqual(await removedRequest(), stale);
    status = 0;
    now += 60000;
    assert.deepEqual(await removedRequest(), {...stale, error: 'network'});
  }
  console.log('ok review: HTTP 408/429 preserve valid cached data and serve it as stale');
  for (const [url, data, kind] of [
    ['https://api.open-meteo.com/v1/forecast?latitude=40&longitude=-75&current=temperature_2m', {current: {}}, 'public'],
    ['https://api.github.com/repos/a/b', {full_name: 'a/b', stargazers_count: 1}, 'public'],
    ['https://open.er-api.com/v6/latest/CNY', {rates: {USD: 0.14}}, 'public'],
    ['https://api.sunrise-sunset.org/json?lat=40&lng=-75&formatted=0', {results: {}}, 'custom'],
  ]) {
    const req = {url, method: 'GET', registered: true}, policy = publicAdapter(req);
    assert.equal(policy.kind, kind);
    let time = 0, code = 0;
    const request = createApiAdapter({now: () => time, fetcher: async (_url, init) => {
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      if (!code) throw Error('offline');
      return Response.json(data, {status: code});
    }});
    assert.equal((await request(req)).state, 'unavailable');
    time += policy.minIntervalMs;
    code = 200;
    const fresh = await request(req);
    assert.equal(fresh.state, 'fresh');
    for (const failure of [408, 429, 503, 0]) {
      time += policy.minIntervalMs;
      code = failure;
      const stale = await request(req);
      assert.equal(stale.state, 'stale');
      assert.equal(stale.body, fresh.body);
      assert.equal(stale.last_success_at, fresh.last_success_at);
    }
    time += policy.maxAgeMs;
    const expired = await request(req);
    assert.equal(expired.state, 'expired');
    assert.equal(expired.body, '');
    time += policy.minIntervalMs;
    code = 200;
    assert.equal((await request(req)).state, 'fresh');
    time += policy.minIntervalMs;
    code = 403;
    assert.equal((await request(req)).state, 'denied');
    time += policy.minIntervalMs;
    code = 0;
    assert.equal((await request(req)).state, 'unavailable');
    const injected = {...req, url: url + (url.includes('?') ? '&' : '?') + 'token=not-a-real-key'};
    assert.equal((await request(injected)).state, 'denied');
  }
  console.log('ok V3.5 adapter matrix: three public and one custom, fresh/stale/expiry, 408/429, denial and no cache');
  const auth = {id: 'dev-user', works: null};
  const relayHint = '// RELAY_JSON: {"boxes":3,"label":"仓库"}';
  const relayFiles = {...files, 'state.js': '// padding\n'.repeat(9) + files['state.js'],
    'ui.js': relayHint + '\r\n' + files['ui.js']};
  async function relaySample(js) {
    const saved = platform.save(auth.id, {...sample, js});
    const response = await platform.fetch(new Request('http://localhost/api/works/' + saved.id + '/relay', {method: 'POST'}));
    assert.equal(response.status, 200);
    const {sample_payload, ai_doc} = await response.json();
    return {sample_payload, ai_doc};
  }
  assert.ok(Spec.parse({...sample, js: {...sample.js, files: relayFiles}}).js.source.split('\n').findIndex(line => line === relayHint) >= 8);
  const relay = await relaySample({...sample.js, files: relayFiles});
  assert.deepEqual(relay.sample_payload, {boxes: 3, label: '仓库'});
  assert.match(relay.ai_doc, /"boxes": 3/);
  const {files: _files, ...legacyJs} = sample.js;
  assert.deepEqual((await relaySample({...legacyJs, source: relayHint + '\n' + files['ui.js']})).sample_payload, relay.sample_payload);
  const fallback = await relaySample({...sample.js, files: {...relayFiles, 'ui.js': '\n'.repeat(8) + relayFiles['ui.js']}});
  assert.equal(fallback.sample_payload.boxes, undefined);
  console.log('ok Relay sample: virtual file headers survive bundling; legacy and no-header behavior preserved');
  const work = platform.save(auth.id, sample);
  const ref = {work_id: work.id, base_rev: work.rev};
  assert.equal((await platform.callTool('read_file', {...ref, path: 'project.md'}, auth)).text, files['project.md']);
  const write = await platform.callTool('edit_file', {...ref, path: 'logic.js', old: 'data.multiplier', new: '3'}, auth);
  await assert.rejects(platform.callTool('edit_file', {...ref, path: 'logic.js', old: '3', new: '4'}, auth), /Revision conflict/);
  const current = () => platform.work(auth.id, work.id);
  assert.equal(current().spec.js.files['logic.js'], edited['logic.js']);
  assert.equal(write.path, 'logic.js');
  assert.equal((await platform.callTool('get_work', ref, auth)).spec.js.source, undefined);
  console.log('ok file tools: authenticated work dispatch, inclusive slices, unique edits and stale-revision rejection');

  const staticSystem = '固定前缀\n  byte-stable';
  const results = [{tool: 'check_work', result: {ok: false, error: 'render regression'}},
    ...Array.from({length: 5}, (_, i) => ({tool: 'edit_file', result: {ok: true, rev: i, text: 'discard me'}})),
    {tool: 'read_file', result: {ok: true, text: 'discard large read'}}];
  const compacted = compactContext(staticSystem, {requirements: [{text: 'latest request'}]}, current(), [], results,
    [{role: 'assistant', content: 'discard stale draft'}]);
  assert.equal(compacted[0].content, staticSystem);
  const anchor = JSON.parse(compacted[1].content);
  assert.equal(anchor.project.project_md, files['project.md']);
  assert.deepEqual(anchor.project.files, projectTree(current().spec.js.files).files);
  assert.deepEqual(anchor.recent_results.map(x => x.result.rev), [1, 2, 3, 4]);
  assert.equal(anchor.last_error_or_regression.result.error, 'render regression');
  assert.doesNotMatch(compacted[1].content, /discard|function on_start/);
  assert.deepEqual(anchor.pinned_requirements, []);
  const multi = compactContext(staticSystem, {requirements: [
    ...Array.from({length: 12}, (_, i) => ({text: '约束 ' + i})),
    {text: '保留 三键操作\n' + '字'.repeat(400)}, {text: '增加胜利画面\n保留换行'},
  ]}, current(), [], results);
  const followupCheckpoint = JSON.parse(multi[1].content);
  assert.equal(followupCheckpoint.request, '增加胜利画面\n保留换行');
  assert.equal(followupCheckpoint.pinned_requirements.length, 11);
  assert.equal(followupCheckpoint.pinned_requirements[0], '约束 2');
  assert.equal(followupCheckpoint.pinned_requirements.at(-1), '保留 三键操作 ' + '字'.repeat(312));
  console.log('ok compaction: byte-stable system, current project.md/tree, four receipts and last regression only');

  const steps = [{id: 'logic', title: '关卡逻辑', verify_case: 'cold-start'}];
  const plan = createPlan(steps);
  assert.equal(plan[0].status, 'pending');
  const doing = advancePlan(plan, 'logic', 'start');
  assert.throws(() => advancePlan(doing, 'logic', 'verify'), /passing gate/);
  assert.equal(advancePlan(doing, 'logic', 'verify', true)[0].status, 'done');
  assert.throws(() => createPlan([]), /1–6/);
  assert.throws(() => createPlan([...steps, ...steps]), /Invalid/);
  for (const verify_case of ['', 'has spaces', '分数', 'x'.repeat(41)]) {
    assert.throws(() => createPlan([{...steps[0], verify_case}]), /Invalid plan verify_case/);
  }
  assert.equal(createPlan([{...steps[0], verify_case: 'finish_gate'}])[0].verify_case, 'finish_gate');
  const one = trackProjectError(undefined, 'failed');
  assert.equal(one.next_action, undefined);
  assert.match(trackProjectError(one, 'failed').next_action, /Switch strategy or shrink/);
  assert.equal(trackProjectError(one, 'different').count, 1);
  const suggestions = ['加入第三关', '记录最高分'];
  assert.deepEqual(validateSuggestions([]), []);
  assert.deepEqual(validateSuggestions(suggestions), suggestions);
  assert.throws(() => validateSuggestions(['水'.repeat(15)]), /14/);
  assert.throws(() => validateSuggestions(['一', '二', '三', '四']), /at most 3/);

  const tool = (name, args) => ({name, args});
  async function runRound(taskId, turns, parent_id, requirements, target = current(), message = '继续复杂应用') {
    const inputs = [];
    platform.router.backends = () => [{context_tokens: 32768, max_output_tokens: 4096}];
    platform.router.complete = async (_id, input) => {
      inputs.push(structuredClone(input));
      const next = turns.shift();
      assert.ok(next, 'Unexpected model call');
      if (next instanceof Error) throw next;
      const message = {role: 'assistant', content: typeof next === 'string' ? next : '',
        ...(typeof next === 'string' ? {} : {tool_calls: [{id: taskId + '-' + inputs.length, type: 'function',
          function: {name: next.name, arguments: JSON.stringify(next.args)}}]})};
      return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
    };
    const task = {id: taskId, owner: auth.id, work_id: target.id, base_rev: target.rev, state: 'queued',
      message, parent_id, requirements, steps: [], context: parent_id ? platform.get('task', parent_id).context : undefined};
    platform.put('task', task);
    await runAgent(platform, task, auth);
    assert.equal(turns.length, 0, platform.get('task', taskId).error);
    return {task: platform.get('task', taskId), inputs};
  }

  const greenRev = current().rev;
  const checkpoint = await runRound('green-task', [
    tool('plan', {steps}), tool('plan_step', {action: 'start', id: 'logic', base_rev: greenRev}),
    tool('plan_step', {action: 'verify', id: 'logic', base_rev: greenRev, next_suggestions: suggestions}), '完成。',
  ]);
  assert.equal(checkpoint.task.state, 'completed', checkpoint.task.error);
  assert.match(checkpoint.inputs[0].messages[0].content, /一整套UI和交互要你来设计好.*做好没有AI味的交互设计/);
  assert.ok(checkpoint.inputs[0].messages[0].content.includes(JS_LAYOUT_RECIPES));
  assert.equal(checkpoint.task.plan[0].status, 'done');
  const green = platform.get('revision_gate', work.id + ':' + greenRev + ':green');
  assert.equal(current().last_green_rev, greenRev);
  assert.equal(green.parent_rev, greenRev - 1);
  assert.deepEqual(green.next_suggestions, suggestions);
  assert.match(green.playtest_summary, /Playtest verify_case passed: cold-start/);
  assert.equal(green.files_hash, await hashProjectFiles({files: edited}));
  const draft = await runRound('draft-task', [
    tool('edit_file', {work_id: work.id, base_rev: greenRev, path: 'ui.js', old: 'ui.rect(', new: 'missingFunction('}),
    '完成。', '完成。', '完成。',
  ], 'green-task', [{text: '必须保留三键和本地存档'}, {text: '继续复杂应用'}]);
  assert.equal(draft.task.state, 'paused', draft.task.error);
  assert.match(draft.inputs[3].messages.at(-1).content, /Switch strategy or shrink/);
  assert.equal(draft.inputs[0].messages.length, 2);
  assert.deepEqual(draft.inputs[0].messages[0], checkpoint.inputs[0].messages[0]);
  assert.deepEqual(JSON.parse(draft.inputs[0].messages[1].content).pinned_requirements, ['必须保留三键和本地存档']);
  console.log('ok follow-up context: earlier user constraints reach the model without restoring old tool payloads');
  assert.equal(platform.get('revision_gate', work.id + ':' + current().rev + ':draft').gate_status, 'draft');
  assert.equal(current().last_green_rev, greenRev);
  assert.deepEqual(platform.get('revision_gate', green.id), green);
  const draftRev = current().rev;
  const response = await platform.fetch(new Request('http://localhost/api/works/' + work.id + '/restore', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rev: 'last_green', base_rev: draftRev}),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(current().spec.js.files, edited);
  assert.ok(current().rev > draftRev);
  assert.equal(current().last_green_rev, current().rev);
  const miniEdit = current();
  const miniChange = await runRound('finish-verified-edit', [
    tool('apply_changeset', {work_id: miniEdit.id, base_rev: miniEdit.rev,
      changes: [{path: 'project.md', action: 'edit', old: miniEdit.spec.js.files['project.md'],
        new: miniEdit.spec.js.files['project.md'] + '\n保留三键。'}]}),
    '已更新。',
  ], undefined, undefined, miniEdit, '给项目笔记补充三键约束。');
  assert.equal(miniChange.task.state, 'completed', miniChange.task.error);
  assert.match(JSON.stringify(miniChange.inputs[1].messages), /final verification is automatic/);
  assert.ok(miniChange.task.steps.some(step => step.tool === 'platform_final_check'));
  const source = 'function on_start(){ui.clear(15);ui.rect(16,16,60,30,0);ui.present();}function on_key(){on_start();}';
  const single = platform.save(auth.id, uiSpec(source));
  const autoRepair = await runRound('single-file-overflow-repair', [
    tool('edit_source', {work_id: single.id, base_rev: single.rev, edits: [{old_text: 'ui.rect(16,16,60,30,0)', new_text: 'ui.circle(399,30,6,0)'}]}),
    '完成。', '完成。',
    tool('edit_source', {work_id: single.id, base_rev: single.rev + 1, edits: [{old_text: 'ui.circle(399,30,6,0)', new_text: 'ui.circle(380,30,6,0)'}]}),
    '已修复。',
  ], undefined, undefined, single);
  assert.equal(autoRepair.task.state, 'completed', autoRepair.task.error);
  assert.equal(autoRepair.task.check.js.finish_gate_passed, true);
  assert.match(autoRepair.inputs[2].messages.at(-1).content, /deterministic-final-check.*on_start: out-of-bounds drawing near x=400, y=24/);
  const [boundsHint] = JSON.parse(autoRepair.inputs[2].messages.at(-1).content).fix_hints;
  assert.deepEqual([boundsHint.code, boundsHint.x, boundsHint.y], ['SCREEN_BOUNDS', 400, 24]);
  console.log('ok Agent repair: a legacy single-file draft cannot finish with off-screen artwork and receives actionable repair feedback');

  const starter = platform.save(auth.id, defaults('js'));
  const [start, key] = starter.spec.js.source.trimEnd().split('\n');
  const splitWrite = await runRound('split-starter-write', [
    tool('layout_spec', {screens: [{id: 'main', components: [{kind: 'board', region: 'main',
      x: 16, y: 48, w: 368, h: 204, purpose: 'Counter'}], actions: [{input: 'ok', target: 'main', primary: true}]}]}),
    Object.assign(Error('MODEL_TRUNCATED'), {code: 'MODEL_TRUNCATED', known_tokens: 4096, request_attempts: 1}),
    tool('edit_source', {work_id: starter.id, base_rev: starter.rev, edits: [{old_text: start,
      new_text: 'var n=0;function on_start(){ui.clear(15);ui.rect(16+n,48,60,30,0);ui.present();}'}]}),
    tool('edit_source', {work_id: starter.id, base_rev: starter.rev + 1, edits: [{old_text: key,
      new_text: 'function on_key(k){if(k==="ok"){n++;on_start();}}function on_playtest_state(){return JSON.stringify({screen:"main"});}'}]}),
    '完成。',
  ], undefined, undefined, starter);
  assert.equal(splitWrite.task.state, 'completed', splitWrite.task.error);
  assert.equal(splitWrite.task.check.js.finish_gate_passed, true);
  assert.deepEqual(splitWrite.task.check.js.verified_actions, ['main ok → main']);
  assert.equal(splitWrite.task.http_requests, 5);
  assert.ok(splitWrite.inputs[2].tools.some(t => t.function.name === 'edit_source'));
  assert.ok(!splitWrite.inputs[2].tools.some(t => t.function.name === 'patch_fields'));
  assert.ok(!splitWrite.inputs[2].tools.some(t => t.function.name === 'lookup_public_api'));
  assert.match(JSON.stringify(splitWrite.inputs[2].messages), /short replacement of the starter on_start/);
  console.log('ok Agent recovery: a truncated starter write is replaced by two small edits and passes WASM replay');

  const relayStarter = platform.save(auth.id, defaults('js'));
  const relayLayout = {screens: [{id: 'main', components: [{kind: 'board', region: 'main',
    x: 16, y: 48, w: 368, h: 204, purpose: 'Relay'}], actions: [{input: 'ok', target: 'main', primary: true}]}]};
  const relayWrite = await runRound('split-relay-project', [
    tool('layout_spec', relayLayout),
    Object.assign(Error('MODEL_TRUNCATED'), {code: 'MODEL_TRUNCATED'}),
    tool('patch_fields', {work_id: relayStarter.id, base_rev: relayStarter.rev, changes: {
      'js.conn_mode': 'relay', 'js.files': {'ui.js': [
        'var n=0,status=-1;function on_start(){ui.clear(15);ui.rect(16+n,48,60,30,0);ui.present();',
        'if(n===0)net.request({key:"feed",url:N4_RELAY});}',
        'function on_key(k){if(k==="ok"){n++;on_start();}}',
        'function on_net(k,s){status=s;}',
        'function on_playtest_state(){return JSON.stringify({screen:"main",status:status});}',
      ].join('\n')},
    }}),
    tool('apply_changeset', {work_id: relayStarter.id, base_rev: relayStarter.rev + 1, changes: [{
      path: 'tests/playtest.json', action: 'add', new: JSON.stringify({cases: [{
        id: 'network', regression: true, steps: [{type: 'net_mock', online: false, expect: {state: {status: 0}}}],
      }]}),
    }]}),
    '完成。',
  ], undefined, undefined, relayStarter, '做一个 relay 推送文档看板并保存锁定回归');
  assert.equal(relayWrite.task.state, 'completed', relayWrite.task.error);
  assert.ok(relayWrite.inputs[2].tools.some(t => t.function.name === 'patch_fields'));
  assert.match(JSON.stringify(relayWrite.inputs[2].messages), /save only a short ES5 ui.js/i);
  assert.match(JSON.stringify(relayWrite.inputs[3].messages), /Add only tests\/playtest.json/);
  assert.deepEqual(relayWrite.task.check.js.verified_actions, ['main ok → main']);
  assert.deepEqual(relayWrite.task.check.js.regression_cases, ['network']);
  console.log('ok Agent recovery: relay runtime and locked replay can be written separately after truncation');

  const publicStarter = platform.save(auth.id, defaults('js'));
  const publicLookup = await runRound('recover-public-api-lookup', [
    tool('layout_spec', relayLayout),
    Object.assign(Error('MODEL_TRUNCATED'), {code: 'MODEL_TRUNCATED'}),
    tool('lookup_public_api', {query: 'open_meteo_weather'}),
    '已查到天气接口。',
  ], undefined, undefined, publicStarter, '做一个成都天气看板');
  const focusedLookup = publicLookup.inputs[2];
  assert.match(JSON.stringify(focusedLookup.messages), /Call lookup_public_api once/);
  assert.ok(focusedLookup.tools.some(t => t.function.name === 'lookup_public_api'));
  assert.ok(!focusedLookup.tools.some(t => t.function.name === 'get_template'));
  const lookupReceipt = publicLookup.inputs[3].messages.find(message =>
    message.role === 'tool' && message.tool_call_id === 'recover-public-api-lookup-3');
  assert.match(lookupReceipt?.content ?? '', /api\.open-meteo\.com/);
  console.log('ok Agent recovery: focused public adapter lookup returns the requested contract after truncation');

  function relayPreview(source) {
    const lines = new Map(), measured = [];
    const width = text => Array.from(text).reduce((sum, ch) => sum + (ch.codePointAt(0) < 128 ? 8 : 16), 0);
    const app = vm.runInNewContext(source + '\n({on_net,on_key,on_playtest_state});', {
      ui: {clear() { lines.clear(); }, font() {}, line() {}, present() {},
        text(_x, y, text) { lines.set(y, text); },
        measure(text) { measured.push(text.length); return width(text); }},
      net: {result: status => ({ok: status === 200})},
    });
    return {lines, measured, width, app, receive(title) {
      app.on_net('feed', 200, JSON.stringify({state: {title}}));
    }};
  }
  for (const [adapter, request, conn_mode] of [
    ['github_repo', '做一个 GitHub 仓库卡', 'public'],
    ['relay', '做一个 relay 推送文档看板', 'relay'],
  ]) {
    const blank = platform.save(auth.id, defaults('js'));
    const generated = await runRound('adapter-starter-' + adapter, [
      tool('start_adapter', {adapter, ...(conn_mode === 'public' ? {repository: 'owner/project'} : {})}),
      ...(conn_mode === 'relay' ? [Object.assign(Error('MODEL_TRUNCATED'), {code: 'MODEL_TRUNCATED'})] : []),
      '完成。',
    ], undefined, undefined, blank, request);
    assert.equal(generated.task.state, 'completed', generated.task.error);
    assert.match(JSON.stringify(generated.inputs[0].messages), /Call start_adapter/);
    assert.match(JSON.stringify(generated.inputs[1].messages), /reply with a short confirmation now/);
    if (conn_mode === 'relay') assert.match(generated.inputs[2].messages[0].content, /truncated response did not change the saved revision/);
    assert.deepEqual(generated.task.check.js.verified_actions, ['main ok → detail', 'detail ok → main']);
    assert.deepEqual(generated.task.check.js.regression_cases, ['adapter-states']);
    const saved = platform.work(auth.id, blank.id);
    assert.equal(saved.spec.js.conn_mode, conn_mode);
    assert.ok(saved.spec.js.files['ui.js'].length < 2200);
    if (conn_mode === 'public') assert.match(saved.spec.js.files['ui.js'], /api\.github\.com\/repos\/owner\/project/);
    if (conn_mode === 'relay') {
      const preview = relayPreview(saved.spec.js.files['ui.js']);
      preview.app.on_key('ok');
      preview.measured.length = 0;
      preview.receive('文'.repeat(10000));
      assert.equal(JSON.parse(preview.app.on_playtest_state()).status, 'fresh');
      assert.match(preview.lines.get(174), /^文+\.\.$/);
      assert.ok(preview.width(preview.lines.get(124)) <= 368);
      assert.ok(preview.measured.length < 30 && Math.max(...preview.measured) < 1000,
        'two detail lines require only a bounded number of short measurements');
      console.log('ok Agent relay preview: 10,000 characters render with bounded text measurement');

      const wideTitle = Array.from({length: 45}, (_, i) => String.fromCharCode(0x4e00 + i)).join('');
      preview.receive(wideTitle);
      const first = preview.lines.get(124), second = preview.lines.get(174);
      assert.equal(first.length, 23);
      assert.equal(first + second, wideTitle, 'detail text continues at the fitted first-line boundary');
      assert.ok(preview.width(first) <= 368 && preview.width(second) <= 368);
      preview.receive('短文');
      assert.equal(preview.lines.get(124), '短文');
      assert.equal(preview.lines.has(174), false);
      console.log('ok Agent relay preview: wide CJK detail wraps onto the second line without losing text');
    }
    assert.equal(saved.last_green_rev, saved.rev);
  }
  console.log('ok Agent adapter starters: compact editable GitHub and relay projects pass navigation and locked state replay');

  const planned = platform.save(auth.id, sample);
  const savedRev = planned.rev + 1;
  const resumedPlan = await runRound('verify-after-truncation', [
    tool('plan', {steps}), tool('plan_step', {action: 'start', id: 'logic', base_rev: planned.rev}),
    tool('apply_changeset', {work_id: planned.id, base_rev: planned.rev,
      changes: [{path: 'logic.js', action: 'edit', old: 'data.multiplier', new: '3'}]}),
    Object.assign(Error('MODEL_TRUNCATED'), {code: 'MODEL_TRUNCATED', known_tokens: 4096, request_attempts: 1}),
    tool('plan_step', {action: 'verify', id: 'logic', base_rev: savedRev}), '完成。',
  ], undefined, undefined, planned);
  assert.ok(resumedPlan.inputs[4].tools.some(t => t.function.name === 'plan_step'));
  assert.match(JSON.stringify(resumedPlan.inputs[4].messages), /use plan_step to verify it at the current revision/);
  assert.equal(resumedPlan.task.state, 'completed', resumedPlan.task.error);
  assert.equal(resumedPlan.task.plan[0].status, 'done');
  assert.equal(platform.work(auth.id, planned.id).rev, savedRev);
  assert.equal(platform.work(auth.id, planned.id).last_green_rev, savedRev);
  console.log('ok Agent recovery: after truncation, the saved edit can be verified without another write');

  const restoredRev = current().rev;
  platform.checkWork = async () => ({ok: false, js: {finish_gate_passed: false, layout_errors: ['overlapping text']}});
  const layoutDraft = await runRound('layout-draft-task', [
    tool('edit_file', {work_id: work.id, base_rev: restoredRev, path: 'logic.js', old: '* 3', new: '* 2'}),
    '完成。', '完成。', '完成。',
  ], 'green-task');
  assert.equal(layoutDraft.task.state, 'paused', layoutDraft.task.error);
  assert.equal(current().last_green_rev, restoredRev);
  assert.match(layoutDraft.task.error, /overlapping text/);
  assert.deepEqual(pruneDeviceRevisions([
    {rev: 1, gate_status: 'green'}, {rev: 5, gate_status: 'green'}, {rev: 6, gate_status: 'draft'},
    {rev: 2, gate_status: 'green'}, {rev: 4, gate_status: 'green'},
  ]).map(x => x.rev), [5, 4, 2]);
  assert.deepEqual(pruneDeviceRevisions([]), []);
  console.log('ok plan and revisions: live Agent dispatch, two-error strategy switch, draft retention, green rollback, three-device-revision cap and suggestions');
  console.log('V2.2 M4 PASS: virtual projects and Agent core; offline model fixture + real NOTE4 WASM.');
} finally {
  storage?.close();
  await rm(temp, {recursive: true, force: true});
}
