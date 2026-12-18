const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const list = value => Array.isArray(value) ? value.slice(0, 32) : [];
export const STUDIO_TARGETS = Object.freeze({'note4-nd4a': 'NOTE4', 'next-zxa': 'NOTE Next'});
const LEVELS = Object.freeze({static: '静态检查', simulated: '模拟执行', browser_wasm: '浏览器 Wasm', native_device: '实体设备'});
const own = (object, key) => object && Object.hasOwn(object, key);

export function unifiedStarterSpec(starter, capabilities, appId = crypto.randomUUID().replaceAll('-', '').slice(0, 8)) {
  const base = list(capabilities?.templates).find(item => item?.id === 'js')?.configuration;
  if (base?.schema_version !== 1 || base.kind !== 'js' || base.template?.id !== 'js' || !base.js || starter?.unified_project?.version !== 1 || !/^[a-z0-9]{8}$/.test(appId)) return null;
  return {...structuredClone(base), title: starter.title, js: {...structuredClone(base.js), app_id: appId, source: ''}, unified_project: structuredClone(starter.unified_project)};
}

export function matchingTargetRecord(record, work, target) {
  return !!record && own(STUDIO_TARGETS, target) && record.work_id === work?.id &&
    Number.isSafeInteger(record.rev) && record.rev === work?.rev && record.target === target;
}

export function targetEvidenceModel(record, work, target) {
  if (!matchingTargetRecord(record, work, target)) return null;
  const evidence = record.evidence;
  const build = record.build;
  if (!evidence || evidence.target !== target || evidence.rev !== work.rev ||
      evidence.work_id !== undefined && evidence.work_id !== work.id || !own(LEVELS, evidence.level) ||
      !matchingTargetRecord(build, work, target) || build.artifact?.digest !== evidence.digest) return null;
  const required = work.spec?.unified_project?.profile === 'daily-counter/v1' && ['simulated', 'browser_wasm'].includes(evidence.level)
    ? ['daily-counter.cold-start', 'daily-counter.increment', 'daily-counter.undo', 'daily-counter.readable-content', 'daily-counter.visible-count-change'] : [];
  const missing = required.filter(id => !list(evidence.checks).some(check => check?.id === id));
  return {level: evidence.level, label: LEVELS[evidence.level], checks: [...list(evidence.checks), ...missing.map(id => ({id, status: 'not_checked'}))], missing,
    passed: Array.isArray(evidence.checks) && evidence.checks.length > 0 && evidence.checks.every(check => typeof check?.id === 'string' && check.status === 'pass') && required.every(id => evidence.checks.some(check => check.id === id && check.status === 'pass')),
    digest: typeof evidence.digest === 'string' && /^[a-f0-9]{64}$/.test(evidence.digest) ? evidence.digest : null,
    recorded_at: Number.isFinite(evidence.recorded_at) ? evidence.recorded_at : null};
}

export function targetAgentState(context, target) {
  const task = context.task?.work_id === context.work?.id ? context.task : null;
  const state = task?.agent_state?.targets?.[target];
  if (matchingTargetRecord(state, context.work, target)) return state;
  const wiki = context.work?.project_wiki?.targets?.[target];
  return matchingTargetRecord(wiki, context.work, target) ? wiki : null;
}

export function targetAgentHtml(context, target) {
  const state = targetAgentState(context, target);
  const name = STUDIO_TARGETS[target];
  if (!name || !context.work || !Number.isSafeInteger(context.work.rev)) return '';
  return `<section class="target-agent-scope" aria-label="${name} 目标记录"><div class="target-meta"><b>${name}</b><span>v${context.work.rev}</span></div>
    <p class="small">${state ? Number.isSafeInteger(state.last_green_rev) && state.last_green_rev <= state.rev ? '目标检查记录 · v' + state.last_green_rev : '尚无目标检查记录' : '尚无此目标的制作记录'}</p>
    ${state?.migration && state.migration.source_rev === state.rev && Number.isSafeInteger(state.migration.from_abi) && Number.isSafeInteger(state.migration.to_abi) ? `<p class="small">迁移提案 · ABI ${state.migration.from_abi} → ${state.migration.to_abi}</p>` : ''}
    ${state?.rollback?.requires_approval === true && Number.isSafeInteger(state.rollback.source_rev) && state.rollback.source_rev <= state.rev ? `<p class="small">回退建议 · v${state.rollback.source_rev} · 需单独确认</p>` : ''}
    <ol class="agent-events">${list(context.task?.work_id === context.work?.id ? context.task.agent_state?.recovery : []).filter(event => matchingTargetRecord(event?.target, context.work, target))
      .map(event => ({interrupted: '制作中断', resumed: '继续制作', changeset_rolled_back: '变更已回退', changeset_rejected: '变更未采用', model_retry: '模型重试', tool_failed: '操作未完成', context_compacted: '上下文已整理', stalled: '制作已暂停'})[event.kind])
      .filter(Boolean).map(label => `<li>${esc(label)}</li>`).join('')}</ol></section>`;
}

