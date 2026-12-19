const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Node identities are not content digests and never become share links.
export function lineageModel(value = {}) {
  const {lineageId, rootId, parentId, generation, ancestorIds} = value;
  if (hash(lineageId) && hash(rootId) && Number.isSafeInteger(generation) && generation >= 0 &&
      (generation === 0 ? lineageId === rootId && !parentId : hash(parentId) && parentId !== lineageId && rootId !== lineageId) &&
      (ancestorIds === undefined || Array.isArray(ancestorIds) && ancestorIds.length <= 5 && ancestorIds.every(hash))) {
    const ids = [...new Set([rootId, ...(ancestorIds ?? []), parentId, lineageId].filter(hash))];
    return {identity: true, ids, generation, truncated: generation + 1 > ids.length};
  }
  return {identity: false, ids: [...new Set([...(Array.isArray(value.ancestors) ? value.ancestors.slice(-5) : []),
    value.parentDigest, value.digest].filter(hash))]};
}

export function lineageHtml(value = {}) {
  const {identity, ids, generation, truncated} = lineageModel(value);
  if (!ids.length) return '';
  const label = value.kind === 'source' ? '源码来源' : value.kind === 'nd4a' ? 'ND4A 来源' : value.kind === 'project' ? '工程来源' : '分享来源';
  const nodes = ids.map((id, index) => `<li><span>${identity ? index === ids.length - 1 ? generation === 0 ? '根作品' : '第 ' + generation + ' 代' : index === 0 ? '根作品' : '上游二创' : index === ids.length - 1 ? '导入源摘要' : '上游摘要'}</span><code title="${id}">${id.slice(0, 7)}</code></li>`).join('');
  return `<details class="origin-chain origin-tree" aria-label="${label}"><summary><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M6 4v16m0-6c7 0 12-3 12-10"/><circle cx="6" cy="4" r="2"/><circle cx="6" cy="20" r="2"/><circle cx="18" cy="4" r="2"/></svg>来源 <span>${identity ? '第 ' + generation + ' 代' : '旧记录'}</span></summary><ol aria-label="${identity ? '二创来源链' : '内容摘要链'}">${nodes}</ol>${truncated ? '<small>中间来源已折叠；保留根节点与最近来源。</small>' : ''}<small>${identity ? '节点不含私有存档或设备绑定。' : '内容摘要不是二创身份，旧记录不证明来源关系。'}</small></details>`;
}
