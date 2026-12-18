// Revision-pinned device sheet. Device receipts and simulator slots are never interchangeable.
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const checks = {revision: '当前修订', green: '绿灯核验', size: '安装包大小', sdk: 'SDK 兼容', adapter: '联网接口', transport: '设备能力'};
const stages = {queued: '已排队', transferring: '传输中', written: '已写入', running: '已运行', failed: '发布失败'};
const syncLabels = {unavailable: '不可用', in_sync: '已同步', studio_ahead: 'Studio 有更新', device_ahead: '设备有更新', conflict: '需要选择'};
const button = (action, label, disabled = false, extra = '') => `<button type="button" class="btn sm soft" data-publish-action="${action}"${disabled ? ' disabled' : ''}${extra.includes('id=') ? '' : ` id="publishAction-${action}"`} ${extra}>${label}</button>`;
export const publishStageLabel = stage => Object.hasOwn(stages, stage) ? stages[stage] : '等待设备回执';
export function publishSupport(device, transport, kind = 'publish') {
  return device?.device_sync?.version === 1 && ['wifi', 'usb'].includes(transport) && device.device_sync[transport]?.[kind]?.supported === true;
}
export function matchingPreflight(preflight, target) {
  return preflight?.device_id === target.device_id && preflight.work_id === target.work_id && preflight.rev === target.rev && preflight.transport === target.transport;
}
export function canPublish(preflight, target) {
  return matchingPreflight(preflight, target) && preflight.ok === true && preflight.current_rev === target.rev && preflight.last_green_rev === target.rev &&
    Array.isArray(preflight.diagnostics) && Object.keys(checks).every(check => preflight.diagnostics.some(d => d?.check === check && d.status === 'pass')) &&
    preflight.diagnostics.every(d => d?.status === 'pass');
}
function matchingPublish(p, target) {
  return p?.device_id === target.device_id && p.transport === target.transport && p.manifest?.work_id === target.work_id &&
    p.manifest.rev === target.rev && typeof p.publish_id === 'string' && typeof p.command_id === 'string' && Object.hasOwn(stages, p.stage);
}
function supersededPublish(pub, device) {
  if (pub.stage !== 'running' || !Number.isFinite(pub.updated_at)) return false;
  const observed = device?.observed, active = device?.active_run;
  const latest = (active?.reported_at ?? -1) > (observed?.at ?? -1)
    ? {build_id: active.build_id, at: active.reported_at, state: 'running'} : observed;
  return latest?.state === 'running' && typeof latest.build_id === 'string' && !!latest.build_id &&
    latest.build_id !== pub.manifest.build_id && latest.at >= pub.updated_at;
}
function matchingSync(snapshot, target) {
  return snapshot?.device_id === target.device_id && snapshot.work_id === target.work_id && snapshot.transport === target.transport && Object.hasOwn(syncLabels, snapshot.status);
}
function safeRing(ring, target) {
  return ring?.device_id === target.device_id && ['device', 'simulator'].includes(ring.source) && (ring.supported === false ||
    ring.supported === true && Number.isSafeInteger(ring.ring_version) && Array.isArray(ring.slots) && ring.slots.length === 3);
}
function errorLabel(error) {
  return ({SYNC_STALE: '同步状态已变化，请重新选择', REVISION_CONFLICT: '作品已换版，请重新打开发布', PREFLIGHT_BLOCKED: '发布检查未通过',
    UNSUPPORTED: '当前设备不支持此操作', IDEMPOTENCY_CONFLICT: '提交记录不一致，请重新打开发布', CLIENT_TIMEOUT: '请求超时，可查询上次提交结果',
    NETWORK_ERROR: '网络不可用，请稍后刷新'})[error?.code] || (error?.status === 409 ? '设备状态已变化，请刷新后重试' : '未能确认设备状态，请刷新后重试');
}

