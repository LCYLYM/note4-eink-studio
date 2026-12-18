import {compile} from './compiler';
import {LIMITS} from './budget';
import {deviceArtifact, requestId, transportOf, workId, type Transport} from './device-publish';
import {NextTarget, MAX_ZXA_BYTES, type NextBinding} from './next-target';
import {boundedBody} from './note-next-voice';
import {digest} from './ota';
import {StudioConfirm, studioError} from './studio-confirm';
import {grayscalePng, note4TargetFrame} from './vm-check';
import {declarationFrameSource} from '../../shared/unified-app/eink-frame.mjs';
import {canonical, dailyCounterChecks, hashObject, incompleteReplay, inspectTargetState, isTarget, legacyCapability, recordKey, targetEligible, targets,
  matchesBuildGenerator, targetScreen, withTargetReader, type BuildRecord, type Check, type Evidence, type Target, type TargetInspection} from './target-state';

type Auth = {id: string; works: string[] | null};
type Platform = {
  ctx: any;
  env: {NEXT_TARGET?: NextBinding};
  get(type: string, key: string): any;
  put(type: string, value: any, key?: string): void;
  work(owner: string, key: string, scope?: string[] | null): any;
  device(request: Request): Promise<string>;
  budget: {checkStorage(owner: string, bytes: number): void;
    reserve(owner: string, key: string, credits: number, kind: string): unknown;
    settle(key: string, credits: number): void;};
};
type Binding = {key: string; source: string; pins: string};
type PublishAction = 'install' | 'update' | 'rollback';
type PublishTuple = {device_id: string; work_id: string; rev: number; target: Target; transport: Transport; action: PublishAction};
const json = Response.json;
const targetOf = (value: unknown): Target => {
  if (!isTarget(value)) studioError(422, 'UNSUPPORTED', 'Unknown target');
  return value;
};
const revisionOf = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    studioError(400, 'INVALID_REQUEST', 'A positive saved revision is required');
  }
  return value;
};
const tokenOf = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)) {
    studioError(400, 'INVALID_REQUEST', 'An opaque confirmation token is required');
  }
  return value;
};
const ownerOnly = (auth: Auth) => {
  if (auth.works) studioError(403, 'FORBIDDEN', 'Owner confirmation required');
};
const packageChecks = (target: Target): Check[] => [
  {id: 'package_digest', status: 'pass'},
  {id: 'package_abi', status: 'pass'},
  ...(target === 'next-zxa' ? [{id: 'elf_payload', status: 'pass' as const}, {id: 'wasm_payload', status: 'pass' as const}] : [])
];
const hardwareChecks = ['install', 'update', 'offline_restart', 'rollback', 'regression'];

export class TargetRoutes {
  private next: NextTarget;
  constructor(private app: Platform) { this.next = new NextTarget(app.env.NEXT_TARGET); }

  async capabilities() { return {version: 1, targets: [legacyCapability, await this.next.capabilities()]}; }

  private deviceTarget(device: any, target: Target, transport: Transport) {
    const registered = this.app.get('target_device_support', `${device.id}:${target}:${transport}`);
    const paired = transport === 'usb' ? device.transport === 'usb' : device.transport !== 'usb' || device.wifi === true;
    if (paired && device.simulated === false && registered?.owner === device.owner &&
        registered?.firmware && registered.firmware === device.firmware?.version &&
        Number.isSafeInteger(registered.max_bytes) && registered.max_bytes > 0 &&
        Array.isArray(registered.package_abis) && Array.isArray(registered.sdk_abis) &&
        (transport !== 'usb' || typeof registered.port === 'string' && registered.port)) return registered;
    return null;
  }

  deviceCapabilities(device: any) {
    return {version: 1, targets: targets.flatMap(target => (['wifi', 'usb'] as const).map(transport => {
      const supported = this.deviceTarget(device, target, transport);
      return supported ? {target, transport, supported: true, max_bytes: supported.max_bytes}
        : {target, transport, supported: false, reason: 'FIRMWARE_UNSUPPORTED'};
    }))};
  }