const icon = kind => `<svg class="studio-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${kind === 'compare' ? '<rect x="2" y="5" width="8" height="14" rx="1"/><rect x="14" y="5" width="8" height="14" rx="1"/>' : kind === 'refresh' ? '<path d="M20 7v5h-5M4 17v-5h5M19 11a7 7 0 0 0-12-5M5 13a7 7 0 0 0 12 5"/>' : '<rect x="4" y="3" width="16" height="16" rx="2"/><path d="M9 22h6M12 19v3"/>'}</svg>`;
const action = (name, label, disabled = false, extra = '') => `<button type="button" id="target-${name}" class="btn sm ${extra}" data-target-action="${name}"${disabled ? ' disabled' : ''}>${label}</button>`;

export function targetToolbarHtml(state, context) {
  return `<div class="target-toolbar"><div class="seg" role="group" aria-label="预览目标">${Object.entries(STUDIO_TARGETS).map(([key, name]) =>
    `<button type="button" id="target-pick-${key}" data-target-pick="${key}" aria-pressed="${state.selected === key}" aria-controls="${key === 'note4-nd4a' ? 'legacyPreview' : 'nextPreview'}">${name}</button>`).join('')}</div>
    <button type="button" id="target-compare" class="target-icon" data-target-action="compare" aria-label="${state.compare ? '退出目标对比' : '对比两个目标'}" title="${state.compare ? '退出目标对比' : '对比两个目标'}" aria-pressed="${!!state.compare}">${icon('compare')}</button>
    <button type="button" id="target-refresh" class="target-icon" data-target-action="refresh" aria-label="重新读取目标状态" title="重新读取目标状态"${state.loading || state.busy ? ' disabled' : ''}>${icon('refresh')}</button>
    <span class="small num">v${context.work.rev}</span></div>`;
}

function unavailableReason(reason) {
  const labels = {WORK_TARGET_UNAVAILABLE: '当前工程不支持此目标；不进行 ES5 与 C++ 互转', NO_BUILD: '尚未构建此目标的当前版本',
    BUILD_STALE: '绘制器已更新，请重新构建当前目标',
    NO_NATIVE_EVIDENCE: '尚无该版本的实体设备验证', CHECKS_BLOCKED: '检查存在阻断项',
    TOOLCHAIN_UNAVAILABLE: '当前服务未配置目标工具链', TOOLCHAIN_MISMATCH: '工具链版本不匹配，不使用替代版本构建',
    TARGET_DISABLED: '当前服务未启用此目标', PREVIEW_RUNTIME_UNAVAILABLE: '当前服务未提供此目标的预览执行器', REPLAY_FAILED: '此目标的预览回放未通过',
    legacy_js_only: '当前 ES5 工程只支持 NOTE4，不会自动转换为 C++', project_required: '此作品尚未包含双代工程',
    sdk_unavailable: '当前服务未配置目标 SDK', toolchain_unavailable: '当前服务未配置目标工具链',
    native_device_unverified: '尚无该版本的实体设备验证', preview_unavailable: '此目标暂无可用的浏览器预览'};
  return own(labels, reason) ? labels[reason] : '当前目标暂不可用';
}

