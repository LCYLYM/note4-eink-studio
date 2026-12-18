import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {importDialog, sharePreview} from '../web/wish-share.js';
import {createStudioEcosystem, ecosystemHtml, migrationCanApply} from '../web/studio-ecosystem.js';
import {lineageHtml, lineageModel} from '../web/lineage.js';

// No browser emulation dependency: exercise asynchronous UI events and the API boundary.
class Element extends EventTarget {
  constructor(tag, doc) { super(); this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this.textContent = ''; }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children.forEach(node => { node.parent = null; }); this.children = []; this.append(...nodes); }
  setAttribute(name, value) { this[name] = value; }
  insertAdjacentHTML(_where, html) { this.markup = html; }
  get isConnected() { return this === this.doc.body || !!this.parent?.isConnected; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); this.parent = null; }
  focus() { this.doc.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  requestSubmit() { return this.onsubmit?.(new Event('submit', {cancelable: true})); }
  all(tag) { return this.children.flatMap(child => [...(child.tagName === tag.toUpperCase() ? [child] : []), ...child.all(tag)]); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll() { return this.all('details').filter(node => node.open); }
  set innerHTML(value) {
    this.html = value; this.replaceChildren();
    for (const match of value.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)) {
      const node = this.doc.createElement(match[1]); node.id = match[2]; this.append(node);
    }
  }
  get innerHTML() { return this.html || ''; }
}
const code = 'N4-ABCD-0123-4567-WXYZ';
const image = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';
function harness() {
  const doc = new EventTarget();
  doc.createElement = tag => new Element(tag, doc);
  doc.body = doc.createElement('body');
  const opener = doc.createElement('button'); doc.body.append(opener); opener.focus();
  const calls = [], imports = [];
  let handler = async () => ({image, digest: 'a'.repeat(64)});
  globalThis.document = doc;
  globalThis.location = {origin: 'https://studio.example.test'};
  Object.defineProperty(globalThis, 'navigator', {value: {}, configurable: true});
  globalThis.fetch = async (url, {body}) => {
    const action = url.split('/').at(-1), payload = JSON.parse(body);
    calls.push({action, payload});
    const result = await handler(action, payload);
    return {ok: !result?.error, status: result?.status ?? 200, json: async () => result};
  };
  const options = {isCurrent: () => true};
  const open = (auto = false) => (auto ? sharePreview : importDialog)({code}, value => imports.push(value), ...(auto ? [options] : [false, options]));
  const submit = dialog => dialog.all('form')[0].requestSubmit();
  const confirm = dialog => dialog.all('button').find(button => button.textContent === '导入独立副本');
  return {doc, opener, calls, imports, open, submit, confirm, options, setApi: value => { handler = value; }};
}
{
  const h = harness(), dialog = h.open();
  assert.equal(h.calls.length, 0, 'opening never imports or reads clipboard');
  await h.submit(dialog);
  assert.deepEqual(h.calls.map(call => call.action), ['preview']);
  assert.equal(h.imports.length, 0, 'preview is read-only');
  const button = h.confirm(dialog);
  let resolve;
  h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = button.onclick();
  await button.onclick();
  assert.equal(h.calls.filter(call => call.action === 'import').length, 1, 'double confirm cannot import twice');
  resolve({kind: 'declarative', digest: 'a'.repeat(64)}); await pending;
  assert.equal(h.imports.length, 1);
  assert.equal(dialog.open, false);
  assert.equal(h.doc.activeElement, h.opener, 'close restores focus without page navigation');
}
{
  const h = harness(), dialog = h.open();
  let resolve;
  h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.submit(dialog);
  const field = dialog.all('input')[0];
  field.value = 'N4-WXYZ-0123-4567-ABCD'; field.dispatchEvent(new Event('input'));
  assert.equal(dialog.all('button').find(node => node.textContent === '预览').disabled, false);
  resolve({image}); await pending;
  assert.equal(h.confirm(dialog), undefined, 'a delayed old reference cannot create a confirm button');
}
{
  const h = harness(), dialog = h.open();
  let resolve;
  h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.submit(dialog); dialog.close(); resolve({image}); await pending;
  assert.equal(h.confirm(dialog), undefined, 'closed dialog ignores a late preview');
  assert.equal(h.imports.length, 0);
}
{
  const h = harness(), dialog = h.open();
  await h.submit(dialog); h.options.isCurrent = () => false;
  await h.confirm(dialog).onclick();
  assert.equal(h.calls.length, 1, 'switching work/context invalidates the confirmation');
}
{
  const h = harness(), dialog = h.open();
  h.setApi(async () => ({error: 'denied', status: 403})); await h.submit(dialog);
  assert.equal(h.confirm(dialog), undefined, 'denied shares never create a confirm action');
  assert.equal(h.imports.length, 0);
}
{
  const h = harness(), dialog = h.open(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.map(call => call.action), ['preview'], 'direct links only preload a preview');
  dialog.close();
}
const cap = {v35: {version: 1, sdk_migration: true, adapter_governance: true, imports: {project_preview: true}},
  sdk: {abi: 4, legacyAbi: 3, compatibleAbis: [3, 4], version: '1.2.0', abiMatrix: [{abi: 4, status: 'current'}, {abi: 3, status: 'compatible'}]},
  public_adapters: [{id: 'weather', kind: 'public', permission: 'browser-anonymous-read', endpoint: 'https://example.test', path: '/weather',
    method: 'GET', freshMs: 1000, maxAgeMs: 5000, query: {city: '^[a-z]+$'}, response: {temp: 'number'}}]};
