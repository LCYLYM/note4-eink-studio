import assert from 'node:assert/strict';
import {createDevicePublisher, devicePublishHtml, canPublish, publishSupport, publishStageLabel} from '../web/device-publish.js';

const target = {work_id: 'one', rev: 8, device_id: 'paired', transport: 'wifi'};
const supported = {id: 'paired', wifi: true, online: false, device_sync: {version: 1,
  wifi: {publish: {supported: true}, sync: {supported: true}}, usb: {publish: {supported: true}, sync: {supported: true}}}};
const preflight = () => ({...target, ok: true, current_rev: 8, last_green_rev: 8,
  diagnostics: ['revision', 'green', 'size', 'sdk', 'adapter', 'transport'].map(check => ({check, status: 'pass'}))});
const snapshot = () => ({device_id: 'paired', work_id: 'one', transport: 'wifi', status: 'conflict',
  studio: {rev: 8}, device: {rev: 7}, base: {rev: 6}, allowed_actions: ['push', 'pull'], sync_token: 'heads-1'});
const ring = () => ({device_id: 'paired', source: 'simulator', supported: true, ring_version: 4,
  slots: [0, 1, 2].map(slot => ({slot, local_rev: slot + 1, identity: {id: 'id-' + slot, work_id: 'one', studio_rev: 6 + slot, parent_id: slot ? 'id-' + (slot - 1) : null}})),
  active_slot: 2, active_identity: {id: 'id-2'}, last_green_rev: 3});
const publish = (stage = 'queued') => ({publish_id: 'pub', command_id: 'command', device_id: 'paired', transport: 'wifi', stage,
  manifest: {work_id: 'one', rev: 8, build_id: 'build', format: 'note4.publish/1'}});

function harness() {
  const calls = [], timers = new Map(), listeners = new Map();
  let clock = 0, nextId = 0, uuid = 0, handler;
  const saved = new Map();
  const context = {view: 'app', work: {id: 'one', rev: 8}, devices: [structuredClone(supported)], deviceId: 'paired',
    usbDeviceId: '', usbReady: false, canUsb: false, dirty: false, busy: false, error: ''};
  const nodes = new Map();
  let markup = '';
  const root = {isConnected: true, addEventListener() {}, contains: el => !!el?.inside,
    querySelectorAll: () => [...nodes.values()].filter(node => node.tagName === 'DETAILS' && node.open),
    get innerHTML() { return markup; },
    set innerHTML(value) {
      markup = value; nodes.clear();
      for (const match of value.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)) {
        const id = match[2]; nodes.set(id, {id, tagName: match[1].toUpperCase(), inside: true, open: false,
          focus() { doc.activeElement = this; }});
      }
    }};
  const modal = {open: true, scrollTop: 83, addEventListener() {}, close() { this.open = false; }};
  const doc = {hidden: false, activeElement: {id: 'prompt', inside: false}, getElementById: id => id === 'dialog' ? modal : id === 'devicePublishMount' ? root : nodes.get(id) || null,
    addEventListener: (type, fn) => listeners.set(type, fn)};
  const controller = createDevicePublisher({
    api: async (...args) => { calls.push(args); return handler(...args); },
    getContext: () => context, document: doc, now: () => clock, uuid: () => 'request-' + ++uuid,
    storage: {getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value)},
    openModal: () => { modal.open = true; root.isConnected = true; }, settings() {}, connect() {},
    changed() {}, legacy: async (...args) => calls.push(['legacy', ...args]), transfer: async (...args) => calls.push(['usb-transfer', ...args]),
    setTimer: (fn, delay) => { timers.set(++nextId, {fn, at: clock + delay}); return nextId; }, clearTimer: id => timers.delete(id),
  });
  handler = async path => path === '/devices' ? {devices: context.devices} : path.includes('/publish/preflight') ? preflight() :
    path.includes('/sync?') ? snapshot() : path.endsWith('/green-ring') ? ring() : path.includes('/publish') ? publish() : null;
  return {controller, context, calls, timers, root, doc, modal, setApi: fn => { handler = fn; },
    get defaultApi() { return handler; }, setTime: value => { clock = value; },
    async tick() { const [id, t] = [...timers].sort((a, b) => a[1].at - b[1].at)[0]; timers.delete(id); clock = t.at; await t.fn(); },
    async hidden(value) { doc.hidden = value; await listeners.get('visibilitychange')(); }};
}

