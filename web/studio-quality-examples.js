const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const ids = ['water', 'game', 'cockpit'];
const symbols = {
  preview: '<rect x="3" y="4" width="18" height="13" rx="1"/><path d="M8 21h8m-4-4v4"/>',
  replay: '<path d="m9 5 11 7-11 7z"/><path d="M4 5v14"/>',
  package: '<path d="m3 6 9-4 9 4v12l-9 4-9-4zM3 6l9 5 9-5M12 11v11"/>',
};
export const exampleIcon = name => `<svg class="studio-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${symbols[name] || ''}</svg>`;
export function stateExampleHtml(catalog, selected = 'water') {
  if (catalog?.version !== 1 || catalog.scope !== 'local-state-table' || catalog.source_commit !== 'a138508') return '<p role="status">示例证据暂不可用</p>';
  const examples = catalog.examples?.filter(item => ids.includes(item?.id)) || [], item = examples.find(item => item.id === selected) || examples[0];
  if (!item) return '<p role="status">暂无双屏示例</p>';
  const replayed = item.replay?.passed === true && Number.isSafeInteger(item.replay.actionsPerTarget) && item.replay.actionsPerTarget > 0;
  return `<div class="quality-example-head"><div class="seg" role="tablist" aria-label="状态表示例">${examples.map(row => `<button type="button" id="quality-${row.id}" role="tab" data-quality-example="${row.id}" aria-selected="${row.id === item.id}" aria-controls="qualityExampleFrames" tabindex="${row.id === item.id ? 0 : -1}">${esc(row.title)}</button>`).join('')}</div><small>状态表 · 本地回放</small></div>
    <div id="qualityExampleFrames" class="quality-example-frames" role="tabpanel" aria-labelledby="quality-${item.id}">${[['note4', 'NOTE4', 400, 300], ['note-next', 'NOTE Next', 480, 800]].map(([target, name, width, height]) =>
      `<section><div class="target-caption"><b>${name}</b><span>${width} × ${height}</span></div>
        <div class="quality-example-image"><img src="assets/v40-state-examples/${item.id}-${target}-a138508.png" alt="${esc(item.title)} ${name} 状态表首帧快照" width="${width}" height="${height}" style="--frame-width:${width}px;aspect-ratio:${width}/${height}"></div>
        <div class="quality-example-evidence" aria-label="${name} 示例证据"><span title="预览：首帧 PNG 快照" aria-label="预览：首帧 PNG 快照">${exampleIcon('preview')}<small>PNG</small></span>
          <span title="本地状态表回放；不是当前工程的验证" aria-label="本地回放${replayed ? item.replay.actionsPerTarget + ' 步通过' : '未验证'}">${exampleIcon('replay')}<small>${replayed ? item.replay.actionsPerTarget + ' 步' : '—'}</small></span>
          <span title="${target === 'note4' && item.packages?.[target] === 'nd4a' ? '已生成 NOTE4 示例包' : '未生成并验证 NOTE Next ZXA 包'}" aria-label="${target === 'note4' && item.packages?.[target] === 'nd4a' ? '有 NOTE4 示例包' : '无 NOTE Next 安装包'}">${exampleIcon('package')}<small>${target === 'note4' && item.packages?.[target] === 'nd4a' ? 'ND4A' : '—'}</small></span></div>
      </section>`).join('')}</div>`;
}

export function createQualityExamples({api, openModal, getContext, document: doc = globalThis.document, fetcher = globalThis.fetch}) {
  let generation = 0, catalog, selected = 'water', root;
  const contextKey = () => JSON.stringify([getContext().userId, getContext().view, getContext().work?.id, getContext().work?.rev]);
  function render() {
    if (!root?.isConnected) return;
    const focused = root.contains(doc.activeElement), top = doc.getElementById('dialog')?.scrollTop || 0;
    root.innerHTML = stateExampleHtml(catalog, selected);
    if (focused) doc.getElementById('quality-' + selected)?.focus({preventScroll: true});
    if (doc.getElementById('dialog')) doc.getElementById('dialog').scrollTop = top;
  }
  async function open() {
    const run = ++generation, bound = contextKey();
    openModal('示例', '<div id="qualityExamplesMount"><p role="status">正在读取示例…</p></div><details class="quality-legacy-examples"><summary>可改装 NOTE4 工程</summary><div id="qualityLegacyMount"></div></details>');
    root = doc.getElementById('qualityExamplesMount');
    const current = () => run === generation && bound === contextKey() && root?.isConnected && doc.getElementById('dialog')?.open;
    doc.getElementById('dialog').addEventListener('close', () => { if (run === generation) generation++; }, {once: true});
    try {
      const [response, {benchmarks = []}] = await Promise.all([fetcher('assets/v40-state-examples/catalog.json', {credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(15000)}), api('/benchmarks')]);
      if (!response.ok) throw Error();
      const value = await response.json(); if (!current()) return;
      catalog = value; render();
      doc.getElementById('qualityLegacyMount').innerHTML = benchmarks.map(item => `<button type="button" class="btn sm" data-act="loadBenchmark" data-id="${esc(item.id)}">${esc(item.title)}</button>`).join('');
    } catch { if (current()) root.innerHTML = '<p role="status">示例暂不可用</p>'; }
    root?.addEventListener('click', event => {
      const button = event.target.closest('[data-quality-example]');
      if (current() && button && ids.includes(button.dataset.qualityExample)) { selected = button.dataset.qualityExample; render(); }
    });
    root?.addEventListener('keydown', event => {
      const index = ids.indexOf(event.target.dataset.qualityExample);
      if (!current() || index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); selected = ids[event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + ids.length) % ids.length]; render();
    });
  }
  return {open};
}