const proposal = () => ({source_rev: 3, from_abi: 3, to_abi: 4, status: 'verified', requires_approval: true,
  files: [{path: 'src/main.js', line: 2}], compatibility: [], fix_hints: [], evidence: 'finish_gate_passed', migration_token: 'migration-1', expires_at: 1000});
const project = () => ({preview_token: 'import-1', digest: 'a'.repeat(64), title: 'Imported', lineage: {kind: 'source', digest: 'a'.repeat(64)}, expires_at: 1000});
function ecosystemHarness(onChanged) {
  const h = harness(), doc = h.doc, calls = [], changes = [], timers = new Map();
  const modal = doc.createElement('dialog'); modal.id = 'dialog'; doc.body.append(modal);
  modal.scrollTop = 71;
  doc.getElementById = id => [modal, ...modal.all('div'), ...modal.all('button'), ...modal.all('summary'), ...modal.all('details')].find(node => node.id === id);
  const context = {view: 'app', userId: 'owner', work: {id: 'one', rev: 3, spec: {kind: 'js', js: {sdk_abi: 3}}}, dirty: false, busy: false, adapterResults: {}};
  let clock = 0, nextTimer = 0, handler = async path => path === '/capabilities' ? structuredClone(cap) : path.includes('sdk-migration/preview') ? proposal() :
    path === '/project-bundles/preview' ? project() : path.includes('/apply') ? {...context.work, rev: 4, spec: {kind: 'js', js: {sdk_abi: 4}}} : {id: 'new', rev: 1, spec: {kind: 'js', js: {sdk_abi: 3}}};
  const controller = createStudioEcosystem({document: doc, getContext: () => context, api: async (...args) => { calls.push(args); return handler(...args); },
    openModal: () => { const mount = doc.createElement('div'); mount.id = 'ecosystemMount'; modal.replaceChildren(mount); modal.showModal(); },
    changed: (...args) => { changes.push(args); return onChanged?.(...args); }, now: () => clock,
    setTimer: (fn, delay) => { timers.set(++nextTimer, {fn, delay}); return nextTimer; }, clearTimer: id => timers.delete(id)});
  return {...h, controller, context, calls, changes, modal, timers, get root() { return doc.getElementById('ecosystemMount'); },
    setApi: fn => { handler = fn; }, get defaultApi() { return handler; }, setTime: value => { clock = value; }};
}
assert.equal(migrationCanApply(proposal(), {rev: 3, sdk_abi: 3}, cap, 0), true);
{
  const context = {view: 'app', userId: 'owner', work: {id: 'one', rev: 3}};
  const p = {...proposal(), files: [{path: 'source', line: 1}],
    compatibility: [{path: 'source', line: 1, api: 'ui.refresh', replacement: 'ui.present'}],
    fix_hints: [{path: 'source', line: 1, subject: 'ui.refresh', code: 'SDK_DEPRECATED_API', replacement: 'ui.present', fix: 'Use ui.present instead.'}]};
  const state = {mode: 'sdk', target: {view: 'app', userId: 'owner', work_id: 'one', rev: 3}, cap, proposal: p};
  let html = ecosystemHtml(state, context, 0);
  assert.equal((html.match(/data-sdk-finding/g) || []).length, 1, 'files, compatibility and hint for one call render as one finding');
  assert.match(html, /位置 · 源码 · 第 1 行/);
  assert.match(html, /弃用接口/);
  assert.match(html, /ui.refresh<\/code><span>改为<\/span><code>ui.present/);
  assert.doesNotMatch(html, /source:1|Use ui.present instead/);
  p.fix_hints.push({...p.fix_hints[0], line: 4});
  html = ecosystemHtml(state, context, 0);
  assert.equal((html.match(/data-sdk-finding/g) || []).length, 2, 'different call sites retain separate findings');
  p.fix_hints.push({subject: 'ui.other', code: 'SDK_UNKNOWN_API', fix: 'English internal advice'});
  html = ecosystemHtml(state, context, 0);
  assert.match(html, /未知接口/); assert.match(html, /使用已声明的 SDK 接口/);
  assert.doesNotMatch(html, /English internal advice/);
}
for (const mutate of [p => { p.evidence = 'not_checked'; }, p => { p.source_rev++; }, p => { p.from_abi = 2; }, p => { p.to_abi = 9; },
  p => { p.migration_token = ''; }, p => { p.expires_at = 0; }, p => { p.requires_approval = false; }]) {
  const p = proposal(); mutate(p); assert.equal(migrationCanApply(p, {rev: 3, sdk_abi: 3}, cap, 0), false);
}
{
  const h = ecosystemHarness(); await h.controller.open('sdk');
  assert.deepEqual(h.calls.map(([path]) => path), ['/capabilities']);
  const details = h.doc.getElementById('sdkMatrix'); details.open = true;
  h.doc.getElementById('sdkMatrixToggle').focus();
  await h.controller.refresh();
  assert.equal(h.doc.getElementById('sdkMatrix').open, true);
  assert.equal(h.doc.activeElement.id, 'sdkMatrixToggle');
  assert.equal(h.modal.scrollTop, 71);
  await h.controller.act('previewMigration');
  assert.deepEqual(h.calls.at(-1).slice(1), ['POST', {base_rev: 3, to_abi: 4}]);
  h.context.dirty = true; await h.controller.act('applyMigration');
  assert.equal(h.calls.filter(([path]) => path.endsWith('/apply')).length, 0, 'unsaved source prevents migration');
  h.context.dirty = false; await h.controller.act('applyMigration');
  assert.deepEqual(h.calls.at(-1)[2], {migration_token: 'migration-1'});
  assert.equal(h.changes[0][0].rev, 4);
}
{
  const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
  const starts = [];
  let changed;
  const studio = runInNewContext(source.slice(0, source.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
    releaseVideos = stopFollow = captureAgentView = render = readAgentView = restoreAgentView =
      paint = scrollChatBottom = history = loadRelay = loadWorks = () => {};
    run = keepStore => starts.push(keepStore ? {...S.store} : {});
    studioEcosystem();
    S;
  `, {document: {body: {insertAdjacentHTML() {}}, addEventListener() {}, querySelector: () => null}, window: {addEventListener() {}},
    location: {}, Note4USB: EventTarget, createSimHardwareVoice: () => ({}), starts,
    createStudioEcosystem: options => { changed = options.changed; }});
  const h = ecosystemHarness((...args) => changed(...args));
  studio.work = h.context.work;
  studio.store = {counter: '7'};
  await h.controller.open('sdk');
  await h.controller.act('previewMigration');
  await h.controller.act('applyMigration');
  assert.equal(studio.work.rev, 4);
  assert.equal(studio.store.counter, '7');
  assert.equal(starts[0].counter, '7');
  await changed({...studio.work, id: 'other'}, 'migration');
  assert.equal(Object.hasOwn(studio.store, 'counter'), false, 'storage cannot cross work boundaries');
  assert.equal(Object.hasOwn(starts[1], 'counter'), false);
}
{
  const h = ecosystemHarness(); await h.controller.open('sdk'); await h.controller.act('previewMigration');
  const defaults = h.defaultApi;
  h.setApi(async path => { if (path.endsWith('/apply')) throw {status: 409, code: 'MIGRATION_STALE'}; return defaults(path); });
  await h.controller.act('applyMigration');
  assert.equal(h.controller.getState().proposal, null);
  await h.controller.act('applyMigration');
  assert.equal(h.calls.filter(([path]) => path.endsWith('/apply')).length, 1, '409 never replays a stale decision');
  assert.match(h.root.innerHTML, /重新预检/);
}
{
  const h = ecosystemHarness(); await h.controller.open('sdk');
  let resolve; h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.controller.act('previewMigration'); h.context.work = {...h.context.work, rev: 4}; resolve(proposal()); await pending;
  assert.equal(h.controller.getState().proposal, null, 'late migration proof is revision-bound');
}
{
  const h = ecosystemHarness(); await h.controller.open('project', {source: 'function on_start(){}'});
  assert.equal(h.calls.filter(([path]) => path === '/project-bundles').length, 0, 'file/source preview creates no work');
  const defaults = h.defaultApi; let resolve;
  h.setApi(path => path === '/project-bundles' ? new Promise(done => { resolve = done; }) : defaults(path));
  const pending = h.controller.act('import'); await h.controller.act('import');
  assert.equal(h.calls.filter(([path]) => path === '/project-bundles').length, 1);
  assert.deepEqual(h.calls.at(-1)[2], {preview_token: 'import-1'});
  h.context.dirty = true; resolve({id: 'new', rev: 1, spec: {kind: 'js', js: {}}}); await pending;
  assert.equal(h.changes.length, 0, 'a draft started while saving cannot be overwritten');
  assert.equal(h.controller.getState().consumed, true);
}
{
  const h = ecosystemHarness(); await h.controller.open('project', {source: 'function on_start(){}'});
  h.setTime(1000); for (const timer of [...h.timers.values()]) timer.fn();
  assert.match(h.root.innerHTML, /id="ecosystem-import"[^>]*disabled/);
  await h.controller.act('import'); assert.equal(h.calls.filter(([path]) => path === '/project-bundles').length, 0);
}
{
  const h = ecosystemHarness(); h.setApi(async () => ({}));
  await h.controller.open('sdk'); await h.controller.act('previewMigration');
  await h.controller.open('project', {source: 'function on_start(){}'}); await h.controller.act('import');
  assert.equal(h.calls.every(([path]) => path === '/capabilities'), true, 'unknown/missing capabilities never mutate');
}
{
  const context = {view: 'app', userId: 'owner', work: {id: 'one', rev: 3}, adapterResults: {weather: {state: 'stale', last_success_at: 500}}};
  const state = {mode: 'adapters', target: {view: 'app', userId: 'owner', work_id: 'one', rev: 3}, cap};
  const html = ecosystemHtml(state, context, 99999);
  assert.match(html, /上次数据/); assert.match(html, /时间未更新/); assert.doesNotMatch(html, /data-ecosystem-action="(?:fetch|register|grant)"/);
  assert.equal(context.adapterResults.weather.last_success_at, 500);
}
{
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
  assert.deepEqual(lineageModel({digest: a, lineageId: c, rootId: a, parentId: b, generation: 2}).ids, [a, b, c]);
  assert.equal(lineageModel({digest: c, parentDigest: b, ancestors: [a]}).identity, false, 'legacy hashes do not prove node identity');
  assert.match(lineageHtml({digest: c, parentDigest: b}), /不证明来源关系/);
  assert.equal(lineageHtml({digest: '<img onerror=evil()>'}), '');
}
console.log('V3.5 Studio PASS: preview/confirm, exact migration/import tokens, capabilities, stale/expiry/draft isolation, identity lineage and focus.');
