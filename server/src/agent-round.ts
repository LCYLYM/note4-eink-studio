import {projectTree} from '../../shared/unified-app/virtual-project.mjs';
import {modelWork, redactReply, sanitizeMessages, textBytes, toolReceipt} from './context';
import type {AgentWiki} from './agent-state';
import {virtualSymbols, wikiContracts} from './agent-symbols';
import {agentProjectSdk, wikiSdkAdapters, wikiSdkLineage, wikiSdkMigration} from './agent-sdk';
import {inspectAgentTargets, type InspectTargetState} from './agent-targets';

export const estimate = (value: unknown) => Math.ceil(textBytes(value) / 2) + 128;

function fileRole(path: string) {
  if (path === 'project.md') return 'project notes';
  if (path === 'manifest.json') return 'runtime manifest';
  if (path === 'tests/playtest.json') return 'behavior regressions';
  if (path.endsWith('.json')) return 'data';
  if (path.endsWith('.md')) return 'documentation';
  if (/(^|\/)(ui|render)\.js$/.test(path)) return 'rendering and interaction';
  if (/(^|\/)state\.js$/.test(path)) return 'shared state';
  return 'runtime logic';
}

export async function projectWiki(work: any, prior?: AgentWiki, round?: number, priorFiles?: Record<string, string>,
    inspectTargetState?: InspectTargetState): Promise<AgentWiki | undefined> {
  const files = work.spec.js?.files;
  const sdk = agentProjectSdk(work.spec);
  if (!sdk || (!files && !work.lineage && !work.spec.unified_project)) return;
  const targets = await inspectAgentTargets(work, inspectTargetState);
  const lineage = wikiSdkLineage(work.lineage), sdk_migration = wikiSdkMigration(work.sdk_migration);
  const sameSdk = JSON.stringify(prior?.sdk) === JSON.stringify(sdk);
  const sameRevision = prior?.revision === work.rev;
  if (sameSdk && sameRevision && prior?.contracts && prior.last_green_rev === work.last_green_rev &&
      JSON.stringify(prior.lineage) === JSON.stringify(lineage) && JSON.stringify(prior.sdk_migration) === JSON.stringify(sdk_migration)) {
    return JSON.stringify(prior.targets) === JSON.stringify(targets) ? prior : {...prior, targets};
  }
  const tree = files ? projectTree(files) : {files: [{path: 'source', bytes: new TextEncoder().encode(work.spec.js.source).length}]};
  return {
    revision: work.rev,
    purpose: redactReply(work.spec.title).slice(0, 120),
    last_green_rev: work.last_green_rev,
    sdk, lineage, sdk_migration, targets,
    adapters: sameSdk && sameRevision ? prior?.adapters : wikiSdkAdapters(work.spec.js),
    documents: tree.files.filter(file => file.path.endsWith('.md')),
    contracts: sameSdk && sameRevision && prior?.contracts ? prior.contracts : files ? wikiContracts(files) : [],
    files: await Promise.all(tree.files.map(async file => {
      const prev = prior?.files.find(item => item.path === file.path);
      const source = files ? files[file.path] : work.spec.js.source;
      if (sameSdk && prev && priorFiles?.[file.path] === source) return prev;
      const bytes = new TextEncoder().encode(source);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      return {...file, role: fileRole(file.path), hash,
        symbols: file.path.endsWith('.js') ? (sameSdk && prev?.hash === hash ? prev.symbols : undefined) ?? virtualSymbols(source) : undefined,
        last_changed_round: prev?.hash === hash ? prev.last_changed_round : round};
    })),
  };
}

type Summary = {role: string; text: string}[];

const json = (value: string) => {
  try { return JSON.parse(value); } catch { return undefined; }
};

function groups(transcript: any[]) {
  const out: any[][] = [];
  for (const message of sanitizeMessages(transcript)) {
    if (message.role === 'tool') out.at(-1)?.push(message);
    else if (message.role !== 'system') out.push([message]);
  }
  return out;
}

