import {lineageHtml} from './lineage.js?v=2';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const clipped = value => esc(String(value ?? '').slice(0, 300));
const array = value => Array.isArray(value) ? value.slice(0, 64) : [];
const states = {fresh: '最新数据', stale: '上次数据', expired: '数据已过期', denied: '请求被拒绝', unavailable: '暂无数据'};
const evidence = {not_checked: '尚未验证', finish_gate_passed: '模拟门禁通过', finish_gate_failed: '模拟门禁未通过', verification_unavailable: '暂时无法验证'};
const button = (action, text, disabled = false, solid = false) => `<button type="button" class="btn ${solid ? 'solid' : 'sm soft'}" id="ecosystem-${action}" data-ecosystem-action="${action}"${disabled ? ' disabled' : ''}>${text}</button>`;
const feature = (cap, key) => cap?.v35?.version === 1 && cap.v35[key] === true;
const title = mode => ({sdk: 'SDK 兼容', adapters: '联网接口', project: '导入工程'})[mode];
const duration = ms => Number.isFinite(ms) && ms > 0 ? ms >= 60000 ? Math.round(ms / 60000) + ' 分钟' : Math.round(ms / 1000) + ' 秒' : '未声明';
const errorLabel = error => ({MIGRATION_STALE: '作品或 SDK 已变化，请重新预检', MIGRATION_EXPIRED: '迁移预检已过期，请重新预检',
  IMPORT_STALE: '导入预览已失效，请重新预览', IMPORT_EXPIRED: '导入预览已过期，请重新预览',
  SDK_UNSUPPORTED_ABI: '当前 SDK ABI 不支持此迁移，请查看兼容诊断', UNSUPPORTED: '当前服务不支持此操作',
  FORBIDDEN: '没有权限进行此操作', AUTH_REQUIRED: '请先登录创作台', NETWORK_ERROR: '连接中断，请核对结果后再操作',
  CLIENT_TIMEOUT: '请求超时，结果尚未确认，请核对作品后再操作'})[error?.code] || (error?.status === 409 ? '预览已失效，请重新预览' : '未能完成，请稍后重试');

export function matchingMigration(proposal, target, cap) {
  return proposal?.requires_approval === true && proposal.source_rev === target.rev &&
    proposal.to_abi === cap?.sdk?.abi && Number.isSafeInteger(proposal.from_abi) && proposal.from_abi === (target.sdk_abi ?? cap?.sdk?.legacyAbi) &&
    Array.isArray(cap?.sdk?.compatibleAbis) && cap.sdk.compatibleAbis.includes(proposal.from_abi) &&
    ['guidance', 'verified', 'blocked'].includes(proposal.status);
}

export function migrationCanApply(proposal, target, cap, now = Date.now()) {
  return feature(cap, 'sdk_migration') && matchingMigration(proposal, target, cap) && proposal.status === 'verified' &&
    proposal.evidence === 'finish_gate_passed' && typeof proposal.migration_token === 'string' && proposal.migration_token.length > 0 &&
    Number.isFinite(proposal.expires_at) && proposal.expires_at > now;
}

function sdkFindings({files, compatibility, fix_hints} = {}) {
  const rows = [];
  const add = item => {
    if (!item || typeof item !== 'object') return;
    const api = typeof (item.api || item.subject) === 'string' ? item.api || item.subject : '';
    const path = typeof item.path === 'string' ? item.path : '';
    const line = Number.isSafeInteger(item.line) && item.line > 0 ? item.line : null;
    const same = rows.find(row => row.path === path && row.line === line && row.api === api);
    if (same) {
      if (typeof item.code === 'string') same.code = item.code;
      if (!same.replacement && typeof item.replacement === 'string') same.replacement = item.replacement;
    } else rows.push({path, line, api, code: item.code, replacement: typeof item.replacement === 'string' ? item.replacement : ''});
  };
  for (const item of array(compatibility)) add(item);
  for (const item of array(fix_hints)) add(item);
  for (const file of array(files)) {
    if (!file?.path || rows.some(row => row.path === file.path && (!file.line || row.line === file.line))) continue;
    add(file);
  }
  return rows;
}

