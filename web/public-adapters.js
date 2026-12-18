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
    ['tencent_stock_kline', 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get', {data: 'object'}, 3],
    ['fx_rates', 'https://open.er-api.com/v6/latest/{base}', {rates: 'object'}, 1, '^/v6/latest/[A-Z]{3}$'],
    ['cn_hotboard', 'https://uapis.cn/api/v1/misc/hotboard', {list: 'array'}, 3],
    ['oil_price', 'https://v2.xxapi.cn/api/oilPrice', {data: 'array'}, 1],
    ['horoscope', 'https://v2.xxapi.cn/api/horoscope', {data: 'object'}, 1],
    ['history_today', 'https://v2.xxapi.cn/api/history', {data: 'array'}, 1],
  ].map(([id, endpoint, response, burst, path]) => ({
    id, endpoint, path: path ?? '^' + new URL(endpoint).pathname + '$', response, burst,
    method: 'GET', auth: {kind: 'none', scope: 'browser'}, minIntervalMs: 1000, maxBytes: 32768,
  })),
];

export function publicAdapter({url, method, headers, body}) {
  let parsed;
  try { parsed = new URL(url); } catch { return undefined; }
  if (parsed.username || parsed.password || parsed.hash || body ||
      headers && !(typeof headers === 'string' ? headers.trim().split(/\r?\n/).filter(Boolean).every(line => /^accept:/i.test(line)) :
        Object.keys(headers).every(name => /^accept$/i.test(name)))) return undefined;
  return PUBLIC_ADAPTERS.find(entry => method === entry.method &&
    parsed.origin === new URL(entry.endpoint).origin && new RegExp(entry.path).test(parsed.pathname));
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