function dedupeReceipts(blocks: any[][]) {
  const seen = new Set<string>();
  const readTools = new Set(['read_file', 'get_work', 'get_template', 'discover_capabilities']);
  let bytes = 0;
  const compact = blocks.map(block => block.slice());
  for (let i = compact.length - 1; i >= 0; i--) {
    const [head, ...results] = compact[i];
    for (let j = results.length - 1; j >= 0; j--) {
      const call = head.tool_calls[j].function;
      const receipt = json(results[j].content);
      if (!readTools.has(call.name) || !receipt || receipt.ok === false || receipt.error) continue;
      const signature = JSON.stringify([call.name, call.arguments, results[j].content]);
      if (seen.has(signature)) {
        const content = JSON.stringify({ok: true, duplicate: true, result: 'Identical result is retained in the later call with the same arguments.'});
        const saved = textBytes(results[j].content) - textBytes(content);
        if (saved > 0) {
          bytes += saved;
          compact[i][j + 1] = {...results[j], content};
        }
      } else seen.add(signature);
    }
  }
  return {messages: compact.flat(), saved: Math.floor(bytes / 2)};
}

function summarize(blocks: any[][], previous: Summary = []): Summary {
  const next = [...previous];
  for (const [head, ...tools] of blocks) {
    const parsed = json(head.content);
    const text = tools.length
      ? tools.map((tool, index) => {
        const result = toolReceipt(json(tool.content));
        return head.tool_calls[index].function.name + (result ? ': ' + JSON.stringify(result).slice(0, 200) : '');
      }).join(' | ')
      : parsed?.request ?? parsed?.error ?? (parsed ? '' : head.content);
    if (typeof text === 'string' && text.trim()) {
      next.push({role: head.role, text: redactReply(text).replace(/\s+/g, ' ').slice(0, 320)});
    }
  }
  return next.slice(-8);
}

export function boundToolResult(result: any, maxBytes = 16384) {
  if (textBytes(result) <= maxBytes) return result;
  const safe: Record<string, unknown> = {};
  const keep = (target: Record<string, unknown>, key: string, value: unknown) => {
    target[key] = value;
    if (textBytes(safe) > maxBytes) delete target[key];
  };
  const hints = (value: unknown) => Array.isArray(value)
    ? value.filter((hint): hint is string => typeof hint === 'string').slice(0, 8).map(hint => hint.slice(0, 240))
    : undefined;
  keep(safe, 'ok', result?.ok !== false);
  keep(safe, 'truncated', true);
  for (const key of ['failed_step', 'revision', 'error', 'id', 'rev', 'path', 'start', 'end', 'total_lines', 'current_rev']) {
    const value = result?.[key];
    if (typeof value === 'number' || typeof value === 'string') keep(safe, key, typeof value === 'string' ? value.slice(0, 240) : value);
  }
  if (result?.einkSummary && typeof result.einkSummary === 'object') {
    const summary: Record<string, unknown> = {};
    keep(safe, 'einkSummary', summary);
    if (safe.einkSummary) {
      const coaching = hints(result.einkSummary.coachingHints);
      if (coaching) keep(summary, 'coachingHints', coaching);
      for (const [key, value] of Object.entries(result.einkSummary)) {
        if ((typeof value === 'number' || typeof value === 'boolean') && key !== '__proto__') keep(summary, key, value);
      }
    }
  }
  const coaching = hints(result?.coachingHints);
  if (coaching) keep(safe, 'coachingHints', coaching);
  if (Array.isArray(result?.fix_hints)) keep(safe, 'fix_hints', result.fix_hints);
  else if (Array.isArray(result?.js?.fix_hints)) keep(safe, 'fix_hints', result.js.fix_hints);
  keep(safe, 'code', typeof result?.code === 'string' ? result.code.slice(0, 240) : 'RESULT_TRUNCATED');
  keep(safe, 'next_action', 'Use a smaller read or a more specific query for the remaining data.');
  const preview = typeof result?.text === 'string' ? result.text : JSON.stringify(result);
  let size = Math.min(preview.length, maxBytes);
  while (size > 0) {
    keep(safe, 'preview', preview.slice(0, size));
    if (safe.preview !== undefined) break;
    size = Math.floor(size / 2);
  }
  return safe;
}

