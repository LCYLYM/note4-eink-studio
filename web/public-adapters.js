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
    return Object.hasOwn(value, key) && typeof field === type && field !== null && !Array.isArray(field);
  });
}
