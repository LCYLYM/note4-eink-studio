import type {PlanStep} from './project-agent';

export type AgentWiki = {
  revision: number;
  purpose: string;
  documents: {path: string; bytes: number}[];
  files: {path: string; role: string; bytes: number; hash: string; last_changed_round?: number; symbols?: string[]}[];
  last_green_rev?: number;
};

export type AgentChangeset = {
  base_rev: number;
  revision?: number;
  status: 'checking' | 'applied' | 'rejected' | 'rolled_back';
  files: {path: string; action: 'add' | 'edit' | 'remove'}[];
};

export type AgentRecoveryEvent = {
  round: number;
  at: number;
  kind: 'context_compacted' | 'model_retry' | 'tool_failed' | 'changeset_rejected' |
    'changeset_rolled_back' | 'interrupted' | 'resumed' | 'stalled';
  code?: string;
};

export type AgentState = {
  round: number;
  context?: {used_tokens: number; budget_tokens: number; compactions: number; pinned: boolean};
  wiki?: {revision: number; files: number; has_notes: boolean};
  project_wiki?: AgentWiki;
  plan?: PlanStep[];
  changeset?: AgentChangeset;
  checkpoint?: {revision: number; at: number};
  recovery: AgentRecoveryEvent[];
};

export function appendAgentRecovery(state: AgentState, kind: AgentRecoveryEvent['kind'], round: number, code?: string) {
  state.recovery = [...state.recovery, {round, at: Date.now(), kind, code}].slice(-12);
}
