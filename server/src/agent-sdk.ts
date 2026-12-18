import registry from '../../web/note4-sdk.json';
import {parse} from 'acorn';
import {simple} from 'acorn-walk';
import {publicAdapter, type PublicAdapter} from '../../web/public-adapters.js';
import {bundleProject} from '../../shared/unified-app/virtual-project.mjs';
import type {AgentProjectSdk, AgentSdkMigration, AgentWiki} from './agent-state';
import {assertSdkSource} from './sdk-check';

export function agentProjectSdk(spec: any): AgentProjectSdk | undefined {
  if (spec.kind !== 'js' || !spec.js) return;
  const source_abi = spec.js.sdk_abi ?? registry.legacyAbi;
  const version = (registry as {version?: string}).version;
  return {source_abi, abi: source_abi, current_abi: registry.abi, ...(version ? {registry_version: version, version} : {})};
}

export function validateAgentSdkWrite(previous: any, next: any) {
  if (previous.unified_project !== undefined || next.unified_project !== undefined) {
    throw Object.assign(Error('Unified project changes must update the shared model via Studio; generated target source is read-only.'), {code: 'UNIFIED_MODEL_REQUIRED'});
  }
  const from = agentProjectSdk(previous), to = agentProjectSdk(next);
  if (!to) return;
  if (from && from.source_abi !== to.source_abi) {
    throw Object.assign(Error('Changing SDK ABI requires an explicitly approved Studio SDK migration.'), {code: 'SDK_MIGRATION_REQUIRED'});
  }
  if (previous.js?.source === next.js.source && previous.js?.files === next.js.files) return;
  assertSdkSource(bundleProject(next.js).source, to.source_abi);
}

const digest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const namespacedApi = (value: unknown): value is string => typeof value === 'string' &&
  /^[A-Za-z_$][\w$]{0,63}\.[A-Za-z_$][\w$]{0,63}$/.test(value);
const validPath = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_./-]{1,100}$/.test(value);

export function wikiSdkLineage(data: any): AgentWiki['lineage'] {
  if (!data || !['source', 'nd4a', 'project'].includes(data.kind) || !digest(data.digest)) return;
  const lineage: NonNullable<AgentWiki['lineage']> = {kind: data.kind, digest: data.digest};
  if (typeof data.artifactId === 'string' && /^[a-z0-9]{8}$/.test(data.artifactId)) lineage.artifactId = data.artifactId;
  if (positive(data.source_abi)) lineage.source_abi = data.source_abi;
  if (digest(data.lineageId) && digest(data.rootId) && (data.generation === 0 || positive(data.generation))) {
    Object.assign(lineage, {lineageId: data.lineageId, rootId: data.rootId, generation: data.generation});
    if (digest(data.parentId)) lineage.parentId = data.parentId;
    if (Array.isArray(data.ancestorIds)) lineage.ancestorIds = data.ancestorIds.filter(digest).slice(-5);
  }
  return lineage;
}

export function wikiSdkMigration(data: any): AgentWiki['sdk_migration'] {
  if (!data || !positive(data.source_rev) || !positive(data.from_abi) || !positive(data.to_abi) || !digest(data.diagnostics_digest)) return;
  const {source_rev, from_abi, to_abi, diagnostics_digest} = data;
  const applied_fixes = Array.isArray(data.applied_fixes) ? data.applied_fixes.slice(0, 12).flatMap((item: any) =>
    validPath(item?.path) && namespacedApi(item.api) && namespacedApi(item.replacement)
      ? [{path: item.path, line: positive(item.line) ? item.line : undefined, api: item.api, replacement: item.replacement}]
      : []) : [];
  return {source_rev, from_abi, to_abi, diagnostics_digest, applied_fixes};
}

export function wikiSdkAdapters(js: any): AgentWiki['adapters'] {
  if (js.conn_mode !== 'public') return;
  type RegistryAdapter = PublicAdapter & {kind?: 'public' | 'custom'; permission?: string; freshMs?: number; maxAgeMs?: number};
  const matches = new Map<string, RegistryAdapter>();
  try {
    simple(parse(bundleProject(js).source, {ecmaVersion: 5}), {
      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression' || node.callee.computed ||
            node.callee.object.type !== 'Identifier' || node.callee.object.name !== 'net' ||
            node.callee.property.type !== 'Identifier' || node.callee.property.name !== 'request' ||
            node.arguments[0]?.type !== 'ObjectExpression') return;
        const request = new Map<string, string>();
        for (const prop of node.arguments[0].properties) {
          if (prop.type !== 'Property' || prop.kind !== 'init') return;
          const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? prop.key.value : null;
          if (typeof key !== 'string') return;
          if (!['url', 'method', 'headers', 'body'].includes(key)) continue;
          if (prop.value.type !== 'Literal' || typeof prop.value.value !== 'string') return;
          request.set(key, prop.value.value);
        }
        const url = request.get('url');
        if (!url) return;
        const adapter = publicAdapter({url, method: (request.get('method') ?? 'GET').toUpperCase(),
          headers: request.get('headers'), body: request.get('body')});
        if (adapter && matches.size < 8) matches.set(adapter.id, adapter);
      },
    });
  } catch { return; }
  return [...matches.values()].sort((a, b) => a.id.localeCompare(b.id)).flatMap(adapter =>
    adapter.permission && adapter.permission !== 'browser-anonymous-read' ? [] : [{
      id: adapter.id, kind: adapter.kind, permission: 'browser-anonymous-read', method: adapter.method,
      response: Object.fromEntries(Object.entries(adapter.response).slice(0, 12)), max_bytes: adapter.maxBytes,
      min_interval_ms: adapter.minIntervalMs, fresh_ms: adapter.freshMs, max_age_ms: adapter.maxAgeMs,
    }]);
}

type MigrationWork = {id: string; rev: number; spec: any};
type SdkMigrationInspection = Omit<AgentSdkMigration, 'target'> & {fix_hints: unknown[]};
export type InspectSdkMigration = (work: MigrationWork, toAbi: number) => Promise<SdkMigrationInspection>;

export async function previewAgentSdkMigration(work: MigrationWork, toAbi: number,
    inspectSdkMigration?: InspectSdkMigration): Promise<AgentSdkMigration> {
  const sdk = agentProjectSdk(work.spec);
  if (!sdk || toAbi !== sdk.current_abi) throw Error('SDK migration preview must target the current NOTE4 ABI on a JS work');
  const target = {work_id: work.id, revision: work.rev};
  const fallback: AgentSdkMigration = {target, source_rev: work.rev, from_abi: sdk.source_abi, to_abi: toAbi,
    status: 'guidance', requires_approval: true, files: [], compatibility: [], evidence: 'verification_unavailable'};
  if (!inspectSdkMigration) return fallback;
  const result = await inspectSdkMigration(work, toAbi);
  if (result.source_rev !== work.rev || result.from_abi !== sdk.source_abi || result.to_abi !== toAbi) {
    throw Error('SDK migration evidence targets another revision or ABI');
  }
  const files = result.files.filter(({path}) => validPath(path)).slice(0, 12)
    .map(({path, line}) => ({path, line: positive(line) ? line : undefined}));
  const compatibility = result.compatibility.filter(({path, api}) => validPath(path) && namespacedApi(api)).slice(0, 8)
    .map(({path, line, api, replacement}) => ({path, line: positive(line) ? line : undefined, api,
      replacement: namespacedApi(replacement) ? replacement : undefined}));
  return {...fallback, status: result.status, evidence: result.evidence, files, compatibility};
}
