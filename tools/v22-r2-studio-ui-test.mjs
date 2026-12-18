import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createApiAdapter} from '../web/api-adapter.js';
import {adapterSdkStatus, sdkPreamble} from '../web/sdk-compat.js';
import {lineageHtml} from '../web/lineage.js';

const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
const apiUrl = 'https://provider.example.test/data';
const netRequest = {url: apiUrl, method: 'GET', headers: {}};
let networkCalls = 0;
const retrying = createApiAdapter({fetcher: async (url, init) => {
  assert.equal(url, apiUrl);
  assert.equal(init.credentials, 'same-origin');
  return ++networkCalls === 1 ? new Response('busy', {status: 503}) : new Response('指数');
}});
assert.deepEqual(await retrying(netRequest), {status: 200, body: '指数', error: null});
assert.equal(networkCalls, 2);
const authenticated = createApiAdapter({fetcher: async (_url, init) => {
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['x-api-key'], 'fixture');
  networkCalls++;
  return new Response('busy', {status: 503});
}});
assert.deepEqual(await authenticated({...netRequest, headers: {'x-api-key': 'fixture'}}),
  {status: 503, body: 'busy', error: 'http'});
assert.equal(networkCalls, 3);
const limited = createApiAdapter({maxBytes: 5, fetcher: async () => new Response('指数')});
assert.deepEqual(await limited(netRequest), {status: -1, body: '', error: 'too-large'});
assert.deepEqual(await limited({...netRequest, url: 'data:,unsafe'}), {status: 0, body: '', error: 'invalid-url'});
console.log('PASS: browser API adapter preserves HTTP status, bounds bytes and retries only anonymous reads');

const publishCalls = [];
const publishTest = runInNewContext(source.slice(source.indexOf('async function publish()'), source.indexOf("usb.addEventListener('disconnected'")) + '\npush', {
  S: {config: {dev_mode: true}, work: {id: 'work', rev: 7}},
  devicePublisher: null, projectTargets: null, createDevicePublisher: () => ({open: () => { publishCalls.push('review'); }}),
  openModal() {}, connect() {}, deviceDialog() {}, legacyDeviceInstall() {}, transferDevicePackage() {},
  usb: {device: null}, device: () => ({id: 'paired', wifi: true, sync_minutes: 5}),
  api: async (...args) => { publishCalls.push(args); return {build_id: 'build'}; },
  renderLive() {}, render() {}, loadDevices() {}, tell() {}, syncName() {}, UPDATE_TIP: '',
});
await publishTest();
assert.equal(JSON.stringify(publishCalls), JSON.stringify([
  'review', // Publishing opens review; it must no longer enqueue an install by itself.
]));
let at = 0, offline = false;
const publicRequest = {...netRequest, registered: true, url: 'https://api.github.com/repos/a/b'};
const savedBody = '{"full_name":"a/b","stargazers_count":1}';
const cachedAdapter = createApiAdapter({now: () => at, fetcher: async () => {
  if (offline) throw Error('offline');
  return new Response(savedBody);
}});
assert.equal((await cachedAdapter(publicRequest)).body, savedBody);
at += 1000;
offline = true;
const stale = await cachedAdapter(publicRequest);
assert.deepEqual(stale, {status: 200, body: savedBody, stale: true, error: 'network', state: 'stale',
  adapter_id: 'github_repo', last_success_at: 0});
assert.deepEqual(await cachedAdapter(publicRequest), stale);
at += 1000;
const miss = await cachedAdapter({...publicRequest, url: 'https://api.github.com/repos/a/c'});
assert.equal(miss.body, '');
const resultOf = status => JSON.stringify(runInNewContext(sdkPreamble() + '\nnet.result(status)', {net: {}, ui: {}, status}));
assert.equal(resultOf(adapterSdkStatus(stale)), '{"ok":true,"stale":true,"error":null}');
assert.equal(resultOf(adapterSdkStatus(miss)), '{"ok":false,"stale":false,"error":"network"}');
assert.match(lineageHtml({digest: 'c'.repeat(64), parentDigest: 'b'.repeat(64), ancestors: ['a'.repeat(64)]}),
  /aaaaaaa<\/code>.*bbbbbbb<\/code>.*ccccccc<\/code>/);
