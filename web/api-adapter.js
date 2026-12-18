const RETRYABLE = new Set([502, 503, 504]);
const MAX_BYTES = 131072;

async function readText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, {stream: true});
    }
  } finally { reader.releaseLock(); }
}

export function createApiAdapter({fetcher = fetch, timeoutMs = 15000, maxBytes = MAX_BYTES} = {}) {
  return async ({url, method, headers, body}) => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const parsed = new URL(url);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        return {status: 0, body: '', error: 'invalid-url'};
      }
      const anonymous = Object.keys(headers).every(name => /^(accept|content-type)$/i.test(name));
      const init = {method, headers, body: body || undefined, signal, credentials: 'same-origin',
        redirect: anonymous ? 'follow' : 'error', referrerPolicy: 'no-referrer'};
      let response = await fetcher(parsed.href, init);
      if (method === 'GET' && anonymous && RETRYABLE.has(response.status) && !signal.aborted) {
        void response.body?.cancel().catch(() => {});
        response = await fetcher(parsed.href, init);
      }
      const text = await readText(response, maxBytes);
      if (text === null) return {status: -1, body: '', error: 'too-large'};
      return {status: response.status, body: text, error: response.ok ? null : 'http'};
    } catch {
      return {status: 0, body: '', error: signal.aborted ? 'timeout' : 'network'};
    }
  };
}
