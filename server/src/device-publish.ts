import type {Platform} from './index';
import {compile} from './compiler';
import {MAX_APP_BYTES} from './interactive';
import {readJSON} from './http';
import {digest} from './ota';
import {checkJs} from './vm-check';
import protocol from '../../shared/protocol.json';
import sdk from '../../web/note4-sdk.json';

export type Transport = 'wifi' | 'usb';
export const deviceError = (status: number, code: string, error: string, extra = {}) =>
  Response.json({error, code, ...extra}, {status});
export const invalid = (message: string): never => {
  throw Object.assign(Error(message), {status: 400, code: 'INVALID_REQUEST'});
};
export const transportOf = (value: unknown): Transport =>
  value === 'wifi' || value === 'usb' ? value : invalid('Expected wifi or usb transport');
export const requestId = (value: unknown): string =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
    ? value.toLowerCase() : invalid('request_id must be a UUID');
export const workId = (value: unknown): string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : invalid('Invalid work_id');

function support(d: any, transport: Transport, feature: 'publish' | 'sync') {
  const paired = transport === 'usb' ? d.transport === 'usb' : d.transport !== 'usb' || d.wifi === true;
  if (!paired) return {supported: false as const, reason: 'NOT_PAIRED_FOR_TRANSPORT'};
  const caps = Array.isArray(d.capabilities) ? d.capabilities : [];
  if (!d.v34_simulator || !caps.includes('v34-atomic-publish') ||
      feature === 'sync' && !caps.includes('v34-state-sync')) {
    return {supported: false as const, reason: 'FIRMWARE_UNSUPPORTED'};
  }
  return {supported: true as const, max_bytes: MAX_APP_BYTES,
    package_abis: [1, ...(caps.includes('interactive2') ? [2] : []), 3], sdk_abis: sdk.compatibleAbis,
    resumable: transport === 'wifi'};
}

export function deviceSyncSupport(d: any) {
  const forTransport = (transport: Transport) => ({
    publish: support(d, transport, 'publish'), sync: support(d, transport, 'sync'),
  });
  return {version: 1, wifi: forTransport('wifi'), usb: forTransport('usb')};
}