export function buildAgentRound({system, work, wiki, transcript, summary, requirements, originalRequest, hints, layoutSpec, generationStage, plan, services, budget, tools, restart, correctionHint}:
  {system: string; work: any; wiki?: AgentWiki; transcript: any[]; summary?: Summary; requirements: any[];
    originalRequest?: string; hints: Record<string, unknown>; layoutSpec?: unknown; generationStage?: string;
    plan?: unknown; services: string[]; budget: number; tools: any[]; restart?: boolean; correctionHint?: string}) {
  const blocks = groups(transcript);
  let memory = summary;
  if (restart) memory = summarize(blocks.splice(0), memory);
  const latestRequest = String(requirements.at(-1)?.text ?? '');
  const pinned = requirements.slice(-12, -1).map(item => String(item?.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 320)).filter(Boolean);
  const current = modelWork(work);
  const frame = wiki && {purpose: wiki.purpose, files: wiki.files.map(({path, role, bytes, symbols}) => ({path, role, bytes, symbols})),
    contracts: wiki.contracts,
    project_md: work.spec.js.files?.['project.md'] ?? '', last_green_rev: wiki.last_green_rev,
    contract: 'NOTE4 ES5 files share one global scope. Preserve shared APIs and locked Playtest regressions. Do not use one target’s check or rollback as evidence for another target or for hardware.',
    ...(work.spec.unified_project ? {shared_model: 'This work has one authoritative unified_project definition. Generated files are read-only. Report missing target evidence separately; propose model changes for Studio rather than editing a generated target.'} : {})};
  if (frame && current.spec.js) {
    delete current.spec.js.project;
    delete current.lineage;
    delete current.sdk_migration;
  }
  const prefix = {source: wiki ? 'project-checkpoint' : 'persistent-checkpoint',
    work_id: work.id, rev: work.rev, request: originalRequest ?? latestRequest,
    ...(originalRequest === undefined ? {} : {resume_instruction: latestRequest}),
    pinned_requirements: pinned, current_work: current,
    project: frame, sdk: wiki?.sdk ?? agentProjectSdk(work.spec),
    lineage: wiki?.lineage, sdk_migration: wiki?.sdk_migration, adapters: wiki?.adapters,
    targets: wiki && wiki.revision === work.rev ? wiki.targets : undefined,
    service_ids: services, plan, layout_spec: layoutSpec, generation_stage: generationStage};
  let receipts = dedupeReceipts(blocks);
  const payload = (extra: Record<string, unknown>, snapshot: object) => [
    {role: 'system', content: correctionHint ? system + '\n' + correctionHint : system},
    {role: 'user', content: JSON.stringify({...prefix, ...extra, current_work: snapshot, earlier_history: memory})},
    ...receipts.messages,
  ];
  let messages = payload(hints, current);
  let compacted = false;
  while (blocks.length && estimate({messages, tools}) > budget) {
    memory = summarize([blocks.shift()!], memory);
    compacted = true;
    receipts = dedupeReceipts(blocks);
    messages = payload(hints, current);
  }
  if (estimate({messages, tools}) > budget) messages = payload({}, {id: work.id, rev: work.rev, title: work.spec.title, kind: work.spec.kind});
  if (estimate({messages, tools}) > budget && memory?.length) {
    memory = undefined;
    messages = payload({}, {id: work.id, rev: work.rev, title: work.spec.title, kind: work.spec.kind});
  }
  return {messages, memory, transcript: blocks.flat(), compacted, used: estimate({messages, tools}), deduped: receipts.saved};
}
