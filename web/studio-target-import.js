const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const key = context => JSON.stringify([context.userId, context.view, context.work?.id, context.work?.rev]);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function packageImportReady(preview, now = Date.now()) {
  return preview?.target === 'next-zxa' && preview.work_id === null && preview.rev === null && preview.evidence === null &&
    preview.package_abi === 'note-app-4' && digest(preview.digest) && typeof preview.preview_token === 'string' && preview.preview_token.length > 0 &&
    Number.isFinite(preview.expires_at) && preview.expires_at > now && Array.isArray(preview.checks) && preview.checks.length > 0 && preview.checks.every(c => c?.status === 'pass');
}
export function createTargetPackageImporter({api, getContext, openModal, download, document: doc = globalThis.document,
  fetcher = globalThis.fetch, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, origin = globalThis.location?.origin}) {
  let generation = 0, expiry, currentPreview, result, busy = false, error = '', contextKey;
  const current = run => run === generation && contextKey === key(getContext()) && doc.getElementById('dialog')?.open && !!doc.getElementById('targetImportMount');
  function paint() {
    const root = doc.getElementById('targetImportMount'); if (!root) return;
    const focused = root.contains(doc.activeElement) ? doc.activeElement?.id : null, top = doc.getElementById('dialog').scrollTop;
    root.innerHTML = `<p class="small">独立安装包，不含可编辑源码、设备绑定或真机验证。</p>
      ${busy ? '<p role="status">正在校验安装包…</p>' : ''}${error ? `<p role="alert">${esc(error)}</p>` : ''}
      ${currentPreview ? `<dl><dt>格式</dt><dd>NOTE Next · .zxa · note-app-4</dd><dt>安装包摘要</dt><dd><code>${currentPreview.digest}</code></dd></dl>
        <ul class="target-checks">${currentPreview.checks.map(c => `<li><span>安装包检查${c.code ? ' · ' + esc(c.code) : ''}</span><b>${c.status === 'pass' ? '通过' : '未通过'}</b></li>`).join('')}</ul>` : ''}
      ${result ? '<p role="status">已导入独立安装包，当前工程未改变。</p><button type="button" id="targetImportDownload" class="btn sm">下载安装包</button>' : currentPreview ? `<button type="button" id="targetImportConfirm" class="btn solid"${busy || getContext().dirty || getContext().busy || !packageImportReady(currentPreview, now()) ? ' disabled' : ''}>确认导入独立安装包</button>${currentPreview.expires_at <= now() ? '<p>预览已过期，请重新选择文件。</p>' : ''}` : ''}`;
    const confirm = doc.getElementById('targetImportConfirm'); if (confirm) confirm.onclick = confirmImport;
    const link = doc.getElementById('targetImportDownload'); if (link) link.onclick = () => { if (current(generation) && result) download(result.artifact_url, 'application.zxa'); };
    if (focused) doc.getElementById(focused)?.focus({preventScroll: true});
    doc.getElementById('dialog').scrollTop = top;
  }
  async function confirmImport() {
    const run = generation, preview = currentPreview;
    if (!current(run) || busy || doc.hidden || getContext().dirty || getContext().busy || !packageImportReady(preview, now())) return;
    busy = true; paint();
    try {
      const value = await api('/target-imports', 'POST', {target: 'next-zxa', preview_token: preview.preview_token});
      if (!current(run)) return;
      const expected = '/api/target-imports/' + encodeURIComponent(value.import_id) + '/artifact';
      const url = new URL(value.artifact_url, origin);
      if (value.target !== 'next-zxa' || value.work_id !== null || value.rev !== null || value.evidence !== null || value.digest !== preview.digest ||
          !value.import_id || url.origin !== origin || url.pathname !== expected || url.search || url.hash) throw Error();
      result = {...value, artifact_url: url.href}; clearTimer(expiry);
    } catch (e) { if (current(run)) { error = e?.code === 'IMPORT_EXPIRED' ? '导入预览已过期，请重新选择文件' : '导入未完成，请重新选择文件校验；不会自动重试'; currentPreview = null; } }
    finally { if (current(run)) { busy = false; paint(); } }
  }
  async function open(file) {
    if (getContext().dirty || getContext().busy) throw Error('请先保存草稿并等待当前制作结束，再导入安装包');
    if (!/\.zxa$/i.test(file.name) || file.size < 1 || file.size > 900000) throw Error('ZXA 安装包须不超过 900 KB');
    const run = ++generation; contextKey = key(getContext()); clearTimer(expiry);
    currentPreview = result = null; error = ''; busy = true;
    openModal('导入 NOTE Next 安装包', '<div id="targetImportMount"></div>'); paint();
    doc.getElementById('dialog').addEventListener('close', () => { if (run === generation) { generation++; currentPreview = result = null; clearTimer(expiry); } }, {once: true});
    try {
      const response = await fetcher('/api/target-imports/preview?target=next-zxa', {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: file, redirect: 'error', credentials: 'same-origin', signal: AbortSignal.timeout(90000)});
      const value = await response.json();
      if (!current(run)) return;
      if (!response.ok) throw Object.assign(Error(), {code: value.code});
      if (!packageImportReady(value, now())) throw Error();
      currentPreview = value;
      expiry = setTimer(() => { if (current(run)) paint(); }, Math.max(0, value.expires_at - now()));
    } catch (e) { if (current(run)) error = e?.code === 'UNSUPPORTED' ? '当前服务未配置 NOTE Next 安装包校验器，未导入文件' : '安装包未通过校验，未导入文件'; }
    finally { if (current(run)) { busy = false; paint(); } }
  }
  doc.addEventListener('input', e => { if (['source', 'unifiedSource'].includes(e.target.id) && current(generation)) paint(); });
  return {open, sync: () => { if (contextKey && contextKey !== key(getContext()) && doc.getElementById('targetImportMount') && doc.getElementById('dialog')?.open) doc.getElementById('dialog').close(); }};
}