export function deviceArtifact(request: Request, bytes: ArrayBuffer) {
  const size = bytes.byteLength;
  const headers: Record<string, string> = {'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes'};
  const range = request.headers.get('Range');
  if (range !== null) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = match ? Number(match[1]) : -1;
    const end = match?.[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (!Number.isSafeInteger(start) || start < 0 || start >= size || end < start)
      return new Response(null, {status: 416, headers: {...headers, 'Content-Range': 'bytes */' + size}});
    return new Response(bytes.slice(start, end + 1), {status: 206, headers: {...headers,
      'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`}});
  }
  return new Response(bytes, {headers: {...headers, 'Content-Length': String(size)}});
}

type Check = 'revision' | 'green' | 'size' | 'sdk' | 'adapter' | 'transport';
type Status = 'pass' | 'blocked' | 'not_checked';
type Diagnostic = {check: Check; status: Status; code: string; message?: string};
export type PublishManifest = {
  format: 'note4.publish/1'; work_id: string; rev: number; build_id: string;
  byte_length: number; sha256: string; package_abi: number; sdk_abi?: number;
};

export class DevicePublish {
  constructor(private s: Platform) {}

  green(owner: string, wid: string, rev: number) {
    const gate = this.s.get('revision_gate', wid + ':' + rev + ':green');
    return gate?.owner === owner && gate?.work_id === wid && gate?.rev === rev && gate?.gate_status === 'green';
  }

  private async preflight(owner: string, device: any, wid: string, rev: number, transport: Transport) {
    const w = this.s.work(owner, wid);
    const diagnostics: Diagnostic[] = [];
    const add = (check: Check, status: Status, code: string, message?: string) =>
      diagnostics.push({check, status, code, ...(message ? {message} : {})});
    const current = w.rev === rev && !w.archived;
    const green = current && this.green(owner, wid, rev);
    const cap = support(device, transport, 'publish');
    add('revision', current ? 'pass' : 'blocked', current ? 'CURRENT' : w.archived ? 'ARCHIVED' : 'REVISION_CONFLICT');
    add('green', green ? 'pass' : current ? 'blocked' : 'not_checked', green ? 'GREEN' : 'EXACT_GREEN_REQUIRED');
    add('transport', cap.supported ? 'pass' : 'blocked', cap.supported ? 'SUPPORTED' : cap.reason);
    let artifact: (Omit<PublishManifest, 'build_id' | 'sha256'> & {max_bytes: number}) | undefined;
    let compiled: ReturnType<typeof compile> | undefined;
    if (current) {
      try { compiled = compile(w.spec, 'b_00000000-0000-0000-0000-000000000000'); }
      catch {
        add('size', 'not_checked', 'COMPILE_FAILED');
        add('sdk', 'blocked', 'COMPILE_FAILED');
      }
    }
    if (compiled) {
      const m = compiled.manifest, max_bytes = cap.max_bytes ?? MAX_APP_BYTES;
      artifact = {format: 'note4.publish/1', work_id: wid, rev, byte_length: compiled.bytes.length,
        package_abi: m.abi, ...(m.sdk_abi === undefined ? {} : {sdk_abi: m.sdk_abi}), max_bytes};
      add('size', compiled.bytes.length <= max_bytes ? 'pass' : 'blocked',
        compiled.bytes.length <= max_bytes ? 'SIZE_OK' : 'PACKAGE_TOO_LARGE');
      const abi = (!cap.supported || cap.package_abis.includes(m.abi)) &&
        (m.sdk_abi === undefined || !cap.supported || cap.sdk_abis.includes(m.sdk_abi));
      add('sdk', abi ? 'pass' : 'blocked', abi ? 'ABI_OK' : 'ABI_UNSUPPORTED');
      if (green && w.spec.kind === 'js') {
        try {
          const checked = await checkJs(w.spec);
          add('adapter', checked.finish_gate_passed ? 'pass' : 'blocked',
            checked.finish_gate_passed ? 'ADAPTERS_OK' : 'FINISH_GATE_FAILED');
        } catch (error: any) {
          const code = error?.fix_hints?.[0]?.code;
          if (code === 'SDK_UNKNOWN_API') {
            const sdkCheck = diagnostics.find(x => x.check === 'sdk')!;
            Object.assign(sdkCheck, {status: 'blocked', code});
          }
          add('adapter', 'blocked', code === 'API_UNREGISTERED' ? code : 'FINISH_GATE_FAILED');
        }
      } else if (w.spec.kind !== 'js' || w.spec.js.conn_mode !== 'public') add('adapter', 'pass', 'NOT_APPLICABLE');
    }
    for (const check of ['size', 'sdk', 'adapter'] as const) {
      if (!diagnostics.some(d => d.check === check)) add(check, 'not_checked', 'NOT_CHECKED');
    }
    return {ok: diagnostics.every(d => d.status === 'pass'), device_id: device.id, work_id: wid, rev,
      transport, current_rev: w.rev, last_green_rev: w.last_green_rev ?? null, diagnostics, ...(artifact ? {artifact} : {})};
  }

  private snapshot(record: any) {
    const op = this.s.get('operation', record.command_id);
    const failed = ['failed', 'cancelled'].includes(op?.state) && record.stage !== 'running';
    const {publish_id, command_id, device_id, transport, manifest, artifact_url, stage, transfer, error, updated_at} = record;
    return {publish_id, command_id, device_id, transport, manifest, ...(artifact_url ? {artifact_url} : {}),
      stage: failed ? 'failed' : stage, ...(transfer ? {transfer} : {}),
      ...(error ? {error} : failed ? {error: {code: 'DEVICE_REJECTED'}} : {}), updated_at: Math.max(op?.updated_at ?? 0, updated_at)};
  }

  async route(r: Request, owner: string, device: any, path: string[]) {
    if (r.method === 'GET' && path.length === 1) {
      const value = this.s.get('device_publish', owner + ':' + path[0]);
      return value?.device_id === device.id ? Response.json(this.snapshot(value)) :
        deviceError(404, 'PUBLISH_NOT_FOUND', 'Publish unavailable');
    }
    if (r.method !== 'POST' || path.length > 1 || path.length === 1 && path[0] !== 'preflight') {
      return deviceError(405, 'INVALID_METHOD', 'Unsupported publish route');
    }
    const raw = await readJSON(r, 2048);
    const wid = workId(raw?.work_id), transport = transportOf(raw?.transport), rev = raw?.rev;
    if (!Number.isSafeInteger(rev) || rev < 1 || Object.keys(raw).some(k =>
      !['work_id', 'rev', 'transport', ...(!path.length ? ['request_id'] : [])].includes(k))) invalid('Invalid publish target');
    const preflightOnly = path[0] === 'preflight';
    const publish_id = preflightOnly ? '' : requestId(raw.request_id);
    const key = owner + ':' + publish_id;
    const replay = () => {
      const previous = this.s.get('device_publish', key);
      if (!previous) return;
      return previous.device_id === device.id && previous.manifest.work_id === wid &&
        previous.manifest.rev === rev && previous.transport === transport ? Response.json(this.snapshot(previous)) :
        deviceError(409, 'IDEMPOTENCY_CONFLICT', 'request_id already used for another publish target');
    };
    if (!preflightOnly) {
      const reused = replay();
      if (reused) return reused;
    }
    const preflight = await this.preflight(owner, device, wid, rev, transport);
    if (preflightOnly) return Response.json(preflight);
    if (!preflight.ok) {
      const cap = support(device, transport, 'publish');
      const code = preflight.current_rev !== rev ? 'REVISION_CONFLICT' : !cap.supported ? 'UNSUPPORTED' : 'PREFLIGHT_BLOCKED';
      return deviceError(409, code, 'Publish preflight blocked', {preflight, ...(cap.reason ? {reason: cap.reason} : {})});
    }
    const preBuildReplay = replay();
    if (preBuildReplay) return preBuildReplay;
    if (this.s.work(owner, wid).rev !== rev) return this.changed(owner, device, wid, rev, transport);
    const build = this.s.build(owner, wid, rev);
    const data = this.s.ctx.storage.sql.exec<{data: ArrayBuffer}>('SELECT data FROM blobs WHERE id=?', build.id).one().data;
    const hash = await digest(data);
    const prior = replay();
    if (prior) return prior;
    const latestDevice = this.s.get('device', device.id);
    if (latestDevice?.owner !== owner) return deviceError(403, 'FORBIDDEN', 'Device unavailable');
    const latest = this.s.work(owner, wid);
    if (latest.rev !== rev || latest.archived || !this.green(owner, wid, rev) ||
        JSON.stringify(support(latestDevice, transport, 'publish')) !== JSON.stringify(support(device, transport, 'publish'))) {
      return this.changed(owner, latestDevice, wid, rev, transport);
    }
    if (this.s.byDevice('operation', device.id).some(op => op.scope !== 'audio' && !protocol.terminal_states.includes(op.state))) {
      return deviceError(409, 'DEVICE_BUSY', 'Device already has a pending operation');
    }
    const command_id = 'cmd_' + crypto.randomUUID(), updated_at = Date.now();
    const manifest: PublishManifest = {format: 'note4.publish/1', work_id: wid, rev, build_id: build.id,
      byte_length: data.byteLength, sha256: hash, package_abi: build.manifest.abi,
      ...(build.manifest.sdk_abi === undefined ? {} : {sdk_abi: build.manifest.sdk_abi})};
    const record = {id: key, owner, publish_id, command_id, device_id: device.id, manifest, transport,
      ...(transport === 'usb' ? {artifact_url: build.artifact_url} : {}), stage: 'queued', updated_at};
    const op = {id: command_id, command_id, device_id: device.id, owner, op: 'install', scope: 'device-run',
      build_id: build.id, run_id: transport === 'usb' ? command_id : 'run_' + crypto.randomUUID(),
      artifact_url: build.artifact_url, byte_length: data.byteLength, title: latest.spec.title.slice(0, 20),
      state: 'created', created_at: updated_at, simulated: device.simulated, publish_id, transport, publish_manifest: manifest};
    this.s.ctx.storage.transactionSync(() => {
      this.s.put('operation', op);
      this.s.put('device_publish', record);
    });
    return Response.json(this.snapshot(record), {status: 201});
  }

  private async changed(owner: string, device: any, wid: string, rev: number, transport: Transport) {
    const preflight = await this.preflight(owner, device, wid, rev, transport);
    const code = preflight.current_rev !== rev ? 'REVISION_CONFLICT' :
      !support(device, transport, 'publish').supported ? 'UNSUPPORTED' : 'PREFLIGHT_BLOCKED';
    return deviceError(409, code, 'Publish target changed', {preflight});
  }

  observe(op: any, transport: Transport, body: any) {
    const record = this.s.get('device_publish', op.owner + ':' + op.publish_id);
    if (!record || record.transport !== transport || ['failed', 'running'].includes(record.stage)) return false;
    const manifest: PublishManifest = record.manifest;
    const {state, sha256, received_bytes} = body;
    const stages: Record<string, string> = {downloading: 'transferring', verified: 'transferring',
      staged: 'written', activating: 'written', running: 'running', completed: 'running', failed: 'failed', cancelled: 'failed'};
    const stage = Object.hasOwn(stages, state) ? stages[state] : undefined;
    const order = ['queued', 'transferring', 'written', 'running'];
    const offset = record.transfer?.received_bytes ?? 0;
    if (!stage || stage !== 'failed' && order.indexOf(stage) < order.indexOf(record.stage) ||
        ['written', 'running'].includes(stage) && sha256 !== manifest.sha256 ||
        received_bytes !== undefined && (!Number.isSafeInteger(received_bytes) || received_bytes < offset ||
          received_bytes > manifest.byte_length)) return false;
    const bytes = ['written', 'running'].includes(stage) ? manifest.byte_length : received_bytes;
    if (stage === record.stage && (bytes === undefined || bytes === offset)) return false;
    this.s.put('device_publish', {...record, stage, updated_at: Date.now(),
      ...(bytes === undefined ? {} : {transfer: {received_bytes: bytes, total_bytes: manifest.byte_length,
        resumable: transport === 'wifi'}}),
      ...(stage === 'failed' ? {error: {code: 'DEVICE_REJECTED'}} : {})});
    return true;
  }

  observeUsb(device: any, op: any, body: any) {
    const status = body.status;
    if (op.transport !== 'usb' || !deviceSyncSupport(device).usb.publish.supported)
      return deviceError(409, 'UNSUPPORTED', 'USB publish unsupported');
    if (!body.error && (!status || status.build_id !== op.build_id || status.run_id !== op.command_id))
      return deviceError(409, 'RECEIPT_MISMATCH', 'USB runtime identity mismatch');
    const evidence = body.error ? {state: 'failed'} : status;
    if (['staged', 'activating', 'running', 'completed'].includes(evidence.state) && evidence.sha256 !== op.publish_manifest.sha256)
      return deviceError(409, 'RECEIPT_MISMATCH', 'USB artifact digest mismatch');
    if (protocol.terminal_states.includes(op.state)) return Response.json(op);
    this.s.ctx.storage.transactionSync(() => {
      if (!this.observe(op, 'usb', evidence)) return;
      op.state = evidence.state;
      op.updated_at = Date.now();
      this.s.put('operation', op);
      if (evidence.state === 'running' || evidence.state === 'completed') {
        this.s.put('device', {...device, observed: {...status, at: op.updated_at, source: 'usb-device-observation'},
          last_seen: op.updated_at});
      }
    });
    return Response.json(op);
  }
  verified(owner: string, device: string, publishId: string) {
    const value = this.s.get('device_publish', owner + ':' + publishId);
    return value?.device_id === device && value.stage === 'running' && this.green(owner, value.manifest.work_id, value.manifest.rev)
      ? this.snapshot(value) : undefined;
  }
}