  private nativeEvidence(key: string): Evidence | null {
    // This record is reserved for the authenticated hardware bench path; no public route writes it.
    const native = this.app.get('target_native', key);
    if (!native) return null;
    const d = this.app.get('device', native.device_id);
    const evidence = native.evidence;
    if (d?.simulated !== false || !native.firmware || !native.panel || !['wifi', 'usb'].includes(native.transport) ||
        evidence?.level !== 'native_device' || !Array.isArray(evidence.checks) ||
        !hardwareChecks.every(id => evidence.checks.some((check: Check) => check.id === id && check.status === 'pass'))) return null;
    return evidence;
  }

  attach<T extends {id: string; rev: number; spec: any; sdk_migration?: any}>(work: T): T {
    return withTargetReader(work, async (current, target) => {
      const {id, rev} = current;
      const key = recordKey(id, rev, target);
      const build = this.app.get('target_build', key)?.record ?? null;
      const native = this.nativeEvidence(key);
      const local = this.app.get('target_evidence', key)?.evidence;
      const green = target === 'note4-nd4a' ? this.app.ctx.storage.sql.exec(
        "SELECT MAX(CAST(json_extract(data,'$.rev') AS INTEGER)) AS rev FROM records WHERE type='revision_gate' AND json_extract(data,'$.work_id')=? AND json_extract(data,'$.gate_status')='green' AND CAST(json_extract(data,'$.rev') AS INTEGER)<=?",
        id, rev
      ).toArray()[0]?.rev : undefined;
      const migration = target === 'note4-nd4a' && work.sdk_migration?.source_rev + 1 === rev ? work.sdk_migration : null;
      const definition = current.spec?.unified_project?.definition;
      const capability = target === 'next-zxa' ? await this.next.capabilities() : definition ?
        {...legacyCapability, generator_revision: await hashObject(declarationFrameSource(definition))} : legacyCapability;
      return {
        capability,
        build, evidence: native?.digest === build?.artifact.digest && native ? native : local ?? null,
        ...(green == null ? {} : {last_green_rev: green}),
        ...(migration ? {migration: {source_rev: migration.source_rev, from_abi: migration.from_abi,
          to_abi: migration.to_abi, diagnostics_digest: migration.diagnostics_digest}} : {}),
        ...(green != null && green < rev ? {rollback: {source_rev: green, requires_approval: true as const}} : {}),
      };
    });
  }

  private saved(work: any, rev: number) {
    if (work.rev === rev) return work;
    const saved = this.app.get('revision', work.id + ':' + rev);
    if (!saved || saved.owner !== work.owner || saved.work_id !== work.id || saved.rev !== rev) {
      studioError(404, 'NOT_FOUND', 'Saved revision not found');
    }
    return this.attach({...saved, id: work.id});
  }

  private blob(id: string): ArrayBuffer {
    const data: ArrayBuffer | Uint8Array = this.app.ctx.storage.sql.exec('SELECT data FROM blobs WHERE id=?', id).one().data;
    return data instanceof ArrayBuffer ? data : Uint8Array.from(data).buffer;
  }

  async artifact(request: Request, id: string, principal: () => Promise<Auth>) {
    const record = this.app.get('target_artifact', id);
    if (!record) studioError(404, 'NOT_FOUND', 'Build artifact not found');
    const deviceId = await this.app.device(request).catch(() => null);
    if (deviceId) {
      const command = this.app.get('target_publish', new URL(request.url).searchParams.get('publish_id') ?? '');
      const device = this.app.get('device', deviceId);
      if (!command || command.device_id !== deviceId || record.owner !== device?.owner ||
          command.owner !== record.owner || command.build.build_id !== id ||
          !['queued', 'transferring', 'written'].includes(command.stage)) {
        studioError(403, 'FORBIDDEN', 'Artifact is not assigned to this device');
      }
    } else {
      const auth = await principal();
      this.app.work(auth.id, record.work_id, auth.works);
      if (auth.works && record.owner_only) studioError(403, 'FORBIDDEN', 'Artifact requires owner access');
    }
    const bytes = this.blob(id);
    if (bytes.byteLength !== record.byte_length || await digest(bytes) !== record.digest) {
      studioError(409, 'BUILD_STALE', 'Artifact digest changed');
    }
    return deviceArtifact(request, bytes);
  }