function sdkFindingsHtml(proposal) {
  const rows = sdkFindings(proposal);
  if (!rows.length) return proposal.status === 'verified' ? '<p class="small">只更新 SDK 版本，源码不变。</p>' : '';
  const labels = {SDK_DEPRECATED_API: '弃用接口', SDK_REMOVED_API: '已移除接口', SDK_UNKNOWN_API: '未知接口', SDK_UNSUPPORTED_ABI: '不支持的版本'};
  const instructions = {SDK_DEPRECATED_API: '改用当前 SDK 中的接口。', SDK_REMOVED_API: '先替换已移除的接口。',
    SDK_UNKNOWN_API: '检查名称，使用已声明的 SDK 接口。', SDK_UNSUPPORTED_ABI: '请使用兼容范围内的 ABI；不会自动换版。'};
  return `<ul class="ecosystem-diagnostics sdk-findings" aria-label="SDK 改动与诊断">${rows.map(row => {
    const label = Object.hasOwn(labels, row.code) ? labels[row.code] : row.api ? '接口替换' : '涉及文件';
    const path = row.path === 'source' ? '源码' : row.path || '当前工程';
    const where = clipped(path) + (row.line ? ' · 第 ' + row.line + ' 行' : '');
    const instruction = Object.hasOwn(instructions, row.code) ? instructions[row.code] : row.api ? '请检查 SDK 兼容说明。' : '请核对该文件。';
    return `<li data-sdk-finding><div class="sdk-finding-location"><span>位置 · ${where}</span><small>${label}</small></div>
      ${row.api ? `<div class="sdk-finding-change"><code>${clipped(row.api)}</code>${row.replacement ? `<span>改为</span><code>${clipped(row.replacement)}</code>` : ''}</div>` : ''}
      ${row.replacement ? '' : `<span class="small">${instruction}</span>`}</li>`;
  }).join('')}</ul>`;
}

