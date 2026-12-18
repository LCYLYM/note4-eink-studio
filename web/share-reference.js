const LEGACY_LINK = '/api/note-next/shares/import#';
const STUDIO_LINKS = ['/wish.html#share=', '/wish#share=', '/wish.html#'];
export const CLIPBOARD_IMPORT = 'note4-confirmed-clipboard-import';

export function shareReference(value, origin) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 512) return null;
  if (/^N4(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/i.test(text)) return {code: text.toUpperCase()};
  for (const path of [...STUDIO_LINKS, LEGACY_LINK]) {
    const prefix = origin + path;
    if (text.startsWith(prefix) && /^[0-9a-f]{64}$/.test(text.slice(prefix.length))) return {link: text};
  }
  return null;
}

export function typedShareReference(value, origin) {
  const ref = shareReference(value, origin);
  if (ref) return {kind: 'declarative', ref};
  const text = typeof value === 'string' ? value.trim() : '';
  const prefix = origin + '/api/works/';
  if (!text.startsWith(prefix) || !/^w_[a-z0-9-]{1,80}\/project-bundle$/.test(text.slice(prefix.length))) return null;
  return {kind: 'project', ref: {link: text}};
}

export function watchShareClipboard(offer, browser = window) {
  let pending = false, last = null;
  async function inspect() {
    const {document, navigator, location} = browser;
    if (pending || document.hidden || !document.hasFocus()) return;
    pending = true;
    try {
      const permission = await navigator.permissions?.query({name: 'clipboard-read'});
      if (permission?.state !== 'granted' || !document.hasFocus()) return;
      const current = shareReference(await navigator.clipboard.readText(), location.origin);
      const value = current?.code ?? current?.link ?? null;
      if (document.hasFocus() && !document.hidden && last !== value) {
        last = value;
        offer(current);
      }
    } catch {
      // Unsupported or restricted clipboard access must not prompt on focus.
    } finally {
      pending = false;
    }
  }
  browser.addEventListener('focus', inspect);
  browser.document.addEventListener('visibilitychange', inspect);
  inspect();
}