  async workRoute(request: Request, url: URL, path: string[], work: any, auth: Auth, body: () => Promise<any>) {
    const target = targetOf(path[4]), action = path.slice(5).join('/');
    const method = request.method;
    if (method === 'GET' && !action) {
      const rev = revisionOf(Number(url.searchParams.get('rev')));
      return json(await inspectTargetState(this.saved(work, rev), target));
    }
    if (method !== 'POST' || !['build/preflight', 'build', 'preview'].includes(action)) {
      studioError(404, 'NOT_FOUND', 'Unknown target route');
    }
    const input = await body();
    const rev = revisionOf(input?.rev);
    if (action === 'preview') return this.preview(this.saved(work, rev), target, input.build_id, auth);
    const current = this.app.work(auth.id, work.id, auth.works);
    const snapshot = await inspectTargetState(current, target);
    if (rev !== current.rev) studioError(409, 'REVISION_CONFLICT', 'The work changed', {current_rev: current.rev, snapshot});
    if (current.archived) studioError(409, 'PREFLIGHT_BLOCKED', 'Archived works cannot build', {snapshot});
    const eligible = targetEligible(current, target) && snapshot.capability.supported;
    const checks: Check[] = [{id: 'target_available', status: eligible ? 'pass' : 'not_checked'}];
    const confirmation = new StudioConfirm(this.app.ctx.storage.sql);
    const key = recordKey(work.id, rev, target);
    const binding: Binding = {key, source: await hashObject(current.spec), pins: canonical(snapshot.capability)};
    if (action === 'build/preflight') {
      if (auth.works || !eligible) return json({...snapshot, checks});
      if (this.app.work(auth.id, work.id).rev !== rev) {
        studioError(409, 'REVISION_CONFLICT', 'The work changed', {current_rev: this.app.work(auth.id, work.id).rev, snapshot});
      }
      const {token, expires_at} = confirmation.issue(auth.id, 'target-build', binding);
      return json({...snapshot, checks, build_token: token, expires_at});
    }
    ownerOnly(auth);
    const token = tokenOf(input.build_token);
    const validate = (consume: boolean) => {
      const issued = confirmation.take<Binding>(auth.id, 'target-build', token, 'BUILD', consume);
      if (canonical(issued) !== canonical(binding)) studioError(409, 'BUILD_STALE', 'Build preflight no longer matches', {snapshot});
    };
    try { validate(false); } catch (error) { throw Object.assign(error as Error, {snapshot}); }
    if (!eligible) studioError(409, 'PREFLIGHT_BLOCKED', 'Target unavailable', {snapshot, checks});
    let record = snapshot.build, bytes: Uint8Array<ArrayBufferLike> | undefined;
    let charge: string | undefined;
    try {
      if (!record) {
        const build_id = 'bt_' + crypto.randomUUID();
        this.app.budget.reserve(auth.id, build_id, LIMITS.build_cost, 'build');
        charge = build_id;
        let payload: Pick<BuildRecord['artifact'], 'digest' | 'package_abi' | 'sdk_abi' | 'payloads'>;
        if (target === 'note4-nd4a') {
          const definition = current.spec.unified_project?.definition;
          const spec = definition ?
            {...current.spec, js: {...current.spec.js, refresh: 'gray', source: declarationFrameSource(definition)}} : current.spec;
          const compiled = compile(spec, build_id);
          bytes = compiled.bytes;
          const manifest = compiled.manifest;
          const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          if (header.getUint32(0) !== 0x4e443441 || header.getUint32(4, true) + header.getUint32(8, true) + 12 !== bytes.length) {
            studioError(422, 'UNSUPPORTED', 'Invalid ND4A container', {snapshot});
          }
          payload = {digest: await digest(Uint8Array.from(bytes)), package_abi: manifest.abi, sdk_abi: manifest.sdk_abi};
        } else {
          const result = await this.next.build({work_id: work.id, rev, target}, current.spec.unified_project.definition,
            binding.source, snapshot.capability.generator_revision!);
          ({bytes, ...payload} = result);
          if (canonical(await this.next.capabilities()) !== binding.pins) {
            studioError(409, 'BUILD_STALE', 'Build toolchain pins changed', {snapshot});
          }
        }
        record = {work_id: work.id, rev, target, build_id, sdk_version: snapshot.capability.sdk_version,
          toolchain: snapshot.capability.toolchain ?? {}, source_digest: binding.source, built_at: Date.now(),
          ...(snapshot.capability.generator_revision ? {generator_revision: snapshot.capability.generator_revision} : {}),
          artifact: {...payload, format: target === 'note4-nd4a' ? 'nd4a' : 'zxa', byte_length: bytes.length,
            artifact_url: '/api/builds/' + build_id + '/artifact'}};
      }
      const built = record;
      const created = this.app.ctx.storage.transactionSync(() => {
        const latest = this.app.work(auth.id, work.id);
        if (latest.rev !== rev || latest.archived) studioError(409, 'BUILD_STALE', 'The work changed during build', {current_rev: latest.rev, snapshot});
        validate(true);
        const existing = this.app.get('target_build', key)?.record;
        if (existing && matchesBuildGenerator(existing, snapshot.capability)) return false;
        if (!bytes) studioError(409, 'BUILD_STALE', 'Saved build is unavailable', {snapshot});
        this.app.budget.checkStorage(auth.id, bytes.length + 4096);
        this.app.ctx.storage.sql.exec('INSERT INTO blobs VALUES(?,?)', built.build_id, bytes);
        this.app.put('target_artifact', {id: built.build_id, owner: auth.id, work_id: work.id, rev, target,
          byte_length: built.artifact.byte_length, digest: built.artifact.digest, built_at: built.built_at,
          owner_only: !!(current.spec.js?.secret || current.spec.js?.relay_url)});
        this.app.put('target_build', {id: key, owner: auth.id, record: built});
        if (existing) this.app.ctx.storage.sql.exec("DELETE FROM records WHERE type='target_native' AND id=?", key);
        this.persistEvidence(auth.id, built, 'static', packageChecks(target));
        this.app.budget.settle(built.build_id, LIMITS.build_cost);
        return true;
      });
      return json(await inspectTargetState(current, target), {status: created ? 201 : 200});
    } finally {
      if (charge) this.app.budget.settle(charge, 0);
    }
  }