assert.equal(lineageHtml({digest: '<img>'}), '');

const handlers = new Map(), elements = new Map(), requests = [], sent = [], reloads = [];
const classList = {add() {}, remove() {}};
const document = {
  body: {insertAdjacentHTML() {}, classList},
  documentElement: {classList},
  querySelector: selector => elements.get(selector) ?? null,
  querySelectorAll: () => [],
  addEventListener: (type, fn) => handlers.set(type, fn),
};
const studio = runInNewContext(source.slice(0, source.indexOf('\nboot().catch('))
  .replace(/^import .*;$/gm, '') + `
  api = async (...args) => { requests.push(args); };
  ask = async text => { sent.push(text); };
  reload = async keepStore => { reloads.push(keepStore); };
  tell = text => { messages.push(text); };
  ({S, ACTS, appHtml, renderStream, renderInspectorBody, sourceDirty});
`, {TextEncoder, document, window: {addEventListener() {}}, Note4USB: EventTarget, createSimHardwareVoice: () => ({}), createApiAdapter,
  requests, sent, reloads, messages: []});
const {S, ACTS, appHtml, renderStream, renderInspectorBody, sourceDirty} = studio;
const stream = {innerHTML: '', querySelector: () => null};
elements.set('#stream', stream);
S.view = 'app';
S.work = {id: 'game', rev: 7, last_green_rev: 7, spec: {title: '推箱子', js: {
  source: 'var level = 1;', files: {'logic.js': 'var level = 1;', 'project.md': '\n推箱子', 'levels.json': '[]'},
}}};
const firstSteps = [
  {id: 'board', title: '布置棋盘', verify_case: '首屏非空', status: 'done'},
  {id: 'undo', title: '实现撤销', verify_case: '推箱后 <撤销>', status: 'doing'},
  {id: 'reset', title: '增加重开', verify_case: '步数归零', status: 'pending'},
];
S.task = {id: 't', work_id: 'game', state: 'running', plan: firstSteps, steps: []};
renderStream();
assert.match(stream.innerHTML, /计划 1\/3 · 实现撤销/);
assert.match(stream.innerHTML, /max="3" value="1"/);
assert.match(stream.innerHTML, /已验证/);
assert.match(stream.innerHTML, /进行中/);
assert.match(stream.innerHTML, /待开始/);
assert.match(stream.innerHTML, /推箱后 &lt;撤销&gt;/);
S.task.plan = firstSteps.map(step => ({...step, status: 'done'}));
renderStream();
assert.match(stream.innerHTML, /max="3" value="3"/);
S.task.plan = [...firstSteps, ...firstSteps, {title: '不应显示', verify_case: '无', status: 'pending'}];
renderStream();
assert.match(stream.innerHTML, /max="6" value="2"/);
assert.doesNotMatch(stream.innerHTML, /不应显示/);
S.task.plan = [{title: '坏数据', status: 'constructor'}];
renderStream();
assert.doesNotMatch(stream.innerHTML, /agent-plan/);
console.log('ok plan: live progress, six-step cap, Chinese status and escaped verification cases; empty and invalid plans hidden');

