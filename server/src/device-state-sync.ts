import type {Platform} from './index';
import {readJSON} from './http';
import {digest} from './ota';
import {DevicePublish, deviceError, deviceSyncSupport, invalid, requestId, transportOf, workId, type Transport} from './device-publish';
import {canonicalSyncState} from '../../web/device-transfer.js';

type AppState = {schema: string; values: Record<string, unknown>};
type Head = {
  rev: number; artifact_sha256: string; state_sha256: string;
  receipt: {publish_id: string; stage: 'running'; updated_at: number};
};
type Entry = {head: Head; state: AppState};
type Action = 'push' | 'pull';
type Pending = {request_id: string; action: Action; from: Head | null; target: Entry};
type Pair = {
  id: string; owner: string; device_id: string; work_id: string; transport: Transport; token: string;
  studio: Entry | null; device: Entry | null; base: Head | null; pending?: Pending; device_state_seq?: number;
};
const MAX_STATE = 64 * 1024;
const enc = new TextEncoder();
const equal = (a: Head | null, b: Head | null) => a === b || !!a && !!b && a.rev === b.rev &&
  a.artifact_sha256 === b.artifact_sha256 && a.state_sha256 === b.state_sha256;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class DeviceStateSync {
  constructor(private s: Platform, private publish: DevicePublish) {}

  private key(owner: string, device: string, work: string, transport: Transport) {
    return JSON.stringify([owner, device, work, transport]);
  }
  private current(owner: string, d: any, wid: string, transport: Transport): Pair {
    const id = this.key(owner, d.id, wid, transport);
    return this.s.get('device_state_pair', id) ?? {
      id, owner, device_id: d.id, work_id: wid, transport, token: '', studio: null, device: null, base: null,
    };
  }
  private save(pair: Pair) {
    pair.token = crypto.randomUUID();
    this.s.put('device_state_pair', pair);
  }
  private snapshot(pair: Pair, d: any) {
    const {device_id, work_id, transport, base, pending} = pair;
    const studio = pair.studio?.head ?? null, device = pair.device?.head ?? null;
    const supported = deviceSyncSupport(d)[transport].sync.supported;
    const w = this.s.work(pair.owner, work_id);
    const currentGreen = !w.archived && this.publish.green(pair.owner, work_id, w.rev);
    const canApply = supported && currentGreen && !!studio && !!device && !pending &&
      pair.studio?.state.schema === pair.device?.state.schema;
    const status = !supported || !studio || !device ? 'unavailable' : equal(studio, device) ? 'in_sync' :
      equal(studio, base) ? 'device_ahead' : equal(device, base) ? 'studio_ahead' : 'conflict';
    const allowed_actions: Action[] = !canApply || status === 'in_sync' ? [] :
      [...(w.rev === studio.rev ? ['push' as const] : []), 'pull'];
    const reason = !supported ? 'UNSUPPORTED' : !device ? 'NO_DEVICE_SNAPSHOT' : !studio ? 'NO_GREEN_REVISION' : undefined;
    return {device_id, work_id, transport, status, ...(reason ? {reason} : {}), studio, device, base,
      ...(allowed_actions.length ? {sync_token: pair.token} : {}), allowed_actions,
      ...(pending ? {pending: {request_id: pending.request_id, action: pending.action}} : {})};
  }

  async route(request: Request, owner: string, d: any) {
    const q = new URL(request.url).searchParams;
    if (!['GET', 'POST'].includes(request.method)) return deviceError(405, 'INVALID_METHOD', 'Unsupported sync method');
    const body = request.method === 'POST' ? await readJSON(request, 2048) : Object.fromEntries(q);
    const wid = workId(body?.work_id), transport = transportOf(body?.transport);
    if (this.s.get('device', d.id)?.owner !== owner) return deviceError(403, 'FORBIDDEN', 'Device unavailable');
    const pair = this.current(owner, d, wid, transport), snapshot = this.snapshot(pair, d);
    if (request.method === 'GET') return Response.json(snapshot);
    const id = requestId(body.request_id), action: Action = body.action;
    if (!['push', 'pull'].includes(action) || typeof body.sync_token !== 'string' || body.sync_token.length > 128 ||
        Object.keys(body).some(k => !['work_id', 'transport', 'action', 'sync_token', 'request_id'].includes(k)))
      invalid('Invalid sync decision');
    const key = owner + ':' + id;
    const prior = this.s.get('device_sync_request', key);
    if (prior) {
      if (prior.pair_id !== pair.id || prior.action !== action || prior.token !== body.sync_token)
        return deviceError(409, 'IDEMPOTENCY_CONFLICT', 'request_id already used for another sync decision');
      if (prior.invalidated) return deviceError(409, 'SYNC_STALE', 'Sync heads changed', {snapshot});
      return Response.json(snapshot, {status: pair.pending?.request_id === id ? 202 : 200});
    }
    const support = deviceSyncSupport(d)[transport].sync;
    if (!support.supported) return deviceError(409, 'UNSUPPORTED', 'State sync unsupported', {reason: support.reason});
    if (!snapshot.sync_token || snapshot.sync_token !== body.sync_token || !snapshot.allowed_actions.includes(action))
      return deviceError(409, 'SYNC_STALE', 'Refresh the exact sync heads before choosing', {snapshot});
    this.s.ctx.storage.transactionSync(() => {
      this.s.put('device_sync_request', {id: key, owner, pair_id: pair.id, action, token: body.sync_token});
      if (action === 'pull') {
        pair.studio = pair.device;
        pair.base = pair.device!.head;
      } else pair.pending = {request_id: id, action, from: pair.device!.head, target: pair.studio!};
      this.save(pair);
    });
    return Response.json(this.snapshot(pair, d), {status: action === 'push' ? 202 : 200});
  }

  async exchange(request: Request, d: any, transport: Transport, side: 'studio' | 'device' = 'device') {
    const owner = d.owner;
    const support = deviceSyncSupport(d)[transport].sync;
    if (!owner) return deviceError(403, 'FORBIDDEN', 'Device unavailable');
    if (!support.supported) return deviceError(409, 'UNSUPPORTED', 'State sync unsupported', {reason: support.reason});
    const q = new URL(request.url).searchParams;
    if (request.method === 'GET') {
      const wid = workId(q.get('work_id'));
      this.s.work(owner, wid);
      const pair = this.current(owner, d, wid, transport);
      if (side === 'studio') return Response.json({head: pair.studio?.head ?? null, state: pair.studio?.state ?? null});
      const pending = pair.pending;
      const publish = pending && this.publish.verified(owner, d.id, pending.target.head.receipt.publish_id);
      return Response.json({pending: publish ? {request_id: pending!.request_id, expected: pending!.from,
        head: pending!.target.head, state: pending!.target.state, manifest: publish.manifest,
        artifact_url: '/api/builds/' + publish.manifest.build_id + '/artifact'} : null});
    }
    if (request.method !== 'POST') return deviceError(405, 'INVALID_METHOD', 'Unsupported sync exchange method');
    const body = await readJSON(request, MAX_STATE + 2048);
    const wid = workId(body?.work_id), publishId = requestId(body?.publish_id);
    const stateSeq = body.state_seq;
    if (side === 'device' && (!Number.isSafeInteger(stateSeq) || stateSeq < 1)) invalid('Invalid device state_seq');
    const state = body.state;
    if (!object(state) || typeof state.schema !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(state.schema) ||
        !object(state.values) || Object.keys(state).some(k => !['schema', 'values'].includes(k))) invalid('Invalid app state envelope');
    let serialized: ReturnType<TextEncoder['encode']>;
    try { serialized = enc.encode(canonicalSyncState(state)); }
    catch (error) { return deviceError(400, 'INVALID_STATE', (error as Error).message); }
    if (serialized.length > MAX_STATE) return deviceError(413, 'STATE_TOO_LARGE', 'App state exceeds 64 KiB');
    const state_sha256 = await digest(serialized);
    const currentDevice = this.s.get('device', d.id);
    if (currentDevice?.owner !== owner) return deviceError(403, 'FORBIDDEN', 'Device unavailable');
    if (!deviceSyncSupport(currentDevice)[transport].sync.supported)
      return deviceError(409, 'UNSUPPORTED', 'State sync unsupported');
    if (transport === 'wifi' && side === 'device' && (body.boot_id !== currentDevice.boot_id ||
        (body.connection_epoch ?? 0) !== (currentDevice.connection_epoch ?? 0)))
      return deviceError(409, 'SYNC_STALE', 'Device connection changed');
    const w = this.s.work(owner, wid);
    const build = this.publish.verified(owner, d.id, publishId);
    if (!build || build.manifest.work_id !== wid || w.archived || side === 'studio' && build.manifest.rev !== w.rev)
      return deviceError(409, 'UNVERIFIED_HEAD', 'A verified matching publish is required');
    const pair = this.current(owner, d, wid, transport);
    const entry: Entry = {head: {rev: build.manifest.rev, artifact_sha256: build.manifest.sha256, state_sha256,
      receipt: {publish_id: publishId, stage: 'running', updated_at: build.updated_at}}, state: state as AppState};
    const ack = body.ack_request_id === undefined ? undefined : requestId(body.ack_request_id);
    if (ack && side !== 'device') invalid('Only a device can acknowledge an applied state');
    const pending = pair.pending;
    const prior = ack ? this.s.get('device_sync_request', owner + ':' + ack) : undefined;
    if (prior?.pair_id === pair.id && prior.done && equal(prior.head, entry.head)) return Response.json({accepted: true});
    const sameDeviceReport = equal(pair.device?.head ?? null, entry.head) && pair.device?.head.receipt.publish_id === publishId;
    if (side === 'device' && stateSeq <= (pair.device_state_seq ?? 0)) {
      if (!ack && stateSeq === pair.device_state_seq && sameDeviceReport) return Response.json({accepted: true});
      return deviceError(409, 'SYNC_STALE', 'Device state sequence did not advance');
    }
    if (ack) {
      if (pending?.request_id !== ack || !equal(entry.head, pending.target.head) ||
          !equal(pair.device?.head ?? null, pending.from)) return deviceError(409, 'SYNC_STALE', 'Pending sync no longer matches');
      pair.device = entry;
      pair.device_state_seq = stateSeq;
      pair.base = entry.head;
      delete pair.pending;
      this.s.ctx.storage.transactionSync(() => {
        this.s.put('device_sync_request', {...prior, done: true, head: entry.head});
        this.save(pair);
        this.s.put('device_state_active', {id: pair.id, owner, build_id: build.manifest.build_id});
      });
      return Response.json({accepted: true});
    }
    if (side === 'studio' && equal(pair.studio?.head ?? null, entry.head)) return Response.json({accepted: true});
    if (pending && side === 'studio') return deviceError(409, 'SYNC_BUSY', 'A device acknowledgement is pending');
    const active = this.s.get('device_state_active', pair.id);
    if (side === 'device' && currentDevice.observed?.build_id !== build.manifest.build_id &&
        currentDevice.active_run?.build_id !== build.manifest.build_id && active?.build_id !== build.manifest.build_id)
      return deviceError(409, 'UNVERIFIED_HEAD', 'Device has not reported this app active');
    if (side === 'device' && sameDeviceReport) {
      this.s.put('device_state_pair', {...pair, device_state_seq: stateSeq});
      return Response.json({accepted: true});
    }
    this.s.ctx.storage.transactionSync(() => {
      if (pending) {
        const prior = this.s.get('device_sync_request', owner + ':' + pending.request_id);
        this.s.put('device_sync_request', {...prior, invalidated: true});
        delete pair.pending;
      }
      pair[side] = entry;
      if (side === 'device') pair.device_state_seq = stateSeq;
      if (equal(pair.studio?.head ?? null, pair.device?.head ?? null)) pair.base = entry.head;
      this.save(pair);
    });
    return Response.json({accepted: true});
  }
}
