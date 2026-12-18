import sdk from '../../web/note4-sdk.json';
import {digest} from './ota';

export type Target = 'note4-nd4a' | 'next-zxa';
export type TargetKey = {work_id: string; rev: number; target: Target};
export type Check = {id: string; status: 'pass' | 'fail' | 'not_checked'; code?: string; message?: string};
export const dailyCounterChecks = ['daily-counter.cold-start', 'daily-counter.increment', 'daily-counter.undo',
  'daily-counter.readable-content', 'daily-counter.visible-count-change'] as const;
export function incompleteReplay(work: {spec: any}, evidence: Evidence) {
  return work.spec?.unified_project?.profile === 'daily-counter/v1' &&
    (evidence.level === 'browser_wasm' || evidence.level === 'simulated') &&
    dailyCounterChecks.some(id => !evidence.checks.some(check => check.id === id && check.status === 'pass'));
}
export type Evidence = {
  target: Target; rev: number; level: 'static' | 'simulated' | 'browser_wasm' | 'native_device';
  checks: Check[]; digest: string; recorded_at: number;
};
export type BuildRecord = TargetKey & {
  build_id: string; sdk_version: string; toolchain: Record<string, string>; source_digest: string;
  generator_revision?: string;
  artifact: {
    format: 'nd4a' | 'zxa'; digest: string; byte_length: number; artifact_url: string;
    package_abi: number | 'note-app-4'; sdk_abi?: number; payloads?: {elf_sha256: string; wasm_sha256: string};
  };
  built_at: number;
};
export type TargetCapability = {
  target: Target; supported: boolean; sdk_version: string; toolchain?: Record<string, string>;
  generator_revision?: string;
  reason?: 'TOOLCHAIN_UNAVAILABLE' | 'TOOLCHAIN_MISMATCH' | 'TARGET_DISABLED';
};
type Migration = {source_rev: number; from_abi: number; to_abi: number; diagnostics_digest: string};
type Observation = {
  capability: TargetCapability; build: BuildRecord | null; evidence: Evidence | null;
  last_green_rev?: number; migration?: Migration; rollback?: {source_rev: number; requires_approval: true};
};
export type TargetInspection = TargetKey & Observation & {
  screen: ReturnType<typeof targetScreen>; deliverable: boolean;
  reason?: 'WORK_TARGET_UNAVAILABLE' | 'BUILD_STALE' | 'NO_BUILD' | 'NO_NATIVE_EVIDENCE' | 'CHECKS_BLOCKED';
  semantic_state?: {schema_version: number; digest: string};
};
type Work = {id: string; rev: number; spec: any};
export const targets = ['note4-nd4a', 'next-zxa'] as const;
export function matchesBuildGenerator(build: BuildRecord, capability: TargetCapability) {
  return (build.target !== 'next-zxa' || !!capability.generator_revision) &&
    build.generator_revision === capability.generator_revision;
}
export const isTarget = (value: unknown): value is Target => targets.some(target => target === value);
export const nextPins = {
  esp_idf: '5.5.6', xtensa_gnu: 'esp-14.2.0_20260121', elf_loader: '2.1.0', emscripten: '4.0.15'
};
export const legacyCapability: TargetCapability = {
  target: 'note4-nd4a', supported: true, sdk_version: sdk.version, toolchain: {compiler: 'note4-es5/1'}
};
export const nextUnavailable: TargetCapability = {
  target: 'next-zxa', supported: false, sdk_version: '0.5.1', toolchain: nextPins, reason: 'TOOLCHAIN_UNAVAILABLE'
};
export const targetScreen = (target: Target) => target === 'note4-nd4a'
  ? {width: 400, height: 300, grays: 16, pixel_format: 'gray4' as const, stride_bytes: 200}
  : {width: 480, height: 800, grays: 4, pixel_format: 'gray2-msb' as const, stride_bytes: 120};
export const targetEligible = (work: Work, target: Target) =>
  target === 'note4-nd4a' || work.spec?.unified_project?.profile === 'daily-counter/v1';
export const recordKey = (workId: string, rev: number, target: Target) => `${workId}:${rev}:${target}`;

export function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(k => value[k] !== undefined)
    .sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const hashObject = (value: unknown) => digest(new TextEncoder().encode(canonical(value)));

const readContext: unique symbol = Symbol('readTarget');
type Reader = (work: Work, target: Target) => Promise<Observation>;
export function withTargetReader<T extends Work>(work: T, read: Reader): T {
  return Object.defineProperty(work, readContext, {value: read, configurable: true});
}

export async function inspectTargetState(work: Work, target: Target): Promise<TargetInspection> {
  const attached = (work as Work & {[readContext]?: Reader})[readContext];
  const observation = attached
    ? await attached(work, target)
    : {capability: target === 'note4-nd4a' ? legacyCapability : nextUnavailable, build: null, evidence: null};
  const work_id = work.id, rev = work.rev;
  const candidate = observation.build;
  const keyed = candidate?.work_id === work_id && candidate.rev === rev && candidate.target === target ? candidate : null;
  const build = keyed && matchesBuildGenerator(keyed, observation.capability) ? keyed : null;
  const found = observation.evidence;
  const evidence = build && found?.rev === rev && found.target === target && found.digest === build.artifact.digest ? found : null;
  const eligible = targetEligible(work, target);
  const deliverable = !!(eligible && observation.capability.supported && evidence?.level === 'native_device' &&
    evidence.checks.length && evidence.checks.every(check => check.status === 'pass'));
  const project = work.spec?.unified_project;
  return {
    ...observation, work_id, rev, target, screen: targetScreen(target), build, evidence, deliverable,
    ...(!eligible ? {reason: 'WORK_TARGET_UNAVAILABLE' as const}
      : !build ? {reason: keyed ? 'BUILD_STALE' as const : 'NO_BUILD' as const}
      : evidence && (evidence.checks.some(check => check.status === 'fail') || incompleteReplay(work, evidence)) ?
        {reason: 'CHECKS_BLOCKED' as const}
      : !deliverable ? {reason: 'NO_NATIVE_EVIDENCE' as const} : {}),
    ...(project ? {semantic_state: {schema_version: project.version, digest: await hashObject(project)}} : {})
  };
}
