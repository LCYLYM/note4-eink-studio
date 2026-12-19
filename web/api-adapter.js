import {adapterResponseMatches, publicAdapter} from './public-adapters.js';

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

export function createApiAdapter({fetcher = fetch, timeoutMs = 15000, maxBytes = MAX_BYTES, now = Date.now} = {}) {
  const lastRequest = new Map();
  const cache = new Map();
  return async ({url, method, headers = {}, body, registered = false}) => {
    const signal = AbortSignal.timeout(timeoutMs);
    let adapter, cached, cacheKey;
    const result = (status, body, error, state, lastSuccess) => ({
      status, body, error,
      ...(registered ? {state, ...(adapter ? {adapter_id: adapter.id} : {}),
        ...(lastSuccess === undefined ? {} : {last_success_at: lastSuccess})} : {}),
    });
    const fail = (status, error) => {
      if (!cached) return result(status, '', error, 'unavailable');
      if (now() - cached.at >= adapter.maxAgeMs) {
        cache.get(adapter.id)?.delete(cacheKey);
        return result(status, '', error, 'expired', cached.at);
      }
      cached.error = error;
      return {...result(cached.status, cached.body, error, 'stale', cached.at), stale: true};
    };
    try {
      const parsed = new URL(url);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        return result(0, '', 'invalid-url', 'denied');
      }
      const anonymous = Object.keys(headers).every(name => /^(accept|content-type)$/i.test(name));
      adapter = registered ? publicAdapter({url, method, headers, body}) : undefined;
      if (registered && !adapter) return result(0, '', 'unregistered-api', 'denied');
      if (adapter) {
        const accept = Object.entries(headers).find(([name]) => name.toLowerCase() === 'accept')?.[1];
        cacheKey = JSON.stringify([parsed.href, accept]);
        cached = cache.get(adapter.id)?.get(cacheKey);
        const at = now();
        let window = lastRequest.get(adapter.id);
        if (!window || at - window.at >= adapter.minIntervalMs) {
          window = {at, urls: new Set()};
          lastRequest.set(adapter.id, window);
        }
        if (window.urls.size >= (adapter.burst ?? 1) || window.urls.has(parsed.href)) {
          if (cached?.error || cached && at - cached.at >= adapter.freshMs) return fail(0, cached.error ?? 'rate-limit');
          return cached ? result(cached.status, cached.body, null, 'fresh', cached.at) : fail(0, 'rate-limit');
        }
        window.urls.add(parsed.href);
      }
      const init = {method, headers, body: body || undefined, signal, credentials: adapter ? 'omit' : 'same-origin',
        redirect: anonymous && !adapter ? 'follow' : 'error', referrerPolicy: 'no-referrer'};
      let response = await fetcher(parsed.href, init);
      if (!adapter && method === 'GET' && anonymous && RETRYABLE.has(response.status) && !signal.aborted) {
        void response.body?.cancel().catch(() => {});
        response = await fetcher(parsed.href, init);
      }
      const temporaryRejection = response.status === 408 || response.status === 429;
      if (adapter && (temporaryRejection || response.status >= 500)) {
        void response.body?.cancel().catch(() => {});
        return fail(response.status, 'http');
      }
      if (adapter && !temporaryRejection && response.status >= 400 && response.status < 500) {
        cache.get(adapter.id)?.delete(cacheKey);
        void response.body?.cancel().catch(() => {});
        return result(response.status, '', 'http', 'denied');
      }
      const text = await readText(response, adapter ? Math.min(adapter.maxBytes, maxBytes) : maxBytes);
      if (text === null) return result(-1, '', 'too-large', 'unavailable');
      if (adapter && response.ok && !adapterResponseMatches(adapter, text)) return result(0, '', 'response-shape', 'unavailable');
      if (adapter && response.ok) {
        const entries = cache.get(adapter.id) ?? new Map();
        entries.delete(cacheKey);
        const at = now();
        entries.set(cacheKey, {status: response.status, body: text, at});
        if (entries.size > (adapter.burst ?? 1)) entries.delete(entries.keys().next().value);
        cache.set(adapter.id, entries);
        return result(response.status, text, null, 'fresh', at);
      }
      return result(response.status, adapter ? '' : text, response.ok ? null : 'http', 'unavailable');
    } catch {
      return fail(0, signal.aborted ? 'timeout' : 'network');
    }
  };
}
