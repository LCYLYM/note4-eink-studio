import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';
import {matchingTargetRecord, targetEvidenceModel, targetAgentState, targetAgentHtml, targetToolbarHtml, targetPanelHtml, validTargetPreview, targetArtifactUrl, createStudioTargets, unifiedStarterSpec} from '../web/studio-targets.js';
import {packageImportReady, createTargetPackageImporter} from '../web/studio-target-import.js';
import {stateExampleHtml} from '../web/studio-quality-examples.js';

{
  const catalog = JSON.parse(await readFile(new URL('../web/assets/v40-state-examples/catalog.json', import.meta.url), 'utf8'));
  for (const item of catalog.examples) {
    const html = stateExampleHtml(catalog, item.id);
    assert.equal((html.match(/<img /g) || []).length, 2);
    assert.match(html, /状态表 · 本地回放/); assert.match(html, /无 NOTE Next 安装包/);
    assert.doesNotMatch(html, /data-target-action|data-act="loadUnifiedProject"|\.zxa["<]/, 'offline specimen evidence cannot become editable SDK work or a Next package');
    for (const [target, width, height] of [['note4', 400, 300], ['note-next', 480, 800]]) {
      const png = await readFile(new URL(`../web/assets/v40-state-examples/${item.id}-${target}-a138508.png`, import.meta.url));
      assert.equal(png.readUInt32BE(16), width); assert.equal(png.readUInt32BE(20), height);
    }
  }
  assert.doesNotMatch(stateExampleHtml({...catalog, scope: 'native_device'}), /<img /, 'unknown evidence scope is unavailable');
}

// Exercise the actual Studio action against the server schema, not a hand-built successful payload.
{
  const bundled = await build({stdin: {contents: "export {Platform} from './server/src/index.ts';", resolveDir: new URL('../', import.meta.url).pathname}, bundle: true, write: false, platform: 'node', format: 'esm', loader: {'.wasm': 'binary'}});
  const {Platform} = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const storage = createStorage(':memory:'), platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  try {
    const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
    const opened = [], calls = [], S = {view: 'home', work: null, user: {id: 'owner'}};
    const actions = runInNewContext('({' + source.slice(source.indexOf('  loadUnifiedProject: async'), source.indexOf('  importShared:', source.indexOf('  loadUnifiedProject: async'))) + '})', {
      S, unifiedStarterSpec, sourceDirty: () => false, tell() {}, $: () => ({close() {}}), loadWorks: async () => {},
      openWork: async (id, value) => opened.push({id, value}),
      api: async (path, method = 'GET', body) => {
        calls.push([path, method, body]);
        const response = await platform.fetch(new Request('http://localhost/api' + path, {method, ...(body === undefined ? {} : {body: JSON.stringify(body)})}));
        const data = await response.json(); assert.equal(response.ok, true, JSON.stringify(data)); return data;
      },
    });
    await actions.loadUnifiedProject({dataset: {id: 'water-tracker-dual'}});
    assert.equal(opened.length, 1, 'the entry action creates exactly one real unified work');
    const submitted = calls.find(c => c[0] === '/works' && c[1] === 'POST')[2].spec;
    assert.equal(submitted.schema_version, 1); assert.equal(submitted.template.id, 'js'); assert.match(submitted.js.app_id, /^[a-z0-9]{8}$/);
    assert.equal(opened[0].value.spec.unified_project.profile, 'daily-counter/v1');
    assert.ok(opened[0].value.spec.js.source.length > 100, 'the backend generates the legacy projection');
    assert.equal(unifiedStarterSpec({unified_project: {version: 1}}, {}), null, 'missing compatible defaults cannot create a malformed work');
  } finally { storage.close(); }
}

{
  const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
  const extract = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const S = {view: 'app', work: {id: 'counter', rev: 4, spec: {unified_project: {name: 'Current'}, js: {source: 'var x = 0;'}}},
    inspectorTab: 'code', tasks: [], revisions: []};
  let field;
  const box = {set innerHTML(html) {
    const text = html.match(/id="unifiedSource"[^>]*>([^<]*)<\/textarea>/)?.[1];
    field = text === undefined ? undefined : {value: text, scrollTop: 0};
  }};
  const restoredModel = {name: 'Restored'};
  let rejectRestore = true;
  const {renderInspectorBody, sourceDirty, tabs} = runInNewContext(
    extract('function renderInspectorBody()', 'function greenRestoreHtml()') +
    extract('function sourceDirty()', 'function render()') +
    'const tabs = ({' + extract('  inspTab: b =>', '  saveSource: async') + '}); ({renderInspectorBody, sourceDirty, tabs});',
    {S, $: selector => selector === '#inspectorBody' ? box : selector === '#unifiedSource' ? field : undefined,
      $$: () => [], esc: String, document: {}, syncClipPills() {}, render() {}, greenRestoreHtml: () => '', greenDiffButtonHtml: () => '',
      ACTIVE: [], tell() {},
      api: async (path, method, body) => {
        assert.equal(path, '/works/counter/restore');
        assert.equal(method, 'POST');
        assert.equal(body.rev, 2);
        assert.equal(body.base_rev, 4);
        if (rejectRestore) throw Error('stale restore');
      },
      reload: async () => { S.work = {...S.work, rev: 5, spec: {...S.work.spec, unified_project: restoredModel}}; }});
  const switchTab = tab => tabs.inspTab({dataset: {tab}});
  renderInspectorBody();
  const original = field.value;
  switchTab('rev');
  assert.equal(sourceDirty(), false);
  switchTab('code');
  field.value = '{ invalid JSON draft';
  field.scrollTop = 41;
  switchTab('rev');
  assert.equal(field, undefined);
  assert.equal(sourceDirty(), true);
  renderInspectorBody();
  switchTab('code');
  assert.equal(field.value, '{ invalid JSON draft');
  assert.equal(field.scrollTop, 41);
  field.value = original;
  switchTab('rev');
  assert.equal(sourceDirty(), false);
  switchTab('code');
  field.value = '{ outdated draft';
  switchTab('rev');
  const restore = () => tabs.restore({dataset: {rev: '2'}});
  await assert.rejects(restore, /stale restore/);
  assert.equal(sourceDirty(), true);
  rejectRestore = false;
  await restore();
  assert.equal(sourceDirty(), false);
  switchTab('code');
  assert.equal(field.value, JSON.stringify(restoredModel, null, 2));
}

const work = {id: 'project', rev: 4, last_green_rev: 4, spec: {unified_project: {version: 1}}};
const context = {work, userId: 'owner', view: 'app'};
const key = {work_id: work.id, rev: work.rev, target: 'next-zxa'};
const record = {...key, build: {...key, build_id: 'build-1', artifact: {digest: 'a'.repeat(64), artifact_url: '/api/builds/build-1/artifact'}},
  evidence: {...key, level: 'browser_wasm', checks: [{id: 'wasm', status: 'pass'}], digest: 'a'.repeat(64), recorded_at: 123}};
assert.equal(matchingTargetRecord(record, work, 'next-zxa'), true);
for (const value of [{...record, work_id: 'other'}, {...record, rev: 3}, {...record, target: 'note4-nd4a'}]) {
  assert.equal(matchingTargetRecord(value, work, 'next-zxa'), false);
  assert.equal(targetEvidenceModel(value, work, 'next-zxa'), null);
}
for (const evidence of [{...record.evidence, rev: 3}, {...record.evidence, target: 'note4-nd4a'}, {...record.evidence, level: 'green'}, {...record.evidence, work_id: 'other'}]) {
  assert.equal(targetEvidenceModel({...record, evidence}, work, 'next-zxa'), null);
}
assert.equal(targetEvidenceModel(record, work, 'next-zxa').level, 'browser_wasm', 'browser evidence is never upgraded to hardware');
const dailyWork = {...work, spec: {unified_project: {version: 1, profile: 'daily-counter/v1'}}};
assert.equal(targetEvidenceModel(record, dailyWork, 'next-zxa').passed, false, 'absent named cases are not acceptance');
const named = {...record, evidence: {...record.evidence, checks: ['cold-start', 'increment', 'undo', 'readable-content', 'visible-count-change'].map(id => ({id: 'daily-counter.' + id, status: 'pass'}))}};
const oldStateOnly = {...named, evidence: {...named.evidence, checks: named.evidence.checks.slice(0, 3)}};
assert.equal(targetEvidenceModel(oldStateOnly, dailyWork, 'next-zxa').passed, false, 'state-only proof cannot accept an unreadable Next screen');
assert.equal(targetEvidenceModel(oldStateOnly, dailyWork, 'next-zxa').missing.length, 2);
const oldLegacy = {...oldStateOnly, target: 'note4-nd4a', build: {...oldStateOnly.build, target: 'note4-nd4a'}, evidence: {...oldStateOnly.evidence, target: 'note4-nd4a', level: 'simulated'}};
assert.equal(targetEvidenceModel(oldLegacy, dailyWork, 'note4-nd4a').passed, false, 'the same five-case contract applies to legacy replay');
assert.equal(targetEvidenceModel(oldStateOnly, dailyWork, 'next-zxa').checks.filter(c => c.status === 'not_checked').length, 2, 'absent visual cases are visible, not silently omitted');
assert.equal(targetEvidenceModel(named, dailyWork, 'next-zxa').passed, true);
assert.equal(targetEvidenceModel({...named, evidence: {...named.evidence, checks: named.evidence.checks.map((c, i) => i ? c : {...c, status: 'fail'})}}, dailyWork, 'next-zxa').passed, false);
assert.equal(targetAgentState(context, 'next-zxa'), null, 'legacy green cannot certify Next');
for (const empty of [context, {work, task: {work_id: work.id, agent_state: {targets: {'next-zxa': null}}}},
  {work: {...work, project_wiki: {targets: {'next-zxa': {...key, rev: 1}}}}}]) {
  assert.match(targetAgentHtml(empty, 'next-zxa'), /尚无此目标的制作记录/, 'absent, null or stale target state renders a useful empty state');
}
assert.equal(targetAgentHtml({work: null}, 'next-zxa'), '');
work.project_wiki = {targets: {'next-zxa': {...key, last_green_rev: 4}}};
assert.equal(targetAgentState(context, 'next-zxa').last_green_rev, 4);
context.task = {work_id: work.id, agent_state: {targets: {'next-zxa': {...key, rev: 2, last_green_rev: 2}}, recovery: [
  {kind: 'resumed', target: {...key, target: 'note4-nd4a'}}, {kind: 'interrupted', target: key}]}};
let html = targetAgentHtml(context, 'next-zxa');
assert.match(html, /目标检查记录 · v4/); assert.match(html, /制作中断/); assert.doesNotMatch(html, /继续制作/);
const state = {selected: 'next-zxa', compare: true, cap: {v40: {version: 1, targets: [{target: 'next-zxa', supported: true, sdk_version: '0.5.1'}]}}, records: {'next-zxa': record}};
html = targetPanelHtml(state, context, 'next-zxa');
assert.match(html, /浏览器 Wasm通过 · 不代表真机通过/); assert.doesNotMatch(html, /实体设备证据/);
assert.match(targetToolbarHtml(state, context), /aria-pressed="true"/);
assert.doesNotMatch(targetPanelHtml({...state, records: {'next-zxa': {...record, rev: 2}}}, context, 'next-zxa'), /浏览器 Wasm/);
assert.match(targetPanelHtml({...state, cap: {}}, context, 'next-zxa'), /当前目标暂不可用/);
assert.equal(targetEvidenceModel({...record, build: {...record.build, artifact: {...record.build.artifact, digest: 'b'.repeat(64)}}}, work, 'next-zxa'), null);
const origin = 'https://studio.example.test';
assert.equal(targetArtifactUrl({...record.build, artifact: {...record.build.artifact, artifact_url: 'https://other.example.test/api/builds/build-1/artifact'}}, origin), null);
const screen = {width: 480, height: 800, grays: 4, pixel_format: 'gray2-msb', stride_bytes: 120};
// Header-only fixture tests the bounds validator, not browser PNG decoding or real Wasm execution.
const header = Buffer.alloc(33); header.writeUInt32BE(0x89504e47); header.writeUInt32BE(0x0d0a1a0a, 4); header.write('IHDR', 12); header.writeUInt32BE(480, 16); header.writeUInt32BE(800, 20);
const frame = {...record, screen, preview: {status: 'ready', renderer: 'next_browser_wasm', image: 'data:image/png;base64,' + header.toString('base64'), artifact_url: record.build.artifact.artifact_url}};
assert.equal(validTargetPreview(frame, work, 'next-zxa', origin), true);
for (const value of [{...frame, screen: {...screen, width: 400}}, {...frame, preview: {...frame.preview, renderer: 'note4_vm'}},
  {...frame, preview: {...frame.preview, image: 'https://other.example.test/frame.png'}}, {...frame, evidence: {...frame.evidence, digest: 'b'.repeat(64)}}]) {
  assert.equal(validTargetPreview(value, work, 'next-zxa', origin), false);
}

class Element extends EventTarget {
  constructor(doc, id = '') { super(); this.doc = doc; this.id = id; this.children = []; this.dataset = {}; this.scrollTop = 0; this.classList = {toggle() {}}; if (id) doc.ids.set(id, this); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll() { return this.children.filter(child => child.tag === 'details' && child.open); }
  set innerHTML(html) {
    for (const child of this.children) { child.innerHTML = ''; if (child.id) this.doc.ids.delete(child.id); }
    this.children = []; this.html = html;
    for (const match of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
      const child = new Element(this.doc, match[2]); child.parent = this; child.tag = match[1]; child.disabled = /\bdisabled\b/.test(match[0]); this.children.push(child);
    }
  }
  get innerHTML() { return this.html || ''; }
  focus() { this.doc.activeElement = this; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
}
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  const doc = new EventTarget(); doc.ids = new Map(); doc.getElementById = id => doc.ids.get(id); doc.hidden = false;
  for (const id of ['previewPane', 'legacyPreview', 'targetToolbarMount', 'targetFrameMount', 'targetStatusMount', 'dialog']) new Element(doc, id);
  const dialog = doc.getElementById('dialog');
  const context = {userId: 'owner', view: 'app', work: structuredClone(work), dirty: false, busy: false, devices: []};
  delete context.work.project_wiki;
  const cap = {v40: {version: 1, targets: Object.keys(state.records).concat('note4-nd4a').map(target => ({target, supported: true, sdk_version: '0.5.1'}))}};
  const calls = [], downloads = [], timers = new Map(); let clock = 0, timer = 0;
  const snapshot = target => ({...structuredClone(record), work_id: context.work.id, rev: context.work.rev, target,
    build: {...structuredClone(record.build), work_id: context.work.id, rev: context.work.rev, target},
    evidence: {...structuredClone(record.evidence), work_id: context.work.id, rev: context.work.rev, target}});
  let handler = async (path, method) => path === '/capabilities' ? structuredClone(cap) : path.includes('preflight') ? {...snapshot(path.includes('next-zxa') ? 'next-zxa' : 'note4-nd4a'), checks: [{id: 'target_available', status: 'pass'}], build_token: 'build-token', expires_at: 1000} : snapshot(path.includes('next-zxa') ? 'next-zxa' : 'note4-nd4a');
  const options = {document: doc, getContext: () => context, origin,
    api: async (...args) => { calls.push(args); return handler(...args); },
    openModal: (_title, html) => { dialog.innerHTML = html; dialog.open = true; },
    download: (...args) => downloads.push(args), now: () => clock,
    setTimer: (fn, delay) => { timers.set(++timer, {fn, delay}); return timer; }, clearTimer: id => timers.delete(id)};
  const controller = createStudioTargets(options);
  return {doc, dialog, context, calls, downloads, timers, options, controller, snapshot, cap,
    setApi: fn => { handler = fn; }, defaultApi: handler, setTime: value => { clock = value; }};
}
{
  const h = harness(); h.controller.sync(); await flush();
  assert.equal(h.calls.filter(c => c[1] === 'POST').length, 0, 'mounting only reads; it never builds or publishes');
  h.controller.select('next-zxa'); await h.controller.act('build');
  assert.equal(h.calls.filter(c => c[0].endsWith('/build')).length, 0, 'preflight never builds');
  assert.match(h.doc.getElementById('targetDialogMount').innerHTML, /确认构建/);
  h.context.dirty = true; await h.controller.act('confirmBuild');
  assert.equal(h.calls.filter(c => c[0].endsWith('/build')).length, 0, 'a newly dirty draft invalidates consent');
  h.context.dirty = false;
  let resolve; h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.controller.act('confirmBuild'); await flush(); await h.controller.act('confirmBuild');
  assert.equal(h.calls.filter(c => c[0].endsWith('/build')).length, 1, 'double confirmation has one mutation');
  resolve(h.snapshot('next-zxa')); await pending;
  assert.equal(h.dialog.open, false); assert.equal(h.controller.state.busy, false);
}
{
  const h = harness(); h.controller.sync(); await flush(); h.controller.select('next-zxa'); await h.controller.act('build');
  h.setTime(1001); h.controller.paint();
  assert.equal(h.doc.getElementById('target-confirmBuild').disabled, true);
  await h.controller.act('confirmBuild');
  assert.equal(h.calls.filter(c => c[0].endsWith('/build')).length, 0, 'expiry never auto-replays preflight or consent');
}
for (const change of [h => h.dialog.close(), h => h.controller.select('note4-nd4a'), h => { h.context.work.rev++; h.controller.sync(); }, h => { h.context.userId = 'other'; h.controller.sync(); }]) {
  const h = harness(); h.controller.sync(); await flush(); h.controller.select('next-zxa');
  let resolve; h.setApi(() => new Promise(done => { resolve ||= done; }));
  const pending = h.controller.act('build'); await flush(); change(h);
  resolve({...h.snapshot('next-zxa'), build_token: 'late-token', expires_at: 1000}); await pending;
  assert.doesNotMatch(h.doc.getElementById('targetDialogMount')?.innerHTML || '', /确认构建/, 'a late preflight cannot recreate a closed or superseded decision');
}
{
  const h = harness(); h.controller.sync(); await flush(); h.controller.select('next-zxa'); await h.controller.act('build');
  const old = h.calls.length; h.setApi(() => { throw {status: 409, code: 'BUILD_STALE'}; }); await h.controller.act('confirmBuild');
  assert.equal(h.calls.length, old + 1); assert.doesNotMatch(h.doc.getElementById('targetDialogMount').innerHTML, /确认构建/);
  assert.match(h.doc.getElementById('targetDialogMount').innerHTML, /已失效/);
  await h.controller.act('confirmBuild'); assert.equal(h.calls.length, old + 1, 'stale decisions cannot be retried');
}
{
  const h = harness(); h.controller.sync(); await flush(); h.controller.select('next-zxa');
  assert.equal(h.controller.primary.name, 'preview', 'a saved package has one obvious next step: run it');
  h.setApi(() => frame); await h.controller.act('preview');
  assert.equal(h.controller.state.frames['next-zxa'], frame);
  assert.equal(h.controller.primary.name, 'evidence', 'verified frame advances to evidence review');
  assert.doesNotMatch(h.doc.getElementById('targetStatusMount').innerHTML, /data-target-action=/, 'the preview summary does not duplicate the header actions');
  h.setApi(() => ({...frame, evidence: {...frame.evidence, digest: 'b'.repeat(64)}})); await h.controller.act('preview');
  assert.equal(h.controller.state.frames['next-zxa'], undefined, 'replaced artifacts cannot inherit a cached frame');
  assert.match(h.controller.state.error, /^运行验证：/);
  assert.doesNotMatch(h.doc.getElementById('targetStatusMount').innerHTML, /运行验证：/, 'operation errors are not presented as contradictory validation results');
  for (const flag of ['dirty', 'busy']) { const before = h.calls.length; h.context[flag] = true; await h.controller.act('build'); assert.equal(h.calls.length, before); h.context[flag] = false; }
  h.doc.hidden = true; const before = h.calls.length; await h.controller.act('build'); assert.equal(h.calls.length, before, 'hidden pages cannot make target decisions');
}
{
  const h = harness(); h.controller.sync(); await flush(); h.controller.select('next-zxa'); await h.controller.act('evidence');
  assert.equal(h.controller.state.error, '', 'evidence inspection works without Agent target state');
  assert.match(h.doc.getElementById('targetDialogMount').innerHTML, /尚无此目标的制作记录/);
  const details = h.doc.getElementById('targetToolchain-next-zxa'), summary = h.doc.getElementById('targetToolchainToggle-next-zxa');
  details.open = true; summary.focus(); h.dialog.scrollTop = 100;
  h.context.dirty = true; h.controller.paint();
  assert.equal(h.doc.getElementById('targetToolchain-next-zxa').open, true, 'expanded target build details survive a modal status update');
  assert.equal(h.doc.activeElement.id, summary.id, 'modal details retain keyboard focus'); assert.equal(h.dialog.scrollTop, 100);
  h.context.dirty = false;
  assert.doesNotMatch(h.doc.getElementById('targetDialogMount').innerHTML, /确认发布到此设备/);
  await h.controller.act('confirmPublish'); assert.equal(h.calls.filter(c => c[0].endsWith('/target-publish')).length, 0, 'browser proof cannot publish');
}
const packagePreview = {target: 'next-zxa', work_id: null, rev: null, evidence: null, package_abi: 'note-app-4', digest: 'c'.repeat(64),
  preview_token: 'package-token', expires_at: 1000, checks: ['package_digest', 'package_abi', 'elf_payload', 'wasm_payload'].map(id => ({id, status: 'pass'}))};
assert.equal(packageImportReady(packagePreview, 0), true);
assert.equal(packageImportReady({...packagePreview, checks: packagePreview.checks.slice(0, 3)}, 0), false, 'package import requires all four named package checks');
for (const value of [{...packagePreview, rev: 1}, {...packagePreview, evidence: record.evidence}, {...packagePreview, expires_at: 0}, {...packagePreview, checks: []}]) assert.equal(packageImportReady(value, 0), false);
{
  const h = harness(); const posts = [];
  const importer = createTargetPackageImporter({...h.options, fetcher: async () => ({ok: true, json: async () => packagePreview}),
    api: async (...args) => { posts.push(args); return {target: 'next-zxa', work_id: null, rev: null, evidence: null, digest: packagePreview.digest, import_id: 'package-1', artifact_url: '/api/target-imports/package-1/artifact'}; }});
  const before = structuredClone(h.context.work); await importer.open({name: 'application.zxa', size: 100});
  assert.equal(posts.length, 0, 'package preview never creates a package import or work');
  h.context.dirty = true; await h.doc.getElementById('targetImportConfirm').onclick(); assert.equal(posts.length, 0);
  h.context.dirty = false; await h.doc.getElementById('targetImportConfirm').onclick();
  assert.deepEqual(posts, [['/target-imports', 'POST', {target: 'next-zxa', preview_token: 'package-token'}]]);
  assert.deepEqual(h.context.work, before, 'package-only import cannot replace source or create fake work evidence');
}
{
  const h = harness(); let resolve;
  const importer = createTargetPackageImporter({...h.options, fetcher: () => new Promise(done => { resolve = done; })});
  const pending = importer.open({name: 'application.zxa', size: 100}); h.dialog.close();
  resolve({ok: true, json: async () => packagePreview}); await pending;
  assert.equal(h.doc.getElementById('targetImportConfirm'), undefined, 'closed package preview cannot resurrect confirmation');
}
console.log('V4 Studio PASS: exact key/digest/renderer/bounds, explicit build/package consent, expiry/stale/context/draft/hidden guards and no hardware promotion.');
