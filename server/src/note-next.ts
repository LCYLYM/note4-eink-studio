import {PrivateShares} from './note-next-share';
import {DeepSeekAsrProvider, nextResponse, VoiceGateway, type AsrProvider} from './note-next-voice';

export interface NoteNextEnv {
  NOTE_NEXT_ASR_ENDPOINT?: string;
  NOTE_NEXT_ASR_TOKEN?: string;
  NOTE_NEXT_SHARE_ORIGIN?: string;
}

type Host = {
  env: NoteNextEnv;
  ctx: {storage: DurableObjectStorage};
  accounts: {checkOrigin(request: Request): void};
  device(request: Request): Promise<string>;
  principal(request: Request): Promise<{id: string; works: string[] | null}>;
  isDev(request: Request): boolean;
};

export class NoteNext {
  private voice: VoiceGateway;
  private shares: PrivateShares;
  private provider?: AsrProvider;

  constructor(private host: Host, provider?: AsrProvider, now = Date.now, timers = true) {
    const {sql} = host.ctx.storage;
    sql.exec('CREATE TABLE IF NOT EXISTS next_asr_attempt (device TEXT NOT NULL, recording TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(device,recording))');
    this.voice = new VoiceGateway(now, timers, (device, id) => {
      const time = now();
      sql.exec('DELETE FROM next_asr_attempt WHERE expires<=?', time);
      if (sql.exec<{n: number}>('SELECT count(*) AS n FROM next_asr_attempt').one().n >= 1024) return false;
      return sql.exec('INSERT OR IGNORE INTO next_asr_attempt VALUES (?,?,?) RETURNING recording', device, id, time + 120_000).toArray().length === 1;
    });
    this.shares = new PrivateShares(host.ctx.storage, now);
    this.provider = provider;
    const {NOTE_NEXT_ASR_ENDPOINT: endpoint, NOTE_NEXT_ASR_TOKEN: token} = host.env;
    if (!provider && endpoint && token) {
      try { this.provider = new DeepSeekAsrProvider(endpoint, token); } catch {}
    }
  }

  async route(request: Request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/note-next/')) return null;
    try {
      this.host.accounts.checkOrigin(request);
      switch (url.pathname) {
        case '/api/note-next/voice/chunk':
        case '/api/note-next/voice/cancel':
          return await this.voice.handle(request, await this.host.device(request),
            url.pathname.endsWith('/chunk') ? 'chunk' : 'cancel', this.provider);
        case '/api/note-next/shares/create':
        case '/api/note-next/shares/revoke':
        case '/api/note-next/shares/preview':
        case '/api/note-next/shares/import': {
          const configured = this.host.env.NOTE_NEXT_SHARE_ORIGIN;
          const origin = configured ?? (this.host.isDev(request) ? url.origin : '');
          if (url.origin !== origin || configured && url.protocol !== 'https:') return nextResponse({error: 'Share origin not allowed', code: 'FORBIDDEN'}, 403);
          if (request.method === 'GET' && !url.search && url.pathname.endsWith('/import')) {
            return new Response(null, {status: 302, headers: {
              Location: '/wish.html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
            }});
          }
          if (url.pathname.endsWith('/import')) return await this.shares.handle(request, origin, 'import');
          if (url.pathname.endsWith('/preview')) return await this.shares.handle(request, origin, 'preview');
          const principal = await this.host.principal(request);
          if (principal.works) return nextResponse({error: 'Share owner required', code: 'FORBIDDEN'}, 403);
          return await this.shares.handle(request, origin, url.pathname.endsWith('/create') ? 'create' : 'revoke', principal.id);
        }
        default: return nextResponse({error: 'Unknown NOTE next route'}, 404);
      }
    } catch (error) {
      const status = (error as {status?: number} | null)?.status;
      const code = status === 401 ? 'AUTH_REQUIRED' : status === 403 ? 'FORBIDDEN' : 'INTERNAL_ERROR';
      return nextResponse({error: 'NOTE next request failed', ...(url.pathname.startsWith('/api/note-next/shares/') ? {code} : {})},
        status === 401 || status === 403 ? status : 500);
    }
  }
}
