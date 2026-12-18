const enc = new TextEncoder();
export const VOICE_BUDGET = 4096;
const CHUNK_BYTES = 2048, MAX_CHUNKS = 250, MAX_RECORDINGS = 128, MAX_FOREGROUND = 16;
const TTL = 60_000, ASR_TIMEOUT = 20_000;
const identifier = /^[A-Za-z0-9_-]{1,64}$/;

export function nextResponse(value: unknown, status = 200) {
  return Response.json(value, {status, headers: {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'}});
}

export async function boundedBody(source: Pick<Request, 'headers' | 'body'>, limit: number, mode: 'wire' | 'decoded' = 'wire'): Promise<Uint8Array<ArrayBuffer> | null> {
  const length = mode === 'wire' ? source.headers.get('content-length') : null;
  if (limit < 0 || length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) return null;
  const data = new Uint8Array(limit);
  const reader = source.body?.getReader();
  if (!reader) return length !== null && Number(length) !== 0 ? null : data.subarray(0, 0);
  let used = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, 10_000);
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return !timedOut && (length === null || Number(length) === used) ? data.subarray(0, used) : null;
      if (used + value.length > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      data.set(value, used);
      used += value.length;
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export function requestOverhead(request: Request) {
  let bytes = enc.encode(request.method + ' ' + request.url + ' HTTP/1.1\r\n\r\n').length;
  for (const [key, value] of request.headers) bytes += enc.encode(key + ': ' + value + '\r\n').length;
  if (!request.headers.has('host')) bytes += enc.encode('host: ' + new URL(request.url).host + '\r\n').length;
  if (!request.headers.has('content-length')) bytes += 'content-length: 4096\r\n'.length;
  return bytes;
}

export interface AsrProvider {
  transcribe(wav: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string>;
}

export class DeepSeekAsrProvider implements AsrProvider {
  constructor(private endpoint: string, private token: string, private transport: typeof fetch = fetch) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Invalid ASR endpoint');
  }

  async transcribe(wav: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
    const body = new FormData();
    body.set('file', new Blob([wav], {type: 'audio/wav'}), 'recording.wav');
    const result = await this.transport(this.endpoint, {
      method: 'POST', body, signal, redirect: 'error', headers: {'x-dsh-auth-token': this.token}
    });
    if (!result.ok) {
      void result.body?.cancel().catch(() => {});
      throw new Error('ASR request failed');
    }
    const data = await boundedBody(result, 16_384, 'decoded');
    const reply: unknown = data && JSON.parse(new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(data));
    if (!reply || typeof reply !== 'object' || !('text' in reply) || typeof reply.text !== 'string') throw new Error('Invalid ASR response');
    return reply.text;
  }
}

export class OfflineAsrProvider implements AsrProvider {
  async transcribe() { return 'offline mock'; }
}

function wave(chunks: Map<number, Chunk>, total: number) {
  const size = [...chunks.values()].reduce((sum, chunk) => sum + chunk.length, 0);
  const wav = new Uint8Array(44 + size), header = new DataView(wav.buffer);
  wav.set(enc.encode('RIFF'), 0);
  header.setUint32(4, 36 + size, true);
  wav.set(enc.encode('WAVEfmt '), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 16_000, true);
  header.setUint32(28, 32_000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  wav.set(enc.encode('data'), 36);
  header.setUint32(40, size, true);
  let offset = 44;
  for (let seq = 0; seq < total; seq++) {
    const pcm = chunks.get(seq)!;
    wav.set(pcm, offset);
    offset += pcm.length;
  }
  return wav;
}

type Ack = {status: number; value: Record<string, unknown>};
type Chunk = Uint8Array;
type Recording = {
  device: string; id: string; expires: number; total?: number;
  phase: 'upload' | 'asr' | 'complete' | 'cancelled' | 'expired' | 'failed';
  chunks: Map<number, Chunk>; receipts: Map<string, {fingerprint: string; ack: Ack}>;
  stop?: AbortController;
};

export class VoiceGateway {
  private records = new Map<string, Recording>();
  private foreground = new Map<string, Recording>();
  private reading = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private now = Date.now, private timers = true, private claim?: (device: string, id: string) => boolean) {}

  private finish(record: Recording, phase: Recording['phase']) {
    for (const pcm of record.chunks.values()) pcm.fill(0);
    record.chunks.clear();
    record.phase = phase;
    record.expires = this.now() + TTL;
    record.stop?.abort();
    record.stop = undefined;
    if (this.foreground.get(record.device) === record) this.foreground.delete(record.device);
  }

  sweep() {
    const now = this.now();
    for (const [key, record] of this.records) {
      if (record.expires > now) continue;
      if (record.phase === 'upload' || record.phase === 'asr') this.finish(record, 'expired');
      else this.records.delete(key);
    }
    this.schedule();
  }

  private schedule() {
    if (!this.timers) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.records.size) {
      const next = Math.min(...[...this.records.values()].map(record => record.expires));
      this.timer = setTimeout(() => this.sweep(), Math.max(0, next - this.now()));
    }
  }

  async handle(request: Request, device: string, action: 'chunk' | 'cancel', provider?: AsrProvider) {
    this.sweep();
    if (request.method !== 'POST') return nextResponse({error: 'POST required'}, 405);
    const url = new URL(request.url);
    const recordingId = request.headers.get('x-recording-id') ?? '';
    if (url.search || !identifier.test(recordingId)) return nextResponse({error: 'Invalid recording ID or URL'}, 400);
    const limit = VOICE_BUDGET - requestOverhead(request);
    if (limit < 0) return nextResponse({error: 'Request budget exceeded'}, 413);
    if (this.reading.has(device)) return nextResponse({error: 'Upload already in flight'}, 409);
    if (this.reading.size >= MAX_FOREGROUND) return nextResponse({error: 'Gateway busy'}, 429);
    const key = JSON.stringify([device, recordingId]);
    if (action === 'chunk' && this.foreground.get(device)?.phase === 'asr') return nextResponse({error: 'Upload already in flight'}, 409);
    this.reading.add(device);
    let reading = true;
    let pcm: Uint8Array<ArrayBuffer> | null = null;
    try {
      pcm = await boundedBody(request, limit);
      if (!pcm) return nextResponse({error: 'Request budget exceeded or invalid length'}, 413);
      if (action === 'cancel') {
        if (pcm.length) return nextResponse({error: 'Cancel body must be empty'}, 400);
        const record = this.records.get(key);
        if (!record) return nextResponse({error: 'Recording not found'}, 404);
        if (record.phase === 'upload' || record.phase === 'asr') this.finish(record, 'cancelled');
        return nextResponse({recordingId, state: record.phase});
      }
      if (!provider) return nextResponse({error: 'ASR not configured'}, 503);
      const requestId = request.headers.get('x-request-id') ?? '';
      const rawSeq = request.headers.get('x-seq') ?? '';
      const rawEof = request.headers.get('x-eof');
      const rawTotal = request.headers.get('x-total-chunks');
      const eof = rawEof === '1';
      const seq = Number(rawSeq), total = Number(rawTotal);
      if (!identifier.test(requestId) || !/^(0|[1-9]\d{0,2})$/.test(rawSeq) || seq >= MAX_CHUNKS ||
          rawEof !== null && rawEof !== '0' && !eof ||
          (eof ? !/^[1-9]\d{0,2}$/.test(rawTotal ?? '') || total !== seq + 1 : rawTotal !== null) ||
          request.headers.get('content-type') !== 'application/octet-stream' ||
          !pcm.length || pcm.length > CHUNK_BYTES || pcm.length % 2 || !eof && pcm.length !== CHUNK_BYTES) {
        return nextResponse({error: 'Invalid PCM chunk'}, 400);
      }
      const fingerprint = JSON.stringify([seq, eof, total,
        [...new Uint8Array(await crypto.subtle.digest('SHA-256', pcm))].join(',')]);
      let record = this.records.get(key);
      const past = record?.receipts.get(requestId);
      if (past) return past.fingerprint === fingerprint ? nextResponse(past.ack.value, past.ack.status)
        : nextResponse({error: 'Request ID already used'}, 409);
      if (record && record.phase !== 'upload') return nextResponse({error: 'Recording closed', state: record.phase}, 410);
      const active = this.foreground.get(device);
      if (active && active !== record) return nextResponse({error: 'Another recording is in foreground'}, 409);
      if (!record) {
        if (this.records.size >= MAX_RECORDINGS || this.foreground.size >= MAX_FOREGROUND) return nextResponse({error: 'Gateway busy'}, 429);
        record = {id: recordingId, device, phase: 'upload', expires: this.now() + TTL, chunks: new Map(), receipts: new Map()};
        this.records.set(key, record);
        this.foreground.set(device, record);
      }
      if (record.chunks.has(seq) || record.total !== undefined && (eof || seq >= record.total - 1) ||
          eof && [...record.chunks.keys()].some(previous => previous >= seq)) {
        return nextResponse({error: 'Conflicting chunk sequence'}, 409);
      }
      record.chunks.set(seq, pcm.slice());
      if (eof) record.total = total;
      record.expires = this.now() + TTL;
      let ack: Ack = {status: 200, value: {recordingId, seq, state: 'upload'}};
      if (record.total !== undefined) {
        const missing = Array.from({length: record.total}, (_, i) => i).filter(i => !record.chunks.has(i));
        if (missing.length) ack.value.missing = missing;
        else {
          pcm.fill(0);
          reading = false;
          this.reading.delete(device);
          ack = await this.transcribe(record, provider, seq);
        }
      }
      record.receipts.set(requestId, {fingerprint, ack});
      return nextResponse(ack.value, ack.status);
    } catch {
      return nextResponse({error: 'Voice upload failed'}, 400);
    } finally {
      pcm?.fill(0);
      if (reading) this.reading.delete(device);
      this.schedule();
    }
  }

  private async transcribe(record: Recording, provider: AsrProvider, seq: number): Promise<Ack> {
    try {
      if (this.claim && !this.claim(record.device, record.id)) {
        this.finish(record, 'failed');
        return {status: 409, value: {error: 'Transcription already attempted or gateway busy'}};
      }
    } catch {
      this.finish(record, 'failed');
      return {status: 503, value: {error: 'Transcription temporarily unavailable'}};
    }
    const wav = wave(record.chunks, record.total!);
    for (const pcm of record.chunks.values()) pcm.fill(0);
    record.chunks.clear();
    record.phase = 'asr';
    record.expires = this.now() + ASR_TIMEOUT;
    const stop = record.stop = new AbortController();
    const abort = new Promise<never>((_, reject) => stop.signal.addEventListener('abort', () => reject(new Error('ASR stopped')), {once: true}));
    this.schedule();
    try {
      const transcript = await Promise.race([Promise.resolve().then(() => provider.transcribe(wav, stop.signal)), abort]);
      if (stop.signal.aborted || typeof transcript !== 'string' || enc.encode(transcript).length > 16_384) throw new Error('Invalid transcript');
      this.finish(record, 'complete');
      return {status: 200, value: {recordingId: record.id, seq, state: 'complete', transcript}};
    } catch {
      const failed = record.phase === 'asr';
      if (failed) this.finish(record, 'failed');
      return {status: failed ? 502 : 410, value: {error: 'Transcription not available', state: record.phase}};
    } finally {
      wav.fill(0);
    }
  }
}
