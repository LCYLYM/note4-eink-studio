export function lineageHtml({kind, digest, parentDigest, ancestors} = {}) {
  const hashes = [...new Set([...(Array.isArray(ancestors) ? ancestors.slice(-5) : []), parentDigest, digest]
    .filter(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))];
  if (!hashes.length) return '';
  const label = kind === 'source' ? '源码来源' : kind === 'nd4a' ? 'ND4A 来源' : '分享来源';
  return `<span class="origin-chain" aria-label="${label}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M6 4v16m0-6c7 0 12-3 12-10"/><circle cx="6" cy="4" r="2"/><circle cx="6" cy="20" r="2"/><circle cx="18" cy="4" r="2"/></svg>${hashes.map(hash => `<code title="${hash}">${hash.slice(0, 7)}</code>`).join('<span aria-hidden="true">›</span>')}</span>`;
}