  private persistEvidence(owner: string, build: BuildRecord, level: Exclude<Evidence['level'], 'native_device'>, checks: Check[]) {
    const {work_id, rev, target, artifact} = build;
    const id = recordKey(work_id, rev, target);
    const evidence: Evidence = {rev, target, digest: artifact.digest, level, checks, recorded_at: Date.now()};
    this.app.put('target_evidence', {id, owner, work_id, evidence});
    return evidence;
  }

  private async preview(work: any, target: Target, buildId: unknown, auth: Auth) {
    const snapshot = await inspectTargetState(work, target), build = snapshot.build;
    if (buildId !== undefined && buildId !== build?.build_id) studioError(409, 'PREVIEW_STALE', 'The selected build changed', {snapshot});
    const unsupported = (reason: string) => json({...snapshot, preview: {status: 'unsupported', reason}});
    if (!targetEligible(work, target)) return unsupported('WORK_TARGET_UNAVAILABLE');
    if (!build) return unsupported(snapshot.reason === 'BUILD_STALE' ? 'BUILD_STALE' : 'NO_BUILD');
    if (auth.works && this.app.get('target_artifact', build.build_id)?.owner_only) {
      studioError(403, 'FORBIDDEN', 'Preview requires owner access');
    }
    const bytes = this.blob(build.build_id);
    if (bytes.byteLength !== build.artifact.byte_length || await digest(bytes) !== build.artifact.digest) {
      return unsupported('REPLAY_FAILED');
    }
    let image: string, executed: Check[], level: 'simulated' | 'browser_wasm';
    if (target === 'next-zxa') {
      const replay = await this.next.replay(bytes, build.artifact.digest, build.artifact.payloads!.wasm_sha256);
      if (replay.reason) return unsupported(replay.reason);
      image = grayscalePng(snapshot.screen.width, snapshot.screen.height, replay.pixels!);
      executed = replay.checks!;
      level = 'browser_wasm';
    } else {
      try { ({image, checks: executed} = await note4TargetFrame(bytes, work.spec.unified_project?.definition)); }
      catch { return unsupported('REPLAY_FAILED'); }
      level = 'simulated';
    }
    const cases = work.spec.unified_project?.profile === 'daily-counter/v1'
      ? dailyCounterChecks.map(id => executed.find(check => check.id === id) ?? {id, status: 'not_checked' as const})
      : executed;
    const checks: Check[] = [...packageChecks(target), {id: 'preview_frame', status: 'pass'}, ...cases];
    if (this.app.get('target_build', recordKey(work.id, work.rev, target))?.record.build_id !== build.build_id) {
      studioError(409, 'PREVIEW_STALE', 'The build changed during replay');
    }
    const evidence: Evidence = auth.works
      ? {target, rev: work.rev, level, digest: build.artifact.digest, recorded_at: Date.now(), checks}
      : this.persistEvidence(auth.id, build, level, checks);
    const blocked = executed.some(c => c.status === 'fail') || incompleteReplay(work, evidence);
    return json({...snapshot, reason: blocked ? 'CHECKS_BLOCKED' : 'NO_NATIVE_EVIDENCE', deliverable: false, evidence, preview: {status: 'ready', image, artifact_url: build.artifact.artifact_url,
      renderer: target === 'next-zxa' ? 'next_browser_wasm' : 'note4_vm'}});
  }