assert.equal(publishSupport({}, 'wifi'), false);
assert.equal(publishSupport({...supported, device_sync: {...supported.device_sync, version: 9}}, 'wifi'), false);
assert.equal(canPublish(preflight(), target), true);
for (const change of [p => p.rev++, p => p.last_green_rev--, p => p.current_rev++, p => p.device_id = 'other',
  p => p.diagnostics.pop(), p => p.diagnostics[0].status = 'not_checked', p => p.diagnostics.push(null)]) {
  const p = preflight(); change(p); assert.equal(canPublish(p, target), false);
}
assert.equal(publishStageLabel('written'), '已写入');
assert.equal(publishStageLabel('completed'), '等待设备回执', 'legacy completion is not a running receipt');
{
  const h = harness(); await h.controller.open();
  h.doc.getElementById('publishChecks').open = true;
  const summary = h.doc.getElementById('publishChecksToggle');
  summary.focus();
  await h.controller.refresh();
  assert.equal(h.doc.activeElement.id, 'publishChecksToggle');
  assert.notEqual(h.doc.activeElement, summary, 'refresh restores focus onto the replaced summary node');
  assert.equal(h.doc.getElementById('publishChecks').open, true);
  assert.equal(h.modal.scrollTop, 83);
}
{
  const h = harness(); await h.controller.open();
  assert.equal(h.calls.filter(([, method]) => method === 'POST').length, 1, 'opening only posts read-only preflight');
  assert.doesNotMatch(h.root.innerHTML, /data-publish-action="publish"[^>]*disabled/);
  assert.match(h.root.innerHTML, /模拟器槽位，不是实体设备回执/);
  assert.match(h.root.innerHTML, /Studio v6/);
  assert.equal(h.modal.scrollTop, 83);
  assert.equal(h.doc.activeElement.id, 'prompt', 'reads never steal typing focus');
  h.context.dirty = true;
  await h.controller.act('publish'); await h.controller.act('legacy');
  await h.controller.act('sync-pull', {dataset: {token: 'heads-1'}});
  await h.controller.act('slot', {dataset: {slot: '0', target: 'id-0', ring: '4'}});
  assert.equal(h.calls.filter(([path]) => path.endsWith('/publish') || path.endsWith('/sync') || path.endsWith('/switch') || path === 'legacy').length, 0);
  h.context.dirty = false;
  const defaults = h.defaultApi;
  let resolve;
  h.setApi((path, ...rest) => path.endsWith('/publish') ? new Promise(done => { resolve = done; }) : defaults(path, ...rest));
  const pending = h.controller.act('publish'); await h.controller.act('publish');
  assert.equal(h.calls.filter(([path]) => path.endsWith('/publish')).length, 1, 'double activation cannot create two operations');
  assert.deepEqual(h.calls.at(-1)[2], {work_id: 'one', rev: 8, transport: 'wifi', request_id: 'request-1'});
  h.context.work = {id: 'another', rev: 8};
  resolve(publish('running')); await pending;
  assert.equal(h.controller.getState().publish, undefined, 'late response cannot replace another work');
}
{
  const h = harness(); await h.controller.open();
  const defaults = h.defaultApi; let attempts = 0;
  h.setApi((path, ...rest) => {
    if (!path.endsWith('/publish')) return defaults(path, ...rest);
    if (++attempts === 1) throw Object.assign(Error(), {status: 0, code: 'NETWORK_ERROR'});
    return publish();
  });
  await h.controller.act('publish'); await h.controller.act('publish');
  const posts = h.calls.filter(([path]) => path.endsWith('/publish'));
  assert.equal(posts[0][2].request_id, posts[1][2].request_id, 'unknown outcome reuses the same request identity');
  assert.equal(h.controller.getState().publish.stage, 'queued', 'queued does not imply running');
  await h.hidden(true);
  const before = h.calls.length;
  assert.equal(h.timers.size, 1, 'hidden pages retain only the observation deadline');
  await h.tick();
  assert.equal(h.calls.length, before);
  assert.equal(h.controller.getState().observationEnded, true);
  await h.hidden(false);
  assert.equal(h.calls.length, before, 'expired tracking never resumes automatically');
}
{
  const h = harness(), defaults = h.defaultApi;
  h.setApi((path, ...rest) => path.endsWith('/publish/pub') || path.endsWith('/publish')
    ? {...publish('running'), updated_at: 100} : defaults(path, ...rest));
  await h.controller.open();
  await h.controller.act('publish');
  const posts = () => h.calls.filter(([path]) => path.endsWith('/publish'));
  for (const observed of [null, {state: 'running', build_id: 'other', at: 99}, {state: 'running', build_id: 'build', at: 101}]) {
    h.context.devices[0].observed = observed;
    h.controller.close();
    await h.controller.open();
    await h.controller.act('publish');
    assert.equal(posts().length, 1, 'a running receipt stays blocking without newer evidence of a different build');
  }
  h.context.devices[0].active_run = {build_id: 'other', reported_at: 102};
  h.controller.close();
  await h.controller.open();
  assert.doesNotMatch(h.root.innerHTML, /data-publish-action="publish"[^>]*disabled/);
  await h.controller.act('publish');
  assert.deepEqual(posts().map(([, , body]) => body.request_id), ['request-1', 'request-2']);
  console.log('ok Studio publish: a superseded running receipt allows a new request for the unchanged revision');
}
{
  const h = harness(); await h.controller.open();
  const defaults = h.defaultApi;
  h.setApi((path, ...rest) => path.endsWith('/sync') ? Promise.reject(Object.assign(Error(), {status: 409, code: 'SYNC_STALE', snapshot: {...snapshot(), sync_token: 'heads-2'}})) : defaults(path, ...rest));
  await h.controller.act('sync-pull', {dataset: {token: 'heads-1'}});
  assert.match(h.controller.getState().error, /重新选择/);
  await h.controller.act('sync-pull', {dataset: {token: 'heads-1'}});
  assert.equal(h.calls.filter(([path]) => path.endsWith('/sync')).length, 1, '409 never automatically retries the stale choice');
  assert.equal(h.controller.getState().sync.sync_token, 'heads-2');
  assert.deepEqual(h.calls.find(([path]) => path.endsWith('/sync'))[2], {work_id: 'one', transport: 'wifi', action: 'pull', sync_token: 'heads-1', request_id: 'request-1'});
}
{
  const h = harness(); await h.controller.open();
  const defaults = h.defaultApi;
  h.setApi((path, ...rest) => path.endsWith('/sync') ? Promise.reject(Object.assign(Error(), {status: 0, code: 'NETWORK_ERROR'})) : defaults(path, ...rest));
  await h.controller.act('sync-pull', {dataset: {token: 'heads-1'}});
  await h.controller.act('sync-push', {dataset: {token: 'heads-1'}});
  await h.controller.act('sync-pull', {dataset: {token: 'heads-1'}});
  const posts = h.calls.filter(([path]) => path.endsWith('/sync'));
  assert.equal(posts.length, 2); assert.equal(posts[0][2].request_id, posts[1][2].request_id);
}
{
  const h = harness(); await h.controller.open();
  const defaults = h.defaultApi;
  h.setApi((path, ...rest) => path.endsWith('/switch') ? {...ring(), active_slot: 0, active_identity: {id: 'id-0'}, ring_version: 5} : defaults(path, ...rest));
  await h.controller.act('slot', {dataset: {slot: '0', target: 'replaced-id', ring: '4'}});
  assert.equal(h.calls.filter(([path]) => path.endsWith('/switch')).length, 0);
  await h.controller.act('slot', {dataset: {slot: '0', target: 'id-0', ring: '4'}});
  assert.deepEqual(h.calls.at(-1)[2], {expected_ring_version: 4, expected_active_id: 'id-2', slot: 0, target_id: 'id-0'});
  assert.equal(h.controller.getState().ring.active_slot, 0);
}
{
  const h = harness(); h.context.devices = [{id: 'paired', wifi: true}]; await h.controller.open();
  const state = h.controller.getState(); state.ring = {device_id: 'paired', source: 'device', supported: false, reason: 'firmware_unsupported'};
  let html = devicePublishHtml(state, h.context);
  assert.match(html, /当前固件未提供离线三槽切换/);
  assert.doesNotMatch(html, /data-publish-action="slot"/);
  await h.controller.act('publish'); await h.controller.act('slot', {dataset: {slot: '0', target: 'id-0', ring: '4'}});
  assert.equal(h.calls.filter(([path]) => path.endsWith('/publish') || path.endsWith('/switch')).length, 0);
  await h.controller.act('legacy');
  assert.equal(h.calls.filter(([path]) => path === 'legacy').length, 1, 'legacy is only invoked by its explicit action');
  state.preflight.diagnostics[0].message = '<script>bad</script>'; state.preflight.diagnostics[0].status = 'blocked';
  html = devicePublishHtml(state, h.context);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>/);
}
console.log('V3.4 Studio PASS: exact revision/capability gates, explicit legacy, request identity, sync/slot tokens, stale responses, hidden/deadline and unsaved-source guards.');