export function targetPanelHtml(state, context, target) {
  const name = STUDIO_TARGETS[target];
  if (!name) return '';
  const capability = state.cap?.v40?.version === 1 && list(state.cap.v40.targets).find(item => item?.target === target);
  const record = state.records?.[target], proof = targetEvidenceModel(record, context.work, target);
  const snapshot = matchingTargetRecord(record, context.work, target) ? record : null;
  const unavailable = target === 'next-zxa' && !context.work.spec.unified_project || snapshot?.reason === 'WORK_TARGET_UNAVAILABLE';
  const blocked = state.loading || state.busy || context.dirty || context.busy || !capability?.supported || unavailable;
  return `<section class="target-summary" aria-label="${name} 验证与发布"><div class="target-meta"><b>${name}</b><span>${target === 'next-zxa' ? '.zxa' : '.nd4a'}</span>
    ${capability?.sdk_version ? `<small>SDK ${esc(capability.sdk_version)}</small>` : ''}</div>
    ${!capability?.supported || unavailable ? `<p class="small target-warning">${unavailableReason(unavailable ? 'WORK_TARGET_UNAVAILABLE' : capability?.reason)}</p>` : `<p class="small" role="status">${proof ? proof.label + (proof.passed ? '通过' : ' · 检查未全部完成') + (proof.level === 'native_device' ? '' : ' · 不代表真机通过') : '尚无当前版本的验证证据'}</p>`}
    ${context.dirty ? '<p class="small target-warning">源码草稿未保存；以下操作基于已保存版本。</p>' : ''}
    ${proof?.digest ? `<details id="targetDigest-${target}"><summary id="targetDigestToggle-${target}">构建标识</summary><code>${proof.digest}</code></details>` : ''}
    ${snapshot?.diagnostics?.length ? `<details id="targetDiagnostics-${target}"><summary id="targetDiagnosticsToggle-${target}">查看阻断项</summary><ul>${list(snapshot.diagnostics).map(item =>
      `<li>${esc(item.path || '')}${Number.isSafeInteger(item.line) && item.line > 0 ? ' · 第 ' + item.line + ' 行' : ''}<span>${esc(own(LEVELS, item.level) ? LEVELS[item.level] : '目标检查未通过')}</span></li>`).join('')}</ul></details>` : ''}</section>`;
}

export function targetArtifactUrl(build, origin = globalThis.location?.origin) {
  if (!build?.build_id || typeof build.artifact?.artifact_url !== 'string') return null;
  try {
    const url = new URL(build.artifact.artifact_url, origin);
    return url.origin === origin && url.pathname === '/api/builds/' + encodeURIComponent(build.build_id) + '/artifact' && !url.search && !url.hash ? url.href : null;
  } catch { return null; }
}

export function validTargetPreview(response, work, target, origin = globalThis.location?.origin) {
  const proof = targetEvidenceModel(response, work, target), p = response?.preview, s = response?.screen;
  const next = target === 'next-zxa';
  if (!proof?.passed || proof.level !== (next ? 'browser_wasm' : 'simulated') || p?.status !== 'ready' ||
      p.renderer !== (next ? 'next_browser_wasm' : 'note4_vm') || !targetArtifactUrl(response.build, origin) ||
      p.artifact_url !== response.build.artifact.artifact_url || s?.width !== (next ? 480 : 400) || s.height !== (next ? 800 : 300) ||
      s.grays !== (next ? 4 : 16) || s.pixel_format !== (next ? 'gray2-msb' : 'gray4') || s.stride_bytes !== (next ? 120 : 200) ||
      typeof p.image !== 'string' || p.image.length > 4200000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(p.image)) return false;
  try {
    const header = Uint8Array.from(atob(p.image.slice(22, 66)), ch => ch.charCodeAt(0));
    const view = new DataView(header.buffer);
    return header.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(12) === 0x49484452 && view.getUint32(16) === s.width && view.getUint32(20) === s.height;
  } catch { return false; }
}

const CHECK_NAMES = {source: '源文件', project: '统一工程', profile: '生成器', toolchain: '工具链', build: '构建', package: '安装包',
  artifact: '安装包', digest: '摘要', sdk: 'SDK', abi: 'ABI', preview: '预览回放', wasm: '浏览器执行', native: '实体设备',
  native_device: '实体设备', device: '目标设备', transport: '连接方式', size: '安装包大小', state: '状态兼容', revision: '修订版本',
  target_available: '目标可用', package_digest: '安装包摘要', package_abi: '安装包 ABI', elf_payload: '原生 ELF 文件', wasm_payload: '浏览器 Wasm 文件',
  preview_frame: '预览帧', native_evidence: '真机证据', device_target_transport: '设备与连接', package_compatibility: '安装包兼容',
  activation_history: '激活历史', state_compatibility: '状态兼容', 'daily-counter.cold-start': '冷启动', 'daily-counter.increment': '记录一次饮水', 'daily-counter.undo': '撤销一次记录',
  'daily-counter.readable-content': '标题、计数与操作可读', 'daily-counter.visible-count-change': '计数变化可见'};
