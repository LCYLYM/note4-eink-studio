import {validateApp} from '../../shared/unified-app/validate.mjs';
import {boundedBody, nextResponse} from './note-next-voice';
import {shareSnapshot} from './vm-check';

const enc = new TextEncoder();
const decode = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false});
const MAX_DEFINITION = 16_384;
const MAX_TTL = 7 * 24 * 60 * 60;
const PREFIX = '/api/note-next/shares';
const COMPONENTS = new Set(['header', 'text', 'metric', 'progress', 'actionList']);
const CAPABILITIES = new Set(['display', 'buttons', 'touch', 'storage', 'clock']);

function hex(bytes: Uint8Array) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha(text: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
}

function declaration(text: string): unknown {
  if (enc.encode(text).length > MAX_DEFINITION) throw new Error('Oversized declaration');
  const input: unknown = JSON.parse(text);
  const app = validateApp(input);
  if (app.components.some(c => !COMPONENTS.has(c.type)) || app.capabilities.some(c => !CAPABILITIES.has(c))) {
    throw new Error('Disallowed declaration');
  }
  return input;
}

function tokenFromLink(link: unknown, origin: string) {
  if (typeof link !== 'string' || link.length > 512) return null;
  const prefix = [PREFIX + '/import#', '/wish.html#share=', '/wish#share=', '/wish.html#'].map(path => origin + path)
    .find(value => link.startsWith(value));
  if (!prefix) return null;
  const token = link.slice(prefix.length);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function shortCode() {
  const chars = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => CODE_ALPHABET[byte & 31]).join('');
  return 'N4-' + chars.match(/.{4}/g)!.join('-');
}