export function devicePublishHtml(state, context) {
  const target = state.target, device = state.devices.find(d => d.id === target.device_id);
  const stale = context.view !== 'app' || context.work?.id !== target.work_id || context.work.rev !== target.rev;
  const locked = state.busy || state.loading || stale || context.dirty || context.busy || !!context.error;
  const ready = !locked && publishSupport(device, target.transport) && canPublish(state.preflight, target) &&
    (target.transport !== 'usb' || context.usbReady && context.usbDeviceId === target.device_id);
  const diagnostic = Array.isArray(state.preflight?.diagnostics) ? state.preflight.diagnostics.filter(d => Object.hasOwn(checks, d?.check)).slice(0, 6) : [];
  const pub = state.publish, snapshot = state.sync, ring = state.ring;
  const preflightPassed = diagnostic.filter(d => d.status === 'pass').length;
  const actions = !locked && !snapshot?.pending && typeof snapshot?.sync_token === 'string' && publishSupport(device, target.transport, 'sync')
    ? ['push', 'pull'].filter(action => snapshot.allowed_actions?.includes(action) && (!state.syncRequest || state.syncRequest.action === action)) : [];
  const progress = pub?.transfer;
  return `<div class="publish-target"><b>v${target.rev}</b><select id="publishDevice" aria-label="发布设备"${state.busy ? ' disabled' : ''}>
    ${state.devices.length ? state.devices.slice(0, 20).map(d => `<option value="${esc(d.id)}"${d.id === target.device_id ? ' selected' : ''}>NOTE4-${esc(String(d.id).slice(-8))}</option>`).join('') : '<option value="">尚未绑定设备</option>'}</select>
    ${button('refresh', '↻', state.busy || state.loading, 'id="publishRefresh" aria-label="刷新设备状态"')}</div>
    <div class="publish-transports" role="group" aria-label="发布方式">${['wifi', 'usb'].map(t => button(t, t === 'wifi' ? 'Wi-Fi' : 'USB', state.busy,
      `id="publishTransport-${t}" aria-pressed="${t === target.transport}"`)).join('')}${button('settings', '设备设置', state.busy)}</div>
    ${stale || context.dirty || context.busy || context.error ? `<p class="publish-warning" role="status">${stale ? '作品已换版，请重新打开发布' : context.dirty ? '源码尚未保存，保存后再发布或同步' : context.busy ? '制作完成后再发布' : '请先修复预览错误'}</p>` : ''}
    ${state.error ? `<p class="publish-warning" role="status">${esc(state.error)}</p>` : ''}
    ${!device ? `<div class="publish-empty">${button('settings', '＋ 添加设备', false, 'id="publishAddDevice"')}${context.canUsb ? button('connect', 'USB 连接') : ''}</div>` : `
    <section class="publish-receipt" aria-label="发布回执">${device.simulated === true ? '<p class="publish-warning">模拟目标，不是实体设备回执。</p>' : ''}<div class="publish-receipt-head"><b role="status">${state.busy ? '正在提交…' : pub ? publishStageLabel(pub.stage) : state.loading ? '检查设备…' : '发布到 NOTE4'}</b><small>${pub ? 'v' + esc(pub.manifest.rev) : device.online ? '设备在线' : '设备离线 · 可等待同步'}</small></div>
    ${pub ? `<ol class="publish-stages">${['queued', 'transferring', 'written', 'running'].map(stage => `<li${stage === pub.stage ? ' aria-current="step"' : ''}>${stages[stage]}</li>`).join('')}</ol>
      ${progress && Number.isFinite(progress.total_bytes) && progress.total_bytes > 0 ? `<progress aria-label="设备确认的传输进度" max="${progress.total_bytes}" value="${Math.min(progress.total_bytes, Math.max(0, progress.received_bytes || 0))}"></progress>` : ''}
      ${pub.stage === 'running' ? '<p class="small">设备已确认运行此安装包，不代表持续在线。</p>' : pub.stage === 'failed' ? '<p class="publish-warning">设备未完成此发布，可明确重试。</p>' : '<p class="small">以设备回执为准，传输完成不等于已运行。</p>'}` : ''}
    ${state.observationEnded ? '<p class="small">暂未收到新的回执，可手动刷新。</p>' : ''}
    <details id="publishChecks"><summary id="publishChecksToggle">发布前检查 <span class="num">${preflightPassed}/${Object.keys(checks).length}</span></summary>
      <ul class="publish-checks">${diagnostic.map(d => `<li><span aria-label="${d.status === 'pass' ? '通过' : d.status === 'blocked' ? '阻塞' : '未检查'}">${d.status === 'pass' ? '✓' : '—'}</span><b>${checks[d.check]}</b>${d.status !== 'pass' && typeof d.message === 'string' ? `<small>${esc(d.message.slice(0, 240))}</small>` : ''}</li>`).join('') || '<li>检查结果暂不可用</li>'}</ul></details>
    ${target.transport === 'usb' && (!context.usbReady || context.usbDeviceId !== target.device_id) ? `<p class="small">${context.canUsb ? '连接并确认同一台 USB 设备后可写入。' : 'USB 写入需使用电脑端 Chrome 或 Edge。'}</p>${context.canUsb ? button('connect', 'USB 连接', locked) : ''}` : ''}
    <button type="button" class="btn solid publish-primary" data-publish-action="publish" id="publishConfirm"${!ready || pub && !['failed'].includes(pub.stage) ? ' disabled' : ''}>${state.requestId && !pub ? '查询上次提交结果' : pub?.stage === 'failed' ? '重新发布此修订' : '↑ 发布 v' + target.rev}</button>
    ${!publishSupport(device, target.transport) ? `<details id="publishLegacy"><summary id="publishLegacyToggle">当前固件未支持新版发布</summary><p class="small">旧版写入不具备新版发布回执与同步保证。</p>${button('legacy', '使用旧版写入', locked || target.transport === 'wifi' && !device.wifi || target.transport === 'usb' && (!context.usbReady || context.usbDeviceId !== target.device_id))}</details>` : ''}
    <details id="publishSync"><summary id="publishSyncToggle">同步 <span>${syncLabels[snapshot?.status] || '未知'}</span></summary>
      ${snapshot && snapshot.status !== 'unavailable' ? `<div class="publish-heads"><span>Studio ${snapshot.studio ? 'v' + esc(snapshot.studio.rev) : '—'}</span><span>设备 ${snapshot.device ? 'v' + esc(snapshot.device.rev) : '—'}</span></div>
      ${snapshot.status === 'conflict' ? '<p class="small">两侧都有改动，请明确选择保留哪一侧。</p>' : ''}
      ${snapshot.pending ? '<p class="small" role="status">同步已排队，等待设备确认</p>' : ''}
      <div class="publish-actions">${actions.map(action => button('sync-' + action, action === 'push' ? '↑ 保留 Studio 状态' : '↓ 取回设备状态', false,
        `id="publishSync-${action}" data-token="${esc(snapshot.sync_token)}"`)).join('')}</div><p class="small">应用数据单独同步，不覆盖源码草稿。</p>` : '<p class="small">当前设备尚无可同步的已验证状态。</p>'}</details>
    <details id="publishRing"><summary id="publishRingToggle">离线版本 <span>${ring?.supported ? (ring.source === 'simulator' ? '模拟器' : '设备回报') : '未支持'}</span></summary>
      ${ring?.supported ? `${ring.source === 'simulator' ? '<p class="publish-warning">模拟器槽位，不是实体设备回执。</p>' : ''}<ol class="publish-slots">${ring.slots.map((slot, index) => {
        const valid = slot && slot.slot === index && Number.isSafeInteger(slot.local_rev) && typeof slot.identity?.id === 'string';
        const active = valid && ring.active_slot === index && ring.active_identity?.id === slot.identity.id;
        return `<li><span>${index + 1}</span><div>${valid ? `<b>本地 ${slot.local_rev}</b><small>${slot.identity.work_id !== target.work_id ? '其他作品' : slot.identity.studio_rev == null ? '未关联 Studio 修订' : 'Studio v' + esc(slot.identity.studio_rev)}</small>` : '<small>空槽位</small>'}</div>${valid ? button('slot', active ? '当前' : '↶ 切换', locked || active || slot.identity.work_id !== target.work_id,
          `id="publishSlot-${index}" data-slot="${index}" data-target="${esc(slot.identity.id)}" data-ring="${ring.ring_version}"`) : ''}</li>`;
      }).join('')}</ol>` : '<p class="small">当前固件未提供离线三槽切换；不会用网页缓存代替设备版本。</p>'}</details>`}`;
}