export function targetChecksHtml(checks) {
  return `<ul class="target-checks">${list(checks).map(check => `<li><span>${esc(own(CHECK_NAMES, check?.id) ? CHECK_NAMES[check.id] : '目标检查')}${check?.code ? `<small>${esc(check.code)}</small>` : ''}</span><b>${({pass: '通过', fail: '未通过', not_checked: '未验证'})[check?.status] || '未验证'}</b></li>`).join('') || '<li>暂无检查记录</li>'}</ul>`;
}
const keyOf = context => JSON.stringify([context.view, context.userId, context.work?.id, context.work?.rev]);

export function createStudioTargets({api, getContext, openModal, onSelection = () => {}, notify = () => {}, document: doc = globalThis.document,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, origin = globalThis.location?.origin, download}) {
  let generation = 0, bound = '', modal, modalGeneration = 0, expiryTimer, selectionGeneration = 0, operationId = 0;
  const state = {selected: 'note4-nd4a', compare: false, cap: null, records: {}, frames: {}, loading: false, busy: false, error: ''};
  const current = (run = generation) => (typeof run === 'object' ? run.generation === generation && run.selection === selectionGeneration : run === generation) && bound === keyOf(getContext()) && getContext().view === 'app';
  const path = (target, suffix = '') => '/works/' + encodeURIComponent(getContext().work.id) + '/targets/' + target + suffix;
  const supported = target => state.cap?.v40?.version === 1 && list(state.cap.v40.targets).some(c => c?.target === target && c.supported === true);
  const canAct = target => current() && !state.busy && !state.loading && !doc.hidden && !getContext().dirty && !getContext().busy && supported(target) &&
    !(target === 'next-zxa' && !getContext().work.spec.unified_project) && state.records[target]?.reason !== 'WORK_TARGET_UNAVAILABLE';
  const hasBuild = target => matchingTargetRecord(state.records[target]?.build, getContext().work, target) && !!targetArtifactUrl(state.records[target].build, origin);
  function primary() {
    const target = state.selected, context = getContext(), record = state.records[target], proof = targetEvidenceModel(record, context.work, target);
    let name = 'evidence', label = '查看目标状态';
    if (supported(target) && !(target === 'next-zxa' && !context.work?.spec.unified_project) && record?.reason !== 'WORK_TARGET_UNAVAILABLE') {
      if (!hasBuild(target)) { name = 'build'; label = '构建 ' + STUDIO_TARGETS[target]; }
      else if (!proof || proof.level === 'static' || proof.passed && proof.level !== 'native_device' && !validTargetPreview(state.frames[target], context.work, target, origin)) { name = 'preview'; label = '运行验证'; }
      else label = proof.level === 'native_device' && proof.passed && record.deliverable ? '发布前检查' : '查看验证结果';
    }
    return {name, label: state.loading ? '读取目标状态…' : state.busy ? state.busyLabel || '正在处理…' : label,
      disabled: state.loading || state.busy || !current() || (name !== 'evidence' && !canAct(target))};
  }
  function reportError(label, message) {
    state.error = label + '：' + message;
    if (!modal || !doc.getElementById('dialog')?.open) notify(state.error);
  }
  function keepRecord(response, target) {
    if (!matchingTargetRecord(response, getContext().work, target)) throw Error('目标或修订与当前工程不匹配，请重新读取');
    const previous = state.records[target]?.build?.artifact?.digest;
    state.records[target] = response;
    if (previous !== response.build?.artifact?.digest) delete state.frames[target];
  }
  function patch(root, html) {
    if (!root || root.targetHtml === html) return;
    const focus = root.contains(doc.activeElement) ? doc.activeElement?.id : null;
    const open = [...root.querySelectorAll('details[open]')].map(node => node.id), top = root.scrollTop;
    root.innerHTML = html; root.targetHtml = html;
    for (const id of open) { const node = doc.getElementById(id); if (root.contains(node)) node.open = true; }
    if (focus) doc.getElementById(focus)?.focus({preventScroll: true});
    root.scrollTop = top;
  }
  function frameHtml(target, context) {
    const response = state.frames[target];
    const ready = validTargetPreview(response, context.work, target, origin);
    const proof = targetEvidenceModel(state.records[target], context.work, target);
    const failedReplay = proof && ['simulated', 'browser_wasm'].includes(proof.level) && !proof.passed;
    const capability = list(state.cap?.v40?.targets).find(c => c?.target === target);
    const reason = target === 'next-zxa' && !context.work.spec.unified_project ? 'WORK_TARGET_UNAVAILABLE' : !capability?.supported ? capability?.reason : state.records[target]?.preview?.reason || state.records[target]?.reason;
    return `<section class="target-frame"><div class="target-caption"><b>${STUDIO_TARGETS[target]}</b><span>${ready ? response.screen.width + ' × ' + response.screen.height + ' · 帧快照' : '暂无安装包预览'}</span></div>
      ${ready ? `<div class="target-next-screen"><img src="${response.preview.image}" width="${response.screen.width}" height="${response.screen.height}" style="--frame-width:${response.screen.width}px;aspect-ratio:${response.screen.width}/${response.screen.height}" alt="${STUDIO_TARGETS[target]} 已保存版本的执行帧快照；非实时交互"></div>` : `<div class="target-empty">${icon('screen')}<p>${state.loading ? '正在读取目标状态…' : failedReplay ? '回放检查未全部通过，未采用此帧' : unavailableReason(reason || 'NO_BUILD')}</p>${state.selected !== target ? `<button type="button" class="btn sm" data-target-pick="${target}">查看 ${STUDIO_TARGETS[target]}</button>` : ''}</div>`}</section>`;
  }
  function paint() {
    if (!current()) return;
    const context = getContext(), preview = doc.getElementById('previewPane');
    if (!preview) return;
    const legacy = !context.work.spec.unified_project && state.selected === 'note4-nd4a' && !state.compare;
    preview.dataset.previewTarget = state.selected;
    preview.classList.toggle('target-comparing', state.compare);
    const old = doc.getElementById('legacyPreview'); if (old) old.hidden = !legacy;
    patch(doc.getElementById('targetToolbarMount'), targetToolbarHtml(state, context));
    const frames = doc.getElementById('targetFrameMount');
    if (frames) {
      frames.hidden = legacy;
      frames.classList.toggle('is-compare', state.compare);
      patch(frames, legacy ? '' : (state.compare ? Object.keys(STUDIO_TARGETS) : [state.selected]).map(target => frameHtml(target, context)).join(''));
    }
    patch(doc.getElementById('targetStatusMount'), targetPanelHtml(state, context, state.selected));
    if (context.work?.spec.unified_project || state.selected === 'next-zxa') {
      const next = primary();
      for (const id of ['pushBtn', 'previewPushBtn']) {
        const button = doc.getElementById(id); if (button) { button.textContent = next.label; button.disabled = next.disabled; }
      }
    }
    if (modal && doc.getElementById('dialog')?.open) paintModal();
  }
  const friendly = error => ({BUILD_STALE: '构建确认已失效，请重新检查', BUILD_EXPIRED: '构建确认已过期，请重新检查',
    PREVIEW_STALE: '预览对应的安装包已改变，请重新读取', REVISION_CONFLICT: '工程已换版，请重新打开',
    PUBLISH_STALE: '设备或安装包状态已改变，请重新检查', PUBLISH_EXPIRED: '发布确认已过期，请重新检查',
    PREFLIGHT_BLOCKED: '目标检查未通过；不会提交发布', UNSUPPORTED: '当前工程或工具链不支持此目标',
    FORBIDDEN: '没有此目标操作的权限', CLIENT_TIMEOUT: '目标服务未在规定时间内响应，请稍后重试'})[error?.code] || '目标操作未完成，请重新检查';
  async function request(fn, timeout = 90000) {
    let timer;
    try { return await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimer(() => reject({code: 'CLIENT_TIMEOUT'}), timeout); })]); }
    finally { clearTimer(timer); }
  }
  async function inspect(run) {
    const context = getContext();
    const cap = await request(() => api('/capabilities'));
    if (!current(run)) return;
    state.cap = cap;
    if (cap?.v40?.version !== 1) return;
    await Promise.all(Object.keys(STUDIO_TARGETS).map(async target => {
      if (!supported(target)) return;
      const response = await request(() => api(path(target) + '?rev=' + context.work.rev));
      if (current(run)) keepRecord(response, target);
    }));
  }
  function sync() {
    const context = getContext(), next = keyOf(context);
    if (next === bound) { paint(); return; }
    const sameWork = bound && JSON.parse(bound)[2] === context.work?.id && JSON.parse(bound)[1] === context.userId;
    if (doc.getElementById('targetDialogMount') && doc.getElementById('dialog')?.open) doc.getElementById('dialog').close();
    bound = next; const run = ++generation;
    modal = null; modalGeneration++; operationId++; clearTimer(expiryTimer);
    Object.assign(state, {records: {}, frames: {}, busy: false, loading: context.view === 'app', error: ''});
    if (!sameWork) { state.selected = 'note4-nd4a'; state.compare = false; }
    if (context.view !== 'app') return;
    paint();
    inspect(run).catch(error => { if (current(run)) reportError('读取目标状态', friendly(error)); }).finally(() => { if (current(run)) { state.loading = false; paint(); } });
  }
  function setSelection(target) {
    if (!own(STUDIO_TARGETS, target) || !current()) return;
    if (modal && doc.getElementById('dialog')?.open) doc.getElementById('dialog').close();
    selectionGeneration++;
    state.selected = target; state.error = ''; modal = null; modalGeneration++; clearTimer(expiryTimer);
    paint(); onSelection(target);
  }
  async function operation(target, fn, label = '目标操作') {
    if (!canAct(target)) return;
    const run = {generation, selection: selectionGeneration}, id = ++operationId; state.busy = true; state.busyLabel = label + '…'; state.error = ''; paint();
    try { await fn(run); }
    catch (error) {
      if (current(run)) {
        reportError(label, friendly(error));
        if (error?.status === 409 || ['CLIENT_TIMEOUT', 'NETWORK_ERROR'].includes(error?.code)) { if (modal) { modal.kind = 'invalid'; modal.data = matchingTargetRecord(error.snapshot, getContext().work, target) ? error.snapshot : {}; } modalGeneration++; clearTimer(expiryTimer); delete state.frames[target]; }
      }
    } finally { if (run.generation === generation && id === operationId) { state.busy = false; paint(); } }
  }
  function armExpiry() {
    clearTimer(expiryTimer);
    if (!Number.isFinite(modal?.data?.expires_at)) return;
    const run = modalGeneration;
    expiryTimer = setTimer(() => { if (run === modalGeneration) paint(); }, Math.max(0, modal.data.expires_at - now()));
  }
  function openDecision(kind, target, data) {
    state.error = '';
    modal = {kind, target, data}; const id = ++modalGeneration;
    openModal(STUDIO_TARGETS[target] + ' · ' + (kind === 'build' ? '构建检查' : '验证与发布'), '<div id="targetDialogMount"></div>');
    doc.getElementById('dialog')?.addEventListener('close', () => { if (id === modalGeneration) { modal = null; modalGeneration++; clearTimer(expiryTimer); } }, {once: true});
    paintModal(); armExpiry();
  }
  function paintModal() {
    if (!modal || !current()) return;
    const context = getContext(), {target, data, kind} = modal, proof = targetEvidenceModel(data, context.work, target);
    const expired = !Number.isFinite(data?.expires_at) || data.expires_at <= now();
    const eligible = canAct(target) && matchingTargetRecord(data, context.work, target);
    let html = `<div class="target-meta"><b>${STUDIO_TARGETS[target]}</b><span>v${context.work.rev}</span></div>`;
    if (context.dirty) html += '<p class="target-warning" role="status">源码草稿未保存，不能确认操作。</p>';
    if (state.error) html += `<p class="target-warning" role="alert">${esc(state.error)}</p>`;
    html += targetChecksHtml(data?.checks || proof?.checks);
    if (kind === 'build') {
      html += '<p class="small">生成该目标的安装包；不发布到设备，也不标记真机通过。</p>';
      if (data?.build_token) html += action('confirmBuild', '确认构建', !eligible || expired, 'solid');
      else html += `<p class="target-warning">${unavailableReason(data?.reason || data?.capability?.reason)}</p>`;
      if (data?.build_token && expired) html += '<p class="small">确认已过期，请重新检查。</p>';
    } else if (kind === 'publish') {
      html += `<p class="small">${esc(modal.deviceId)} · Wi-Fi · ${modal.publishAction === 'update' ? '更新' : '安装'}</p>`;
      if (data?.publish_token) html += action('confirmPublish', '确认发布到此设备', !eligible || expired || !data.ok || !proof?.passed || proof.level !== 'native_device' || data.deliverable !== true, 'solid');
      else html += `<p class="target-warning">${unavailableReason(data?.reason || 'NO_NATIVE_EVIDENCE')}</p>`;
    } else if (kind === 'invalid') {
      html += action('refresh', '重新读取状态', state.loading || state.busy);
    } else {
      html += `<p class="small">${proof ? proof.label : '暂无目标验证'}${proof?.level !== 'native_device' ? ' · 不代表真机通过' : ''}</p>`;
      if (data?.build) html += `<details id="targetToolchain-${target}"><summary id="targetToolchainToggle-${target}">构建标识与工具链</summary><dl><dt>SDK</dt><dd>${esc(data.build.sdk_version)}</dd>${Object.entries(data.build.toolchain || {}).map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join('')}<dt>安装包摘要</dt><dd><code>${esc(data.build.artifact?.digest)}</code></dd></dl></details>`;
      html += targetAgentHtml(context, target);
      if (hasBuild(target)) {
        html += `<div class="target-actions">${action('download', '下载安装包', state.busy)}${action('preview', '重新回放', !eligible)}${action('build', '重新检查构建', !eligible)}`;
      const choices = list(context.devices).filter(device => device.v40?.version === 1 && list(device.v40.targets).some(c => c?.target === target && c.supported === true && c.transport === 'wifi'));
        html += '</div>';
        if (choices.length) html += `<div class="target-publish-controls"><label>目标设备<select id="target-device">${choices.map(device => `<option value="${esc(device.id)}">${esc(device.name || device.id)}</option>`).join('')}</select></label><label>操作<select id="target-publish-action"><option value="install">安装</option><option value="update">更新</option></select></label>${action('preflightPublish', '发布检查', !eligible)}</div>`;
        else html += '<p class="small">尚无支持此目标的 Wi-Fi 设备；不会回退到另一目标或旧版写入。</p>';
        if (!data.deliverable || !proof?.passed || proof.level !== 'native_device') html += '<p class="target-warning">缺少通过的真机证据，普通发布保持关闭。</p>';
      }
    }
    patch(doc.getElementById('targetDialogMount'), html);
  }
  async function preview(target) {
    await operation(target, async run => {
      if (!hasBuild(target)) throw {code: 'PREVIEW_STALE'};
      const response = await request(() => api(path(target, '/preview'), 'POST', {rev: getContext().work.rev, build_id: state.records[target].build.build_id}));
      if (!current(run)) return;
      keepRecord(response, target);
      if (modal?.kind === 'evidence' && modal.target === target) modal.data = response;
      if (!validTargetPreview(response, getContext().work, target, origin)) {
        delete state.frames[target]; reportError('运行验证', response.preview?.status === 'unsupported' ? unavailableReason(response.preview.reason) : targetEvidenceModel(response, getContext().work, target)?.passed === false ? '回放检查未全部通过，未采用新帧' : '预览与目标或安装包不匹配，未显示'); return;
      }
      state.frames[target] = response;
    }, '运行验证');
  }
  async function act(name) {
    const target = modal?.target || state.selected;
    if (name === 'refresh') {
      if (!current() || state.busy || state.loading) return;
      const run = generation; state.loading = true; state.error = ''; paint();
      try { await inspect(run); if (current(run) && modal) modal.data = state.records[modal.target] || {}; }
      catch (error) { if (current(run)) reportError('读取目标状态', friendly(error)); }
      finally { if (current(run)) { state.loading = false; paint(); } }
      return;
    }
    if (name === 'compare') { state.compare = !state.compare; paint(); onSelection(state.selected); return; }
    if (name === 'preview') return preview(target);
    if (name === 'evidence') return openDecision('evidence', target, state.records[target] || {work_id: getContext().work.id, rev: getContext().work.rev, target});
    if (name === 'download') {
      if (!hasBuild(target) || state.busy) return;
      const build = state.records[target].build, url = targetArtifactUrl(build, origin);
      if (download) download(url, target === 'next-zxa' ? 'application.zxa' : 'application.nd4a');
      return;
    }
    if (name === 'build') {
      if (!canAct(target)) return;
      openDecision('build', target, {work_id: getContext().work.id, rev: getContext().work.rev, target});
      const decision = modal;
      return operation(target, async run => {
      const response = await request(() => api(path(target, '/build/preflight'), 'POST', {rev: getContext().work.rev}));
      if (!current(run)) return;
      keepRecord(response, target);
      if (modal === decision && doc.getElementById('dialog')?.open) { modal.data = response; armExpiry(); }
      }, '读取构建检查');
    }
    if (name === 'confirmBuild') {
      const decision = modal, token = decision?.data?.build_token;
      if (decision?.kind !== 'build' || !token || decision.data.expires_at <= now()) return;
      await operation(target, async run => {
        const response = await request(() => api(path(target, '/build'), 'POST', {rev: decision.data.rev, build_token: token}), 260000);
        if (!current(run)) return;
        keepRecord(response, target);
        if (modal === decision) { modal = null; modalGeneration++; doc.getElementById('dialog')?.close(); }
      }, '构建');
      return;
    }
    if (name === 'preflightPublish') {
      const deviceId = doc.getElementById('target-device')?.value, publishAction = doc.getElementById('target-publish-action')?.value;
      const device = list(getContext().devices).find(d => d.id === deviceId);
      if (!device || !['install', 'update'].includes(publishAction) || device.v40?.version !== 1 ||
          !list(device.v40.targets).some(c => c.target === target && c.supported === true && c.transport === 'wifi')) return;
      const priorDecision = modal;
      return operation(target, async run => {
        const response = await request(() => api('/devices/' + encodeURIComponent(deviceId) + '/target-publish/preflight', 'POST', {work_id: getContext().work.id, rev: getContext().work.rev, target, transport: 'wifi', action: publishAction}));
        if (!current(run)) return;
        keepRecord(response, target);
        if (modal !== priorDecision || !doc.getElementById('dialog')?.open) return;
        openDecision('publish', target, response);
        Object.assign(modal, {deviceId, publishAction}); paintModal();
      }, '读取发布检查');
    }
    if (name === 'confirmPublish') {
      const decision = modal, data = decision?.data, proof = targetEvidenceModel(data, getContext().work, target);
      if (decision?.kind !== 'publish' || !data.ok || !data.publish_token || data.expires_at <= now() || !data.deliverable || !proof?.passed || proof.level !== 'native_device' ||
          data.device_id !== decision.deviceId || data.transport !== 'wifi' || data.action !== decision.publishAction) return;
      return operation(target, async run => {
        decision.requestId ||= crypto.randomUUID();
        const response = await request(() => api('/devices/' + encodeURIComponent(decision.deviceId) + '/target-publish', 'POST', {work_id: getContext().work.id, rev: data.rev, target, transport: 'wifi', action: decision.publishAction, publish_token: data.publish_token, request_id: decision.requestId}));
        if (!current(run) || modal !== decision) return;
        if (!matchingTargetRecord(response, getContext().work, target) || response.device_id !== decision.deviceId) throw Error('回执不匹配');
        modal = null; modalGeneration++; doc.getElementById('dialog')?.close();
        notify('发布已提交，尚无设备运行回执');
      }, '提交发布');
    }
  }
  doc.addEventListener('click', event => {
    const pick = event.target.closest?.('[data-target-pick]'), button = event.target.closest?.('[data-target-action]');
    if (pick) { event.preventDefault(); setSelection(pick.dataset.targetPick); }
    else if (button && !button.disabled) { event.preventDefault(); act(button.dataset.targetAction).catch(error => { reportError('界面操作', friendly(error)); paint(); }); }
  });
  doc.addEventListener('input', event => { if (['source', 'unifiedSource'].includes(event.target.id) && current()) paint(); });
  return {state, sync, paint, select: setSelection, act, get primary() { return primary(); },
    runPrimary: () => act(primary().name).catch(error => { reportError('打开验证记录', friendly(error)); paint(); }),
    get selected() { return state.selected; },
    get proofLabel() { const proof = targetEvidenceModel(state.records[state.selected], getContext().work, state.selected); return proof?.passed ? ({static: '静态检查通过', simulated: '模拟通过', browser_wasm: '浏览器通过', native_device: '真机通过'})[proof.level] : '目标待验证'; },
    get usesTargetPublish() { return !!getContext().work?.spec?.unified_project || state.selected === 'next-zxa'; },
    openPublish: () => act('evidence'), agentHtml: () => targetAgentHtml(getContext(), state.selected)};
}