type Share = {owner: string; source: string; definition: string; digest: string; expires: number; revoked: number; parent_digest: string | null; ancestors: string | null};
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export class PrivateShares {
  constructor(private storage: DurableObjectStorage, private now = Date.now) {
    const {sql} = storage;
    sql.exec('CREATE TABLE IF NOT EXISTS next_private_share (id TEXT PRIMARY KEY, owner TEXT NOT NULL, source TEXT NOT NULL, definition TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL, code_hash TEXT)');
    const columns = sql.exec<{name: string}>('PRAGMA table_info(next_private_share)').toArray().map(col => col.name);
    if (!columns.includes('code_hash')) {
      sql.exec('ALTER TABLE next_private_share ADD COLUMN code_hash TEXT');
    }
    if (!columns.includes('parent_digest')) sql.exec('ALTER TABLE next_private_share ADD COLUMN parent_digest TEXT');
    if (!columns.includes('ancestors')) sql.exec('ALTER TABLE next_private_share ADD COLUMN ancestors TEXT');
    sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS next_private_share_code ON next_private_share(code_hash)');
  }

  async handle(request: Request, origin: string, action: 'create' | 'import' | 'preview' | 'revoke', owner?: string) {
    if (request.method !== 'POST') return nextResponse({error: 'POST required'}, 405);
    if (new URL(request.url).search || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return nextResponse({error: 'JSON body required; URL queries are not accepted'}, 400);
    }
    if ((action === 'create' || action === 'revoke') && !owner) return nextResponse({error: 'Owner required'}, 403);
    const bytes = await boundedBody(request, action === 'create' ? MAX_DEFINITION + 512 : 1024);
    if (!bytes) return nextResponse({error: 'Share request too large or invalid length'}, 413);
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(decode.decode(bytes));
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    } catch {
      return nextResponse({error: 'Malformed share request'}, 400);
    }
    const sql = this.storage.sql;
    if (action === 'create') {
      const ttl = Object.hasOwn(input, 'ttlSeconds') ? input.ttlSeconds : 3600;
      const parent = Object.hasOwn(input, 'parentDigest') ? input.parentDigest : null;
      const ancestors = input.ancestors ?? [];
      if (input.kind !== 'declarative' || !Object.hasOwn(input, 'definition') ||
          Object.keys(input).some(k => !['kind', 'definition', 'ttlSeconds', 'parentDigest', 'ancestors'].includes(k)) ||
          parent !== null && !isDigest(parent) ||
          !Array.isArray(ancestors) || ancestors.length > 5 || !ancestors.every(isDigest) || ancestors.length > 0 && !parent ||
          typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > MAX_TTL) {
        return nextResponse({error: 'Invalid share type or expiry'}, 400);
      }
      const definition = JSON.stringify(input.definition);
      if (enc.encode(definition).length > MAX_DEFINITION) return nextResponse({error: 'Declaration too large'}, 413);
      try {
        declaration(definition);
      } catch {
        return nextResponse({error: 'Declaration denied'}, 400);
      }
      const token = hex(crypto.getRandomValues(new Uint8Array(32)));
      const code = shortCode();
      const [id, digest, codeHash] = await Promise.all([sha(token), sha(definition), sha(code)]);
      const now = this.now(), expires = now + ttl * 1000;
      const created = this.storage.transactionSync(() => {
        sql.exec('DELETE FROM next_private_share WHERE expires<=?', now);
        const count = sql.exec<{n: number}>('SELECT count(*) AS n FROM next_private_share').one().n;
        const owned = sql.exec<{n: number}>('SELECT count(*) AS n FROM next_private_share WHERE owner=?', owner!).one().n;
        if (count >= 512 || owned >= 32) return false;
        return sql.exec('INSERT OR IGNORE INTO next_private_share (id,owner,source,definition,digest,expires,revoked,code_hash,parent_digest,ancestors) VALUES (?,?,?,?,?,?,0,?,?,?) RETURNING id',
          id, owner!, origin, definition, digest, expires, codeHash, parent, ancestors.length ? JSON.stringify(ancestors) : null).toArray().length === 1;
      });
      if (!created) return nextResponse({error: 'Private share capacity reached'}, 429);
      const link = origin + PREFIX + '/import#' + token;
      return nextResponse({link, studioLink: origin + '/wish.html#share=' + token, qrPayload: link, code, expiresAt: expires, digest}, 201);
    }

    const single = Object.keys(input).length === 1;
    const token = single ? tokenFromLink(input.link, origin) : null;
    const candidate = single && (action === 'import' || action === 'preview') && typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const code = /^N4(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/.test(candidate) ? candidate : null;
    if (!token && !code) return nextResponse({error: 'Invalid or untrusted share reference'}, 400);
    const id = await sha(token ?? code!);
    const lookup = () => sql.exec<Share>(
      token ? 'SELECT owner,source,definition,digest,expires,revoked,parent_digest,ancestors FROM next_private_share WHERE id=?'
        : 'SELECT owner,source,definition,digest,expires,revoked,parent_digest,ancestors FROM next_private_share WHERE code_hash=?', id).toArray()[0];
    const share = lookup();
    if (!share || share.source !== origin || action === 'revoke' && share.owner !== owner) return nextResponse({error: 'Share not found'}, 404);
    if (action === 'revoke') {
      sql.exec("UPDATE next_private_share SET revoked=1, definition='' WHERE id=?", id);
      return nextResponse({revoked: true});
    }
    if (share.revoked || share.expires <= this.now()) return nextResponse({error: 'Share expired or revoked'}, 410);
    if (enc.encode(share.definition).length > MAX_DEFINITION || await sha(share.definition) !== share.digest) {
      return nextResponse({error: 'Share integrity failed'}, 400);
    }
    const current = lookup();
    if (!current || current.revoked || current.expires <= this.now()) return nextResponse({error: 'Share expired or revoked'}, 410);
    try {
      const definition = declaration(share.definition);
      const lineage = {...(share.parent_digest ? {parentDigest: share.parent_digest} : {}),
        ...(share.ancestors ? {ancestors: JSON.parse(share.ancestors)} : {})};
      if (action === 'preview') {
        const image = await shareSnapshot(definition);
        const latest = lookup();
        if (!latest || latest.revoked || latest.expires <= this.now()) return nextResponse({error: 'Share expired or revoked'}, 410);
        return nextResponse({image, digest: share.digest, ...lineage});
      }
      return nextResponse({kind: 'declarative', definition, digest: share.digest, expiresAt: share.expires, ...lineage});
    } catch {
      return nextResponse({error: 'Declaration denied'}, 400);
    }
  }
}
