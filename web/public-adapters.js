const coordinate = '^-?[0-9]{1,3}(?:\\.[0-9]{1,8})?$';
const fields = '^[a-z0-9_]+(?:,[a-z0-9_]+){0,15}$';
export const PUBLIC_ADAPTERS = [
  {
    id: 'open_meteo_weather',
    endpoint: 'https://api.open-meteo.com/v1/forecast',
    path: '^/v1/forecast$',
    method: 'GET',
    auth: {kind: 'none', scope: 'browser'},
    minIntervalMs: 1000,
    maxBytes: 32768,
    response: {current: 'object'},
    query: {latitude: coordinate, longitude: coordinate, current: fields, daily: fields,
      timezone: '^[A-Za-z_+-]+(?:/[A-Za-z_+-]+){0,2}$', forecast_days: '^(?:[1-9]|1[0-6])$'},
  },
  {
    id: 'github_repo',
    endpoint: 'https://api.github.com/repos/{owner}/{repo}',
    path: '^/repos/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$',
    method: 'GET',
    auth: {kind: 'none', scope: 'browser'},
    minIntervalMs: 1000,
    maxBytes: 32768,
    response: {full_name: 'string', stargazers_count: 'number'},
  },
  ...[
    ['tencent_stock_kline', 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get', {data: 'object'}, 3, null,
      {param: '^(?:sh|sz|hk|us)[a-zA-Z0-9.]{1,12},day,,,[1-9][0-9]?,qfq$'}],
    ['fx_rates', 'https://open.er-api.com/v6/latest/{base}', {rates: 'object'}, 1, '^/v6/latest/[A-Z]{3}$'],
    ['cn_hotboard', 'https://uapis.cn/api/v1/misc/hotboard', {list: 'array'}, 3, null, {type: '^[a-z0-9_-]{1,24}$'}],
    ['oil_price', 'https://v2.xxapi.cn/api/oilPrice', {data: 'array'}, 1],
    ['horoscope', 'https://v2.xxapi.cn/api/horoscope', {data: 'object'}, 1, null,
      {type: '^[a-z]{1,16}$', time: '^today$'}],
    ['history_today', 'https://v2.xxapi.cn/api/history', {data: 'array'}, 1],
    ['sunrise_sunset', 'https://api.sunrise-sunset.org/json', {results: 'object'}, 1, null,
      {lat: coordinate, lng: coordinate, formatted: '^[01]$'}, 'custom'],
  ].map(([id, endpoint, response, burst, path, query, kind]) => ({
    id, endpoint, path: path ?? '^' + new URL(endpoint).pathname + '$', response, burst,
    method: 'GET', auth: {kind: 'none', scope: 'browser'}, minIntervalMs: 1000, maxBytes: 32768, query, kind,
  })),
].map(entry => Object.freeze({...entry, kind: entry.kind ?? 'public', permission: 'browser-anonymous-read',
  freshMs: 5 * 60 * 1000, maxAgeMs: 60 * 60 * 1000, auth: Object.freeze(entry.auth),
  response: Object.freeze(entry.response), query: Object.freeze(entry.query ?? {})}));
Object.freeze(PUBLIC_ADAPTERS);

export function publicAdapter({url, method, headers, body}) {
  let parsed;
  try { parsed = new URL(url); } catch { return undefined; }
  if (parsed.protocol !== 'https:' || parsed.href.length > 2048 || parsed.username || parsed.password || parsed.hash || body ||
      headers && !(typeof headers === 'string' ? headers.trim().split(/\r?\n/).filter(Boolean).every(line => /^accept:/i.test(line)) :
        [Object.prototype, null].includes(Object.getPrototypeOf(headers)) && !headers[Symbol.iterator] &&
        Object.keys(headers).every(name => /^accept$/i.test(name)))) return undefined;
  return PUBLIC_ADAPTERS.find(entry => {
    if (entry.permission !== 'browser-anonymous-read' || method !== entry.method ||
        parsed.origin !== new URL(entry.endpoint).origin || !new RegExp(entry.path).test(parsed.pathname)) return false;
    const seen = new Set();
    for (const [key, value] of parsed.searchParams) {
      if (seen.has(key) || !Object.hasOwn(entry.query, key) || value.length > 256 ||
          !new RegExp(entry.query[key]).test(value)) return false;
      seen.add(key);
    }
    return true;
  });
}

export function adapterResponseMatches(adapter, text) {
  let value;
  try { value = JSON.parse(text); } catch { return false; }
  return !!value && Object.entries(adapter.response).every(([key, type]) => {
    const field = value[key];
    return Object.hasOwn(value, key) && (type === 'array' ? Array.isArray(field) :
      typeof field === type && field !== null && !Array.isArray(field));
  });
}