  async importRoute(request: Request, url: URL, path: string[], auth: Auth, body: () => Promise<any>) {
    ownerOnly(auth);
    if (request.method === 'GET' && path.length === 4 && path[3] === 'artifact') {
      const record = this.app.get('target_import', path[2]);
      if (!record || record.owner !== auth.id) studioError(404, 'NOT_FOUND', 'Package import not found');
      const bytes = Uint8Array.from(atob(record.bytes), c => c.charCodeAt(0));
      if (await digest(bytes) !== record.digest) studioError(409, 'IMPORT_STALE', 'Imported package digest changed');
      return deviceArtifact(request, bytes.buffer);
    }
    const confirmation = new StudioConfirm(this.app.ctx.storage.sql);
    if (request.method === 'POST' && path.length === 3 && path[2] === 'preview') {
      if (targetOf(url.searchParams.get('target')) !== 'next-zxa') studioError(422, 'UNSUPPORTED', 'Use the legacy import route for ND4A');
      const bytes = await boundedBody(request, MAX_ZXA_BYTES);
      if (!bytes?.length) studioError(400, 'INVALID_REQUEST', 'A bounded raw ZXA package is required');
      const verified = await this.next.verify(bytes);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const {token, expires_at} = confirmation.issue(auth.id, 'zxa-import', {target: 'next-zxa', ...verified, bytes: btoa(binary)});
      return json({work_id: null, rev: null, target: 'next-zxa', screen: targetScreen('next-zxa'), evidence: null,
        digest: verified.digest, package_abi: verified.package_abi, preview_token: token, expires_at, checks: packageChecks('next-zxa')});
    }
    if (request.method === 'POST' && path.length === 2) {
      const input = await body();
      if (!input || typeof input !== 'object' || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'target')) {
        studioError(400, 'INVALID_REQUEST', 'Expected target and preview_token only');
      }
      const target = targetOf(input.target), token = tokenOf(input.preview_token);
      const imported = this.app.ctx.storage.transactionSync(() => {
        const pending = confirmation.take<any>(auth.id, 'zxa-import', token, 'IMPORT');
        if (target !== pending.target) studioError(409, 'IMPORT_STALE', 'Preview target changed');
        const import_id = crypto.randomUUID();
        this.app.budget.checkStorage(auth.id, pending.bytes.length + 2048);
        this.app.put('target_import', {...pending, id: import_id, owner: auth.id});
        return {import_id, digest: pending.digest, package_abi: pending.package_abi};
      });
      return json({...imported, work_id: null, rev: null, target, screen: targetScreen(target), evidence: null,
        artifact_url: '/api/target-imports/' + imported.import_id + '/artifact'}, {status: 201});
    }
    studioError(404, 'NOT_FOUND', 'Unknown import route');
  }

  async publishRoute(request: Request, path: string[], auth: Auth, body: () => Promise<any>) {
    ownerOnly(auth);
    const device = this.app.get('device', path[2]);
    if (!device || device.owner !== auth.id) studioError(404, 'NOT_FOUND', 'Device not found');
    const publicRecord = ({id, owner, request_id, tuple, ...record}: any) => record;
    if (request.method === 'GET' && path.length === 5) {
      const publish = this.app.get('target_publish', path[4]);
      if (!publish || publish.owner !== auth.id || publish.device_id !== device.id) studioError(404, 'NOT_FOUND', 'Target publish not found');
      return json(publicRecord(publish));
    }
    if (request.method !== 'POST' || (path.length !== 4 && !(path.length === 5 && path[4] === 'preflight'))) {
      studioError(404, 'NOT_FOUND', 'Target publish not found');
    }
    const input = await body();
    const action = input?.action;
    if (!['install', 'update', 'rollback'].includes(action)) studioError(400, 'INVALID_REQUEST', 'Invalid publish action');
    const target = targetOf(input.target), rev = revisionOf(input.rev), transport = transportOf(input.transport);
    const tuple: PublishTuple = {device_id: device.id, work_id: workId(input.work_id), target, rev, transport, action};
    const preflighting = path[4] === 'preflight';
    const request_id = preflighting ? null : requestId(input.request_id);
    const requestKey = auth.id + ':' + request_id;
    const lookup = () => {
      if (!request_id) return null;
      const prior = this.app.get('target_publish_request', requestKey);
      if (!prior) return null;
      if (canonical(prior.tuple) !== canonical(tuple)) studioError(409, 'IDEMPOTENCY_CONFLICT', 'Publish request ID already used');
      return this.app.get('target_publish', prior.publish_id);
    };
    const replay = lookup();
    if (replay) return json(publicRecord(replay));
    const work = this.app.work(auth.id, tuple.work_id);
    if (action !== 'rollback' && work.rev !== rev) studioError(409, 'REVISION_CONFLICT', 'The work changed',
      {current_rev: work.rev, snapshot: await inspectTargetState(work, target)});
    const saved = this.saved(work, rev);
    const snapshot: TargetInspection = await inspectTargetState(saved, target);
    const build = snapshot.build, artifact = build?.artifact;
    const definition = saved.spec?.unified_project?.definition;
    const schema = definition ? await hashObject({
      id: definition.id, stateSchema: definition.stateSchema,
      params: Object.fromEntries(Object.entries(definition.params).map(([key, value]: [string, any]) =>
        [key, {type: value.type, min: value.min, max: value.max}]))
    }) : null;
    const headKey = `${device.id}:${work.id}:${target}:${transport}`;
    const deviceState = () => ({
      currentDevice: this.app.get('device', device.id),
      head: this.app.get('target_device_head', headKey),
      activation: build ? this.app.get('target_activation', headKey + ':' + build.build_id) : null,
    });
    const assess = ({currentDevice, head, activation}: ReturnType<typeof deviceState>) => {
      const supported = currentDevice?.owner === auth.id ? this.deviceTarget(currentDevice, target, transport) : null;
      const headMatches = !head || head.owner === auth.id;
      const compatibility = !!(headMatches && supported && artifact && artifact.byte_length <= supported.max_bytes &&
        supported.package_abis.includes(artifact.package_abi) &&
        (artifact.sdk_abi === undefined || supported.sdk_abis.includes(artifact.sdk_abi)));
      const previous = (action === 'rollback' ? activation?.owner === auth.id && activation.digest === artifact?.digest && !!head
        : action === 'update' ? !!head : !head);
      const state = !head || !!(schema && head.schema_digest === schema);
      const checks: Check[] = [
        {id: 'native_evidence', status: snapshot.deliverable ? 'pass' : 'not_checked'},
        {id: 'device_target_transport', status: supported ? 'pass' : 'not_checked', ...(!supported ? {code: 'FIRMWARE_UNSUPPORTED'} : {})},
        {id: 'package_compatibility', status: compatibility ? 'pass' : 'not_checked'},
        {id: 'activation_history', status: previous ? 'pass' : 'not_checked'},
        {id: 'state_compatibility', status: state ? 'pass' : 'not_checked'},
      ];
      return {checks, ok: !work.archived && checks.every(check => check.status === 'pass'),
        binding: canonical({tuple, build_id: build?.build_id, artifact: artifact?.digest, schema, head, supported})};
    };
    const assessed = assess(deviceState());
    const preflight = {...snapshot, ok: assessed.ok, device_id: device.id, transport, action, checks: assessed.checks};
    const confirmation = new StudioConfirm(this.app.ctx.storage.sql);
    if (!assessed.ok) {
      if (preflighting) return json(preflight);
      const token = tokenOf(input.publish_token);
      let previouslyIssued = false;
      try {
        confirmation.take(auth.id, 'target-publish', token, 'PUBLISH', false);
        previouslyIssued = true;
      } catch (error) {
        if ((error as {code?: string}).code !== 'PUBLISH_STALE') throw Object.assign(error as Error, {snapshot, preflight});
      }
      if (previouslyIssued) studioError(409, 'PUBLISH_STALE', 'The approved device or artifact is no longer eligible', {snapshot, preflight});
      studioError(409, 'PREFLIGHT_BLOCKED', 'No compatible V4 physical publish path', {snapshot, preflight});
    }
    if (preflighting) {
      const {token, expires_at} = confirmation.issue(auth.id, 'target-publish', assessed.binding);
      return json({...preflight, publish_token: token, expires_at});
    }
    const publish_token = tokenOf(input.publish_token);
    try {
      const result = this.app.ctx.storage.transactionSync(() => {
        const prior = lookup();
        if (prior) return {record: prior, status: 200};
        const bound = confirmation.take<string>(auth.id, 'target-publish', publish_token, 'PUBLISH');
        const latest = this.app.work(auth.id, work.id);
        if (bound !== assess(deviceState()).binding || latest.archived || action !== 'rollback' && latest.rev !== rev ||
            canonical(this.nativeEvidence(recordKey(work.id, rev, target))) !== canonical(snapshot.evidence)) {
          studioError(409, 'PUBLISH_STALE', 'The device head or reviewed artifact changed');
        }
        const publish_id = crypto.randomUUID(), command_id = crypto.randomUUID();
        const record = {...tuple, id: publish_id, owner: auth.id, request_id, tuple, screen: snapshot.screen,
          evidence: snapshot.evidence, build, publish_id, command_id, stage: 'queued', updated_at: Date.now()};
        this.app.put('target_publish', record);
        this.app.put('target_publish_request', {id: requestKey, owner: auth.id, tuple, publish_id});
        return {record, status: 201};
      });
      return json(publicRecord(result.record), {status: result.status});
    } catch (error) {
      throw Object.assign(error as Error, {snapshot, preflight});
    }
  }
}
