import type {AgentTarget, AgentTargetEvidence, AgentTargetKey, AgentTargetState, AgentWiki} from './agent-state';
import {agentProjectSdk, wikiSdkMigration} from './agent-sdk';

type TargetWork = {id: string; rev: number; spec: any; last_green_rev?: number; sdk_migration?: unknown};
type TargetInspection = AgentTargetKey & Partial<Pick<AgentTargetState, 'capability' | 'semantic_state' | 'last_green_rev' | 'migration' | 'rollback'>> & {
  build?: (AgentTargetKey & {artifact: {digest: string; format: 'nd4a' | 'zxa'}}) | null;
  evidence?: AgentTargetEvidence | null;
  reason?: string;
};
export type InspectTargetState = (work: Pick<TargetWork, 'id' | 'rev' | 'spec'>, target: AgentTarget) => Promise<TargetInspection | undefined>;

const revision = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value);
export const targetCheckId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(value) && value.length <= 40;
const sameKey = (value: AgentTargetKey | undefined | null, key: AgentTargetKey) =>
  value?.work_id === key.work_id && value.rev === key.rev && value.target === key.target;

function targetEvidence(inspected: TargetInspection, key: AgentTargetKey): AgentTargetEvidence | undefined {
  const {build, evidence} = inspected;
  if (!sameKey(build, key) || build?.artifact?.format !== (key.target === 'note4-nd4a' ? 'nd4a' : 'zxa') ||
      evidence?.target !== key.target || evidence.rev !== key.rev || !digest(evidence.digest) ||
      evidence.digest !== build.artifact.digest || !revision(evidence.recorded_at, Number.MAX_SAFE_INTEGER) ||
      !['static', 'simulated', 'browser_wasm', 'native_device'].includes(evidence.level) ||
      !Array.isArray(evidence.checks) || evidence.checks.length > 32) return;
  const checks: AgentTargetEvidence['checks'] = [];
  const ids = new Set<string>();
  for (const check of evidence.checks) {
    if (!targetCheckId(check?.id) || ids.has(check.id) || !['pass', 'fail', 'not_checked'].includes(check.status)) return;
    ids.add(check.id);
    checks.push({id: check.id, status: check.status, ...(identifier(check.code) ? {code: check.code} : {})});
  }
  return {target: key.target, rev: key.rev, level: evidence.level, checks, digest: evidence.digest, recorded_at: evidence.recorded_at};
}

export function agentTargetKey(work: Pick<TargetWork, 'id' | 'rev'>, target: AgentTarget): AgentTargetKey {
  return {work_id: work.id, rev: work.rev, target};
}

export async function inspectAgentTargets(work: TargetWork, inspect?: InspectTargetState): Promise<AgentWiki['targets']> {
  if (typeof work.id !== 'string' || !revision(work.rev, Number.MAX_SAFE_INTEGER)) return;
  const targets = {} as NonNullable<AgentWiki['targets']>;
  const sdk = agentProjectSdk(work.spec);
  for (const target of ['note4-nd4a', 'next-zxa'] as const) {
    const key = agentTargetKey(work, target);
    const result: AgentTargetState = {...key, verification: 'verification_unavailable'};
    if (target === 'note4-nd4a' && sdk) {
      if (revision(work.last_green_rev, work.rev)) {
        result.last_green_rev = work.last_green_rev;
        if (work.last_green_rev < work.rev) result.rollback = {source_rev: work.last_green_rev, requires_approval: true};
      }
      const migration = wikiSdkMigration(work.sdk_migration);
      if (migration?.to_abi === sdk.source_abi && revision(migration.source_rev, work.rev - 1)) {
        const {source_rev, from_abi, to_abi, diagnostics_digest} = migration;
        result.migration = {source_rev, from_abi, to_abi, diagnostics_digest};
      }
    }
    const inspected = await inspect?.({id: work.id, rev: work.rev, spec: work.spec}, target).catch(() => undefined);
    if (inspected && sameKey(inspected, key)) {
      result.verification = 'reported';
      const capability = inspected.capability;
      if (capability?.target === target && typeof capability.supported === 'boolean' &&
          typeof capability.sdk_version === 'string' && /^[a-zA-Z0-9_.-]{1,32}$/.test(capability.sdk_version)) {
        const reason = capability.reason;
        result.capability = {target, supported: capability.supported, sdk_version: capability.sdk_version,
          ...((reason === 'TOOLCHAIN_UNAVAILABLE' || reason === 'TOOLCHAIN_MISMATCH' || reason === 'TARGET_DISABLED') ? {reason} : {})};
      }
      if (inspected.reason === 'WORK_TARGET_UNAVAILABLE' || (target === 'next-zxa' && !work.spec.unified_project)) {
        targets[target] = result;
        continue;
      }
      result.evidence = targetEvidence(inspected, key);
      if (result.evidence && inspected.reason === 'CHECKS_BLOCKED') result.checks_blocked = true;
      const semantic = inspected.semantic_state;
      if (work.spec.unified_project && semantic && revision(semantic.schema_version, Number.MAX_SAFE_INTEGER) && digest(semantic.digest)) {
        result.semantic_state = {schema_version: semantic.schema_version, digest: semantic.digest};
      }
      if (revision(inspected.last_green_rev, work.rev)) result.last_green_rev = inspected.last_green_rev;
      if (inspected.rollback?.requires_approval === true && revision(inspected.rollback.source_rev, work.rev - 1)) {
        result.rollback = {source_rev: inspected.rollback.source_rev, requires_approval: true};
      }
      const migration = wikiSdkMigration(inspected.migration);
      if (migration && revision(migration.source_rev, work.rev - 1)) {
        const {source_rev, from_abi, to_abi, diagnostics_digest} = migration;
        result.migration = {source_rev, from_abi, to_abi, diagnostics_digest};
      }
    }
    targets[target] = result;
  }
  return targets;
}