const inspector = {};
elements.set('#inspectorBody', inspector);
renderInspectorBody();
assert.match(inspector.innerHTML, /生成源码 · 14 B/);
assert.match(inspector.innerHTML, /levels\.json · 2 B/);
assert.match(inspector.innerHTML, /project\.md · 10 B/);
assert.match(inspector.innerHTML, /readonly>\nvar level = 1;/);
assert.doesNotMatch(inspector.innerHTML, /data-act="saveSource"/);
const editor = {readOnly: true, value: S.work.spec.js.source, scrollTop: 37};
elements.set('#source', editor);
const changeFile = value => handlers.get('change')({target: {id: 'virtualFile', value}});
changeFile('project.md');
assert.equal(editor.value, '\n推箱子');
assert.equal(editor.scrollTop, 0);
assert.equal(sourceDirty(), false);
renderInspectorBody();
assert.match(inspector.innerHTML, /value="project.md" selected/);
changeFile('constructor');
assert.equal(editor.value, '\n推箱子');
changeFile('');
assert.equal(editor.value, S.work.spec.js.source);
await ACTS.saveSource();
assert.equal(requests.length, 0);
const files = S.work.spec.js.files;
delete S.work.spec.js.files;
renderInspectorBody();
assert.doesNotMatch(inspector.innerHTML, /virtualFile|readonly/);
assert.match(inspector.innerHTML, /data-act="saveSource"/);
S.work.spec.js.files = files;
console.log('ok files: exact UTF-8 byte sizes, selected source contents, read-only generated bundle and editable legacy source');

const click = async dataset => {
  handlers.get('click')({detail: 1, target: {closest: selector => selector === '[data-act]'
    ? {dataset, classList, setAttribute() {}, removeAttribute() {}} : null}});
  await new Promise(resolve => setImmediate(resolve));
};
S.work.rev = 8;
S.revisions = [{work_id: 'game', rev: 7, gate_status: 'green', next_suggestions: ['增加障碍物']}];
assert.doesNotMatch(appHtml(), /恢复已验证版本|data-act="suggest"/);
await click({act: 'restore', rev: 'last_green'});
assert.equal(requests.length, 0);
S.task.state = 'failed';
assert.match(appHtml(), /data-act="restore" data-rev="last_green">恢复已验证版本 v7/);
assert.doesNotMatch(appHtml(), /data-act="suggest"/);
await click({act: 'restore', rev: 'last_green'});
assert.equal(JSON.stringify(requests), JSON.stringify([['/works/game/restore', 'POST', {rev: 'last_green', base_rev: 8}]]));
assert.deepEqual(reloads, [false]);
S.work.rev = 9;
S.work.last_green_rev = 9;
assert.doesNotMatch(appHtml(), /恢复已验证版本/);
console.log('ok restore: divergent failed draft exposes the green action; click posts the current base revision and reloads; active and clean work guarded');

const prompt = {id: 'prompt', tagName: 'TEXTAREA', matches: () => true, style: {}, scrollHeight: 44, value: ''};
const tab = (value, extra) => {
  prompt.value = value;
  let prevented = false;
  handlers.get('keydown')({target: prompt, key: 'Tab', preventDefault() { prevented = true; }, ...extra});
  return prevented;
};
assert.equal(tab(''), false);
S.revisions.unshift({work_id: 'another', rev: 9, gate_status: 'green', next_suggestions: ['别的作品']},
  {work_id: 'game', rev: 9, gate_status: 'green', next_suggestions: [
    '增加障碍物', '增加关卡', '补<计分>', '第四条', '字'.repeat(15), '增加关卡', 2,
  ]});
const html = appHtml();
assert.equal([...html.matchAll(/data-act="suggest"/g)].length, 3);
assert.match(html, /data-prompt="补&lt;计分&gt;"/);
assert.doesNotMatch(html, /别的作品|第四条/);
assert.equal(tab(''), true);
assert.equal(prompt.value, '增加障碍物');
assert.equal(tab('增加关'), true);
assert.equal(prompt.value, '增加关卡');
assert.equal(tab('增加关卡'), false);
assert.equal(tab('随便写'), false);
assert.equal(tab('', {shiftKey: true}), false);
assert.equal(tab('', {isComposing: true}), false);
assert.equal(tab('尚未发送'), false);
await click({act: 'suggest', prompt: '增加障碍物'});
await click({act: 'suggest', prompt: '过期建议'});
assert.deepEqual(sent, ['增加障碍物']);
assert.equal(prompt.value, '尚未发送');
console.log('ok suggestions: three scoped capsules, click dispatch, Tab for empty text and prefixes; stale data, IME and focus traversal guarded');
console.log('V2.2 Round 2 PASS: Studio plan, virtual files, green restore and prompt suggestions.');
