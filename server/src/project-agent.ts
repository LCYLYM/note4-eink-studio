import {bundleProject, projectTree, type VirtualFiles} from '../../shared/unified-app/virtual-project.mjs';
import {playtestCaseId} from './playtest';
import type {AgentTargetKey} from './agent-state';
import {targetCheckId} from './agent-targets';

type Status = 'pending' | 'doing' | 'done';
export type PlanStep = {id: string; title: string; verify_case: string; status: Status; verified_rev?: number; acceptance?: string;
  verified_targets?: (AgentTargetKey & {digest?: string})[]};
export type RevisionNode = {
  rev: number; parent_rev: number | null; summary: string; files_hash: string; gate_status: 'green' | 'draft';
  playtest_summary: string; created_at: number; next_suggestions?: string[];
};

export function validPlanCase(value: unknown, unified: boolean): boolean {
  return unified ? targetCheckId(value) : playtestCaseId.safeParse(value).success;
}

export function createPlan(input: unknown, unified = false): PlanStep[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 6) throw Error('Expected 1–6 plan steps');
  const ids = new Set<string>();
  return input.map(({id, title, verify_case, acceptance} = {}) => {
    if (typeof id !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(id) || ids.has(id) ||
        typeof title !== 'string' || !title.trim() || title.length > 120) throw Error('Invalid plan step');
    if (!validPlanCase(verify_case, unified)) throw Error(unified
      ? 'Invalid plan verify_case: use an exact target replay ID (up to 40 characters)'
      : 'Invalid plan verify_case: use a 1–40 character Playtest ID (letters, digits, _ or -)');
    if (acceptance !== undefined && (typeof acceptance !== 'string' || !acceptance.trim() || acceptance.length > 160)) throw Error('Invalid plan acceptance');
    ids.add(id);
    return {id, title, verify_case, status: 'pending', ...(acceptance ? {acceptance} : {})};
  });
}

export function advancePlan(steps: PlanStep[], id: string, action: 'start' | 'verify', passed = false): PlanStep[] {
  const current = steps.find(step => step.status !== 'done');
  if (current?.id !== id || (action === 'start' ? current.status !== 'pending' : current.status !== 'doing' || !passed)) {
    throw Error('Plan must advance in order; completing a step requires a passing gate');
  }
  return steps.map(step => step === current ? {...step, status: action === 'start' ? 'doing' : 'done'} : step);
}

export function trackProjectError(previous: {error: string; count: number} | undefined, error: string) {
  const count = previous?.error === error ? previous.count + 1 : 1;
  return {error, count, ...(count >= 2 ? {next_action: 'Switch strategy or shrink the edit before retrying this failure.'} : {})};
}

export function validateSuggestions(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 3 || input.some(item => typeof item !== 'string' ||
    !item.trim() || item !== item.trim() || /[\r\n]/.test(item) || [...item].length > 14)) throw Error('Expected at most 3 suggestions of 1–14 characters');
  return [...input];
}

export async function hashProjectFiles(js: {source?: string; files?: VirtualFiles}) {
  const input = js.files ? projectTree(js.files).files.map(({path}) => [path, js.files![path]]) : [['source', bundleProject(js).source]];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function pruneDeviceRevisions<T extends Pick<RevisionNode, 'rev' | 'gate_status'>>(revisions: readonly T[]): T[] {
  return revisions.filter(node => node.gate_status === 'green').sort((a, b) => b.rev - a.rev).slice(0, 3);
}