export function ecosystemHtml(state, context, now = Date.now()) {
  const same = sameContext(state.target, context);
  const blocked = state.loading || state.busy || !same || context.dirty || context.busy;
  const guard = !same ? '作品已切换或换版，请重新打开' : context.dirty ? '源码有未保存的修改，草稿不会被替换' : context.busy ? '制作完成后再操作' : '';
  const notice = `${guard ? `<p class="ecosystem-warning" role="status">${guard}</p>` : ''}${state.error ? `<p class="ecosystem-warning" role="alert">${esc(state.error)}</p>` : ''}${state.success ? `<p role="status">${esc(state.success)}</p>` : ''}`;
  if (state.loading && !state.cap) return `${notice}<p role="status">正在读取…</p>`;
  if (state.mode === 'project') {
    const p = state.project;
    const supported = state.cap?.v35?.version === 1 && state.cap.v35.imports?.project_preview === true;
    return `${notice}${!supported ? '<p>当前服务未支持工程导入预览，未创建作品。</p>' : p ? `
      <div class="ecosystem-heading"><b>${clipped(p.title)}</b><code>${p.digest.slice(0, 7)}</code></div>
      ${lineageHtml(p.lineage)}<p class="small">确认后建立独立作品，不替换当前作品或私有存档。</p>
      ${button('import', '导入独立作品', blocked || state.consumed || p.expires_at <= now, true)}
      ${p.expires_at <= now && !state.consumed ? '<p class="small">预览已过期，请重新预览。</p>' : ''}` : '<p class="small">尚无有效的工程预览。</p>'}
      ${supported && !state.consumed ? button('previewProject', '重新预览', blocked) : ''}`;
  }
  if (state.mode === 'adapters') {
    if (!feature(state.cap, 'adapter_governance')) return notice + '<p>当前服务未提供接口治理信息。</p>';
    return `${notice}<p class="small">浏览器预览的接口状态，不代表设备联网。只展示已审核的只读接口。</p>
      <div class="ecosystem-adapters">${array(state.cap.public_adapters).map((adapter, index) => {
        const result = context.adapterResults?.[adapter.id];
        const allowed = adapter.permission === 'browser-anonymous-read' && ['public', 'custom'].includes(adapter.kind);
        const status = !allowed ? 'denied' : Object.hasOwn(states, result?.state) ? result.state : null;
        return `<details id="adapterRecipe-${index}"><summary id="adapterRecipeToggle-${index}"><b>${clipped(adapter.id)}</b><span>${adapter.kind === 'custom' ? '自定义配方' : '公共'} · ${states[status] || '尚未请求'}</span></summary>
          <dl><dt>端点</dt><dd><code>${clipped(adapter.method)} ${clipped(adapter.endpoint)}</code></dd>
          <dt>路径规则</dt><dd><code>${clipped(adapter.path)}</code></dd>
          <dt>权限</dt><dd>${allowed ? '匿名只读 · 不带凭据 · 不跟随跳转' : '未知权限，禁止请求'}</dd>
          <dt>限额</dt><dd>${duration(adapter.minIntervalMs)} / ${Number.isSafeInteger(adapter.burst) ? adapter.burst : 1} 次 · ${Number.isFinite(adapter.maxBytes) ? adapter.maxBytes : '—'} B</dd>
          <dt>缓存</dt><dd>保鲜 ${duration(adapter.freshMs)} · 最长 ${duration(adapter.maxAgeMs)}</dd>
          ${Number.isFinite(result?.last_success_at) ? `<dt>最后成功</dt><dd><time>${esc(new Date(result.last_success_at).toLocaleString())}</time></dd>` : ''}
          <dt>参数规则</dt><dd>${Object.entries(adapter.query || {}).slice(0, 20).map(([key, rule]) => `<code>${clipped(key)}: ${clipped(rule)}</code>`).join(' ') || '无额外参数'}</dd>
          <dt>响应校验</dt><dd>${Object.entries(adapter.response || {}).slice(0, 20).map(([key, type]) => `<code>${clipped(key)}: ${clipped(type)}</code>`).join(' ') || '未声明'}</dd></dl>
          ${status && status !== 'fresh' ? `<p class="small">${status === 'stale' ? '正在使用上次成功的数据；时间未更新。' : status === 'expired' ? '旧数据超过使用期限，本次不提供缓存。' : status === 'denied' ? '请修正请求或权限，不自动重试或回退旧数据。' : '暂无可用数据，应用应保留离线主要操作。'}</p>` : ''}</details>`;
      }).join('') || '<p class="small">没有已声明的接口。</p>'}</div>${button('refresh', '↻ 刷新状态', state.busy)}`;
  }
  const sdk = state.cap?.sdk, from = context.work?.spec?.js?.sdk_abi ?? sdk?.legacyAbi;
  const compatible = Array.isArray(sdk?.compatibleAbis) && sdk.compatibleAbis.includes(from);
  const p = state.proposal;
  return `${notice}<div class="ecosystem-heading"><b>ABI ${Number.isSafeInteger(from) ? from : '未知'}</b><span>${compatible ? from === sdk.abi ? '当前版本' : '兼容版本' : '不支持'}</span><small>SDK ${clipped(sdk?.version || '未知')}</small></div>
    <details id="sdkMatrix"><summary id="sdkMatrixToggle">兼容范围</summary><ul class="ecosystem-diagnostics">${array(sdk?.abiMatrix).map(item => `<li>ABI ${Number.isSafeInteger(item.abi) ? item.abi : '—'} · ${item.status === 'current' ? '当前' : item.status === 'compatible' ? '兼容' : '未知'} <small>${clipped(item.since)}</small></li>`).join('') || '<li>当前服务未提供兼容矩阵。</li>'}</ul></details>
    ${!feature(state.cap, 'sdk_migration') ? '<p>当前服务未支持迁移预检；不会自动修改 ABI。</p>' : `${button('previewMigration', p ? '重新预检' : '预检迁移至 ABI ' + sdk?.abi, blocked || state.consumed || from === sdk?.abi || !Number.isSafeInteger(sdk?.abi))}
    ${p ? `<section aria-label="迁移预案"><div class="ecosystem-heading"><b>ABI ${p.from_abi} → ${p.to_abi}</b><span>${evidence[p.evidence] || '尚未验证'}</span></div>
      <p class="small">${p.status === 'verified' ? '只在确认后保存为新修订；不发布到设备。' : '只提供诊断，不会应用未验证的修改。'}</p>
      ${sdkFindingsHtml(p)}
      ${p.status === 'verified' ? button('applyMigration', '确认迁移并保存新修订', blocked || state.consumed || !migrationCanApply(p, state.target, state.cap, now), true) : ''}
      ${p.expires_at <= now && !state.consumed ? '<p class="small">预案已过期，请重新预检。</p>' : ''}</section>` : ''}`}
    ${state.hints?.length ? sdkFindingsHtml({fix_hints: state.hints}) : ''}`;
}

