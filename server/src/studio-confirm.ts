const TTL = 10 * 60 * 1000;
type Sql = {exec: (query: string, ...args: any[]) => {toArray(): any[]}};

export function studioError(status: number, code: string, message: string, details?: Record<string, unknown>): never {
  throw Object.assign(Error(message), {status, code, ...details});
}

export class StudioConfirm {
  constructor(private sql: Sql) {
    sql.exec('CREATE TABLE IF NOT EXISTS studio_confirm (token TEXT PRIMARY KEY, owner TEXT NOT NULL, purpose TEXT NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL)');
  }

  issue(owner: string, purpose: string, payload: unknown) {
    const token = crypto.randomUUID(), now = Date.now(), expires_at = now + TTL;
    this.sql.exec('DELETE FROM studio_confirm WHERE expires<=?', now - TTL);
    if (this.sql.exec('SELECT token FROM studio_confirm LIMIT 256').toArray().length >= 256 ||
        this.sql.exec('SELECT token FROM studio_confirm WHERE owner=? LIMIT 8', owner).toArray().length >= 8) {
      studioError(429, 'PREVIEW_LIMIT', 'Too many pending previews');
    }
    this.sql.exec('INSERT INTO studio_confirm VALUES (?,?,?,?,?)', token, owner, purpose, expires_at, JSON.stringify(payload));
    return {token, expires_at};
  }

  take<T>(owner: string, purpose: string, token: string, prefix: 'IMPORT' | 'MIGRATION' | 'BUILD' | 'PUBLISH', consume = true): T {
    const row = this.sql.exec('SELECT expires,payload FROM studio_confirm WHERE token=? AND owner=? AND purpose=?', token, owner, purpose).toArray()[0];
    if (!row) studioError(409, prefix + '_STALE', 'Preview is stale; generate a new one');
    if (row.expires <= Date.now()) studioError(409, prefix + '_EXPIRED', 'Preview expired; generate a new one');
    if (consume) this.sql.exec('DELETE FROM studio_confirm WHERE token=?', token);
    return JSON.parse(row.payload);
  }
}

export function confirmToken(input: unknown, key: 'migration_token' | 'preview_token') {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, key)) studioError(400, 'INVALID_REQUEST', 'A preview token is required');
  const token = (input as Record<string, unknown>)[key];
  if (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token)) studioError(400, 'INVALID_REQUEST', 'Invalid preview token');
  return token;
}
