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

type Identity = {lineageId: string; rootId: string; generation: number; parentId?: string; ancestorIds?: string[]};
type Share = {id: string; owner: string; source: string; definition: string; digest: string; expires: number; revoked: number; parent_digest: string | null; ancestors: string | null; identity: string | null};
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const root = (id: string): Identity => ({lineageId: id, rootId: id, generation: 0});
const identityOf = (share: Share): Identity => share.identity ? JSON.parse(share.identity) : root(share.id);
const digestsOf = (share: Share): string[] => [...(share.ancestors ? JSON.parse(share.ancestors) : []), share.parent_digest].filter(isDigest);
const shareError = (error: string, status: number, code = 'INVALID_REQUEST') => nextResponse({error, code}, status);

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
    if (!columns.includes('identity')) sql.exec('ALTER TABLE next_private_share ADD COLUMN identity TEXT');
    sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS next_private_share_code ON next_private_share(code_hash)');
    sql.exec('CREATE TABLE IF NOT EXISTS next_share_signing (id INTEGER PRIMARY KEY, key_hex TEXT NOT NULL)');
  }

  private async signingKey() {
    const sql = this.storage.sql;
    const key = this.storage.transactionSync(() => {
      const found = sql.exec<{key_hex: string}>('SELECT key_hex FROM next_share_signing WHERE id=1').toArray()[0];
      if (found) return found.key_hex;
      const generated = hex(crypto.getRandomValues(new Uint8Array(32)));
      sql.exec('INSERT INTO next_share_signing VALUES (1,?)', generated);
      return generated;
    });
    return crypto.subtle.importKey('raw', enc.encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
  }

  private async receipt(share: Share) {
    const payload = btoa(JSON.stringify({origin: share.source, identity: identityOf(share),
      digest: share.digest, earlier: digestsOf(share).slice(-5)}));
    const signature = hex(new Uint8Array(await crypto.subtle.sign('HMAC', await this.signingKey(), enc.encode(payload))));
    return payload + '.' + signature;
  }

  private async readReceipt(value: unknown, origin: string): Promise<{identity: Identity; digest: string; earlier: string[]} | null> {
    if (typeof value !== 'string' || value.length > 2048) return null;
    const parts = /^([A-Za-z0-9+/=]+)\.([a-f0-9]{64})$/.exec(value);
    if (!parts) return null;
    const [, payload, signature] = parts;
    const bytes = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16));
    if (!await crypto.subtle.verify('HMAC', await this.signingKey(), bytes, enc.encode(payload))) return null;
    const data = JSON.parse(atob(payload));
    return data.origin === origin ? data : null;
  }

  async handle(request: Request, origin: string, action: 'create' | 'import' | 'preview' | 'revoke', owner?: string) {
    if (request.method !== 'POST') return shareError('POST required', 405);
    if (new URL(request.url).search || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return shareError('JSON body required; URL queries are not accepted', 400);
    }
    if ((action === 'create' || action === 'revoke') && !owner) return shareError('Owner required', 403, 'FORBIDDEN');
    const bytes = await boundedBody(request, action === 'create' ? MAX_DEFINITION + 2560 : 1024);
    if (!bytes) return shareError('Share request too large or invalid length', 413, 'BODY_LIMIT');
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(decode.decode(bytes));
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    } catch {
      return shareError('Malformed share request', 400);
    }
    const sql = this.storage.sql;
    if (action === 'create') {
      const ttl = Object.hasOwn(input, 'ttlSeconds') ? input.ttlSeconds : 3600;
      let parent = Object.hasOwn(input, 'parentDigest') ? input.parentDigest : null;
      let ancestors = input.ancestors ?? [];
      if (input.kind !== 'declarative' || !Object.hasOwn(input, 'definition') ||
          Object.keys(input).some(k => !['kind', 'definition', 'ttlSeconds', 'parentDigest', 'ancestors', 'remix_receipt'].includes(k)) ||
          Object.hasOwn(input, 'remix_receipt') && (parent !== null || Array.isArray(ancestors) && ancestors.length > 0) ||
          parent !== null && !isDigest(parent) ||
          !Array.isArray(ancestors) || ancestors.length > 5 || !ancestors.every(isDigest) || ancestors.length > 0 && !parent ||
          typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > MAX_TTL) {
        return shareError('Invalid share type or expiry', 400);
      }
      const definition = JSON.stringify(input.definition);
      if (enc.encode(definition).length > MAX_DEFINITION) return shareError('Declaration too large', 413, 'BODY_LIMIT');
      try {
        declaration(definition);
      } catch {
        return shareError('Declaration denied', 400);
      }
      const token = hex(crypto.getRandomValues(new Uint8Array(32)));
      const lineageId = hex(crypto.getRandomValues(new Uint8Array(32)));
      let identity = root(lineageId);
      if (Object.hasOwn(input, 'remix_receipt')) {
        const verified = await this.readReceipt(input.remix_receipt, origin);
        if (!verified) return shareError('Invalid remix receipt', 403, 'FORBIDDEN');
        const prior = verified.identity;
        const ancestorIds = [...(prior.ancestorIds ?? []), prior.parentId].filter(isDigest).slice(-5);
        identity = {lineageId, rootId: prior.rootId, parentId: prior.lineageId, generation: prior.generation + 1,
          ...(ancestorIds.length ? {ancestorIds} : {})};
        parent = verified.digest;
        ancestors = verified.earlier;
      }
      const code = shortCode();
      const [id, digest, codeHash] = await Promise.all([sha(token), sha(definition), sha(code)]);
      const now = this.now(), expires = now + ttl * 1000;
      const created = this.storage.transactionSync(() => {
        sql.exec('DELETE FROM next_private_share WHERE expires<=?', now);
        const count = sql.exec<{n: number}>('SELECT count(*) AS n FROM next_private_share').one().n;
        const owned = sql.exec<{n: number}>('SELECT count(*) AS n FROM next_private_share WHERE owner=?', owner!).one().n;
        if (count >= 512 || owned >= 32) return false;
        return sql.exec('INSERT OR IGNORE INTO next_private_share (id,owner,source,definition,digest,expires,revoked,code_hash,parent_digest,ancestors,identity) VALUES (?,?,?,?,?,?,0,?,?,?,?) RETURNING id',
          id, owner!, origin, definition, digest, expires, codeHash, parent as string|null,
          Array.isArray(ancestors) && ancestors.length ? JSON.stringify(ancestors) : null, JSON.stringify(identity)).toArray().length === 1;
      });
      if (!created) return shareError('Private share capacity reached', 429, 'SHARE_LIMIT');
      const link = origin + PREFIX + '/import#' + token;
      return nextResponse({link, studioLink: origin + '/wish.html#share=' + token, qrPayload: link, code, expiresAt: expires, digest, ...identity}, 201);
    }

    const single = Object.keys(input).length === 1;
    const token = single ? tokenFromLink(input.link, origin) : null;
    const candidate = single && (action === 'import' || action === 'preview') && typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const code = /^N4(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/.test(candidate) ? candidate : null;
    if (!token && !code) return shareError('Invalid or untrusted share reference', 400);
    const id = await sha(token ?? code!);
    const lookup = () => sql.exec<Share>(
      token ? 'SELECT * FROM next_private_share WHERE id=?'
        : 'SELECT * FROM next_private_share WHERE code_hash=?', id).toArray()[0];
    const share = lookup();
    if (!share || share.source !== origin || action === 'revoke' && share.owner !== owner) return shareError('Share not found', 404, 'NOT_FOUND');
    if (action === 'revoke') {
      sql.exec("UPDATE next_private_share SET revoked=1, definition='' WHERE id=?", id);
      return nextResponse({revoked: true});
    }
    if (share.revoked || share.expires <= this.now()) return shareError('Share expired or revoked', 410, 'SHARE_GONE');
    if (enc.encode(share.definition).length > MAX_DEFINITION || await sha(share.definition) !== share.digest) {
      return shareError('Share integrity failed', 400);
    }
    const current = lookup();
    if (!current || current.revoked || current.expires <= this.now()) return shareError('Share expired or revoked', 410, 'SHARE_GONE');
    try {
      const definition = declaration(share.definition);
      const lineage = {...identityOf(share), ...(share.parent_digest ? {parentDigest: share.parent_digest} : {}),
        ...(share.ancestors ? {ancestors: JSON.parse(share.ancestors)} : {})};
      if (action === 'preview') {
        const image = await shareSnapshot(definition);
        const latest = lookup();
        if (!latest || latest.revoked || latest.expires <= this.now()) return shareError('Share expired or revoked', 410, 'SHARE_GONE');
        return nextResponse({image, digest: share.digest, ...lineage});
      }
      const remix_receipt = await this.receipt(share);
      const latest = lookup();
      if (!latest || latest.revoked || latest.expires <= this.now()) return shareError('Share expired or revoked', 410, 'SHARE_GONE');
      return nextResponse({kind: 'declarative', definition, digest: share.digest, expiresAt: share.expires, ...lineage, remix_receipt});
    } catch {
      return shareError('Declaration denied', 400);
    }
  }
}