function targetOf(context) { return {view: context.view, userId: context.userId, work_id: context.work?.id, rev: context.work?.rev, sdk_abi: context.work?.spec?.js?.sdk_abi}; }
function sameContext(target, context) {
  return target.view === context.view && target.userId === context.userId && target.work_id === context.work?.id && target.rev === context.work?.rev;
}

export function createStudioEcosystem({api, getContext, openModal, changed, document: doc = globalThis.document,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout}) {
  let state, root, generation = 0, deadline, lastFocus;
  const current = (run = generation) => run === generation && root?.isConnected && doc.getElementById('dialog')?.open && sameContext(state.target, getContext());
  const canDecide = () => current() && !state.busy && !state.loading && !state.consumed && !getContext().dirty && !getContext().busy;
  function paint() {
    if (!root?.isConnected || !doc.getElementById('dialog')?.open) return;
    const modal = doc.getElementById('dialog'), top = modal.scrollTop;
    if (root.contains(doc.activeElement)) lastFocus = doc.activeElement.id;
    const focus = root.contains(doc.activeElement) || ['BODY', 'HTML'].includes(doc.activeElement?.tagName) ? lastFocus : null;
    const open = [...root.querySelectorAll('details[open]')].map(node => node.id);
    root.innerHTML = ecosystemHtml(state, getContext(), now());
    for (const id of open) { const node = doc.getElementById(id); if (root.contains(node)) node.open = true; }
    const replacement = focus && doc.getElementById(focus);
    if (replacement && root.contains(replacement)) replacement.focus({preventScroll: true});
    modal.scrollTop = top;
  }
  function armDeadline() {
    clearTimer(deadline);
    const expires = (state.proposal || state.project)?.expires_at;
    if (!Number.isFinite(expires) || expires <= now()) return;
    const run = generation;
    deadline = setTimer(() => { if (current(run)) paint(); }, Math.min(expires - now(), 2147483647));
  }
  async function previewProject(run) {
    const p = await api('/project-bundles/preview', 'POST', state.payload);
    if (!current(run)) return;
    if (typeof p?.preview_token !== 'string' || !p.preview_token || !/^[a-f0-9]{64}$/.test(p.digest) || !Number.isFinite(p.expires_at) || p.expires_at <= now()) throw Error('INVALID_PREVIEW');
    state.project = p;
    armDeadline();
  }
  async function refresh() {
    if (!current() || state.busy) return;
    const run = ++generation;
    state.loading = true; state.error = ''; paint();
    try {
      const cap = await api('/capabilities');
      if (!current(run)) return;
      state.cap = cap;
      if (state.mode === 'project' && cap?.v35?.version === 1 && cap.v35.imports?.project_preview === true) await previewProject(run);
    } catch (error) { if (current(run)) state.error = errorLabel(error); }
    finally { if (current(run)) { state.loading = false; paint(); } }
  }
  async function open(mode, payload) {
    if (!['sdk', 'adapters', 'project'].includes(mode)) return;
    clearTimer(deadline); generation++; lastFocus = null;
    state = {mode, payload, target: targetOf(getContext()), loading: true, busy: false};
    openModal(title(mode), '<div id="ecosystemMount"></div>');
    root = doc.getElementById('ecosystemMount');
    root.addEventListener('click', event => {
      const action = event.target.closest('[data-ecosystem-action]');
      if (!action || action.disabled || !root.contains(action)) return;
      event.preventDefault(); void act(action.dataset.ecosystemAction);
    });
    doc.getElementById('dialog').addEventListener('close', () => { generation++; clearTimer(deadline); }, {once: true});
    await refresh();
  }
  async function act(action) {
    if (action === 'refresh') return refresh();
    if (!canDecide()) { paint(); return; }
    const target = state.target, run = generation;
    if (action === 'previewMigration' && (state.mode !== 'sdk' || !feature(state.cap, 'sdk_migration') || !Number.isSafeInteger(state.cap.sdk?.abi))) return;
    if (action === 'applyMigration' && (state.mode !== 'sdk' || !migrationCanApply(state.proposal, target, state.cap, now()))) return;
    if (action === 'import' && (state.mode !== 'project' || state.cap?.v35?.version !== 1 || state.cap.v35.imports?.project_preview !== true || !state.project || state.project.expires_at <= now())) return;
    if (!['previewMigration', 'applyMigration', 'previewProject', 'import'].includes(action)) return;
    if (action === 'previewProject' && (state.mode !== 'project' || state.cap?.v35?.version !== 1 || state.cap.v35.imports?.project_preview !== true)) return;
    state.busy = true; state.error = ''; state.hints = null; paint();
    try {
      if (action === 'previewMigration') {
        state.proposal = null;
        const proposal = await api('/works/' + encodeURIComponent(target.work_id) + '/sdk-migration/preview', 'POST', {base_rev: target.rev, to_abi: state.cap.sdk.abi});
        if (!current(run)) return;
        if (!matchingMigration(proposal, target, state.cap)) throw Error('INVALID_PROPOSAL');
        state.proposal = proposal; armDeadline();
      } else if (action === 'previewProject') {
        state.project = null; await previewProject(run);
      } else {
        const migrated = action === 'applyMigration';
        const work = await api(migrated ? '/works/' + encodeURIComponent(target.work_id) + '/sdk-migration/apply' : '/project-bundles', 'POST',
          migrated ? {migration_token: state.proposal.migration_token} : {preview_token: state.project.preview_token});
        if (!current(run)) return;
        if (!work?.id || !Number.isSafeInteger(work.rev) || work.spec?.kind !== 'js' || (migrated ? work.id !== target.work_id || work.rev !== target.rev + 1 || work.spec.js?.sdk_abi !== state.proposal.to_abi : work.id === target.work_id)) throw Error('INVALID_RESULT');
        state.consumed = true;
        clearTimer(deadline);
        state.success = migrated ? '迁移已保存为 v' + work.rev + '，未发布到设备。' : '已创建独立作品。';
        if (!getContext().dirty && !getContext().busy) {
          doc.getElementById('dialog').close();
          await changed(work, migrated ? 'migration' : 'import');
        } else state.success += ' 当前草稿保留，请稍后重新打开作品查看。';
      }
    } catch (error) {
      if (!current(run)) return;
      state.error = errorLabel(error);
      state.hints = array(error.fix_hints);
      if (error.status === 409) { state.proposal = null; state.project = null; clearTimer(deadline); }
    } finally { if (current(run)) { state.busy = false; paint(); } }
  }
  return {open, act, refresh, paint, getState: () => state};
}