export function createDevicePublisher({api, getContext, openModal, connect, settings, legacy, transfer, changed = () => {},
  document: doc = globalThis.document, now = Date.now, uuid = () => crypto.randomUUID(),
  setTimer = setTimeout, clearTimer = clearTimeout, storage}) {
  let state, root, generation = 0, timer, deadlineTimer, until = 0, lastFocus = null;
  const context = () => getContext();
  const attemptKey = () => JSON.stringify([context().userId || '', state.target]);
  function attempts() {
    try { const list = JSON.parse((storage || globalThis.sessionStorage)?.getItem('note4.publishAttempts') || '[]'); return Array.isArray(list) ? list.slice(-20) : []; }
    catch { return []; }
  }
  function restoreAttempt() {
    const saved = attempts().find(item => item?.key === attemptKey());
    state.requestId = typeof saved?.request_id === 'string' ? saved.request_id : null;
    state.publishId = typeof saved?.publish_id === 'string' ? saved.publish_id : null;
  }
  function saveAttempt() {
    try { (storage || globalThis.sessionStorage)?.setItem('note4.publishAttempts', JSON.stringify([...attempts().filter(item => item?.key !== attemptKey()),
      {key: attemptKey(), request_id: state.requestId, publish_id: state.publish?.publish_id || null}].slice(-20))); } catch {}
  }
  const current = (g = generation) => g === generation && root?.isConnected && doc.getElementById('dialog')?.open &&
    context().view === 'app' && context().work?.id === state.target.work_id && context().work.rev === state.target.rev;
  const stopTimers = () => { clearTimer(timer); clearTimer(deadlineTimer); };
  function paint() {
    if (!root?.isConnected) return;
    const modal = doc.getElementById('dialog'), top = modal.scrollTop;
    if (root.contains(doc.activeElement)) lastFocus = doc.activeElement.id;
    const focused = root.contains(doc.activeElement) || ['BODY', 'HTML'].includes(doc.activeElement?.tagName) ? lastFocus : null;
    const open = [...root.querySelectorAll('details[open]')].map(el => el.id);
    root.innerHTML = devicePublishHtml(state, context());
    for (const id of open) { const node = doc.getElementById(id); if (root.contains(node)) node.open = true; }
    const target = focused && doc.getElementById(focused);
    if (target && root.contains(target)) target.focus({preventScroll: true});
    modal.scrollTop = top;
  }
  function observe() {
    stopTimers();
    if (!current() || !until || now() >= until) return;
    const active = state.publish && !['running', 'failed'].includes(state.publish.stage) || state.sync?.pending;
    if (!active) return;
    deadlineTimer = setTimer(() => { clearTimer(timer); state.observationEnded = true; paint(); }, until - now());
    if (!doc.hidden) timer = setTimer(() => refresh(), Math.min(5000, until - now()));
  }
  async function refresh() {
    if (!current() || state.loading || state.busy || doc.hidden) return;
    const g = generation, t = {...state.target};
    state.loading = true; state.error = ''; paint();
    try {
      const list = await api('/devices');
      if (!current(g)) return;
      state.devices = Array.isArray(list.devices) ? list.devices.filter(d => typeof d.id === 'string').slice(0, 20) : [];
      if (!t.device_id && state.devices.length) { state.target.device_id = t.device_id = state.devices[0].id; }
      if (!t.device_id) return;
      const base = '/devices/' + encodeURIComponent(t.device_id);
      const jobs = [api(base + '/publish/preflight', 'POST', {work_id: t.work_id, rev: t.rev, transport: t.transport}),
        api(base + '/sync?work_id=' + encodeURIComponent(t.work_id) + '&transport=' + t.transport), api(base + '/green-ring')];
      const publishId = state.publish?.publish_id || state.publishId;
      if (publishId) jobs.push(api(base + '/publish/' + encodeURIComponent(publishId)));
      const results = await Promise.allSettled(jobs);
      if (!current(g) || until && now() >= until) return;
      const [preflight, sync, ring, pub] = results.map(r => r.status === 'fulfilled' ? r.value : null);
      state.preflight = matchingPreflight(preflight, t) ? preflight : null;
      state.sync = matchingSync(sync, t) ? sync : null;
      state.ring = safeRing(ring, t) ? ring : null;
      if (matchingPublish(pub, t)) {
        if (supersededPublish(pub, state.devices.find(d => d.id === t.device_id))) {
          state.publish = state.publishId = state.requestId = null;
          saveAttempt();
        } else {
          state.publish = pub;
          if (!until) until = now() + 120000;
        }
      }
      if (results.some(r => r.status === 'rejected')) state.error = '部分设备状态暂不可用，可刷新重试';
    } catch (error) { if (current(g)) state.error = errorLabel(error); }
    finally { if (current(g)) { state.loading = false; paint(); observe(); } }
  }
  const mutationReady = () => current() && !state.loading && !state.busy && !context().dirty && !context().busy && !context().error;
  async function act(action, element = {}) {
    if (!current()) return;
    if (action === 'refresh') { until = now() + 120000; state.observationEnded = false; return refresh(); }
    if (state.busy) return;
    if (action === 'settings') { close(); return settings(); }
    if (action === 'connect') { close(); await connect(); return open(); }
    if (['wifi', 'usb', 'device'].includes(action)) {
      generation++; stopTimers(); until = 0;
      state.target = {...state.target, ...(action === 'device' ? {device_id: element.value} : {transport: action})};
      Object.assign(state, {loading: false, publish: null, preflight: null, sync: null, ring: null, requestId: null, syncRequest: null, observationEnded: false});
      restoreAttempt();
      paint(); return refresh();
    }
    if (!mutationReady()) { paint(); return; }
    const g = generation, t = {...state.target}, base = '/devices/' + encodeURIComponent(t.device_id);
    const device = state.devices.find(d => d.id === t.device_id);
    const body = {work_id: t.work_id, rev: t.rev, transport: t.transport};
    const syncAction = action.startsWith('sync-') ? action.slice(5) : null;
    if (action === 'publish' && (!publishSupport(device, t.transport) || !canPublish(state.preflight, t) ||
        state.publish && state.publish.stage !== 'failed' || t.transport === 'usb' && (!context().usbReady || context().usbDeviceId !== t.device_id))) return;
    if (syncAction && (!publishSupport(device, t.transport, 'sync') || state.sync?.pending || !['push', 'pull'].includes(syncAction) ||
        !state.sync?.allowed_actions?.includes(syncAction) || !state.sync.sync_token || element.dataset?.token !== state.sync.sync_token ||
        state.syncRequest && (state.syncRequest.action !== syncAction || state.syncRequest.token !== state.sync.sync_token))) return;
    const slot = action === 'slot' ? state.ring?.slots?.[Number(element.dataset?.slot)] : null;
    if (action === 'slot' && (!state.ring?.supported || slot?.identity?.work_id !== t.work_id || slot.slot !== Number(element.dataset?.slot) || slot.identity.id !== element.dataset?.target ||
        String(state.ring.ring_version) !== element.dataset?.ring || state.ring.active_identity?.id === slot.identity.id)) return;
    if (!['publish', 'legacy', 'slot'].includes(action) && !syncAction) return;
    state.busy = true; state.error = ''; paint();
    try {
      if (action === 'publish') {
        if (state.publish?.stage === 'failed') state.requestId = null;
        state.requestId ||= uuid();
        saveAttempt(); // Metadata only: preserve an unknown POST outcome without storing source or sync tokens.
        const pub = await api(base + '/publish', 'POST', {...body, request_id: state.requestId});
        if (!current(g)) return;
        if (!matchingPublish(pub, t)) throw Error('mismatched publish');
        state.publish = pub;
        saveAttempt();
        if (t.transport === 'usb' && !['running', 'failed'].includes(pub.stage)) await transfer(pub, () => current(g) && context().usbDeviceId === t.device_id);
      } else if (syncAction) {
        state.syncRequest ||= {id: uuid(), action: syncAction, token: state.sync.sync_token};
        const snapshot = await api(base + '/sync', 'POST', {work_id: t.work_id, transport: t.transport, action: syncAction, sync_token: state.syncRequest.token, request_id: state.syncRequest.id});
        if (current(g) && matchingSync(snapshot, t)) { state.sync = snapshot; state.syncRequest = null; }
      } else if (action === 'slot') {
        const ring = await api(base + '/green-ring/switch', 'POST', {expected_ring_version: state.ring.ring_version,
          expected_active_id: state.ring.active_identity?.id ?? null, slot: slot.slot, target_id: slot.identity.id});
        if (current(g) && safeRing(ring, t)) state.ring = ring;
      } else {
        if (publishSupport(device, t.transport) || t.transport === 'wifi' && !device?.wifi ||
            t.transport === 'usb' && (!context().usbReady || context().usbDeviceId !== t.device_id)) return;
        await legacy(t, () => current(g));
      }
      if (current(g)) { until = now() + 120000; state.observationEnded = false; await changed(); }
    } catch (error) {
      if (!current(g)) return;
      state.error = errorLabel(error);
      if (error.status === 409) {
        state.preflight = matchingPreflight(error.preflight, t) ? error.preflight : null;
        state.sync = matchingSync(error.snapshot, t) ? error.snapshot : null;
        state.ring = null; // Replaced tokens must be explicitly reread; never replay a decision.
        state.syncRequest = null;
      }
    } finally {
      if (current(g)) { state.busy = false; paint(); observe(); }
    }
  }
  function close() { generation++; stopTimers(); if (root?.isConnected) doc.getElementById('dialog')?.close(); root = null; }
  async function open() {
    generation++; stopTimers(); until = 0; lastFocus = null;
    const c = context();
    if (c.view !== 'app' || !c.work) return;
    state = {target: {work_id: c.work.id, rev: c.work.rev, device_id: c.deviceId || c.usbDeviceId || '', transport: c.usbReady && c.usbDeviceId === (c.deviceId || c.usbDeviceId) ? 'usb' : 'wifi'},
      devices: c.devices || [], busy: false, loading: false};
    restoreAttempt();
    openModal('发布到设备', '<div id="devicePublishMount"></div>', true);
    root = doc.getElementById('devicePublishMount');
    root.addEventListener('click', event => { const el = event.target.closest('[data-publish-action]'); if (el && root?.contains(el)) act(el.dataset.publishAction, el).catch(error => { if (current()) { state.error = errorLabel(error); paint(); } }); });
    root.addEventListener('change', event => { if (event.target.id === 'publishDevice') act('device', event.target); });
    doc.getElementById('dialog').addEventListener('close', () => { generation++; stopTimers(); }, {once: true});
    paint(); await refresh();
  }
  doc.addEventListener('visibilitychange', () => { if (!root?.isConnected) return; clearTimer(timer); if (!doc.hidden && (!until || now() < until)) refresh(); });
  globalThis.addEventListener?.('pagehide', () => { generation++; stopTimers(); });
  return {open, close, act, refresh, getState: () => state};
}
