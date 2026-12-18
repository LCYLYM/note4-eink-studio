import type {PlanStep} from './project-agent';

export type AgentProjectSdk = {source_abi: number; current_abi: number; registry_version?: string; abi: number; version?: string};

export type AgentTarget = 'note4-nd4a' | 'next-zxa';
export type AgentTargetKey = {work_id: string; rev: number; target: AgentTarget};
export type AgentTargetEvidence = Pick<AgentTargetKey, 'rev' | 'target'> & {
  level: 'static' | 'simulated' | 'browser_wasm' | 'native_device';
  checks: {id: string; status: 'pass' | 'fail' | 'not_checked'; code?: string}[];
  digest: string;
  recorded_at: number;
};
export type AgentTargetState = AgentTargetKey & {
  verification: 'reported' | 'verification_unavailable';
  capability?: {target: AgentTarget; supported: boolean; sdk_version: string;
    reason?: 'TOOLCHAIN_UNAVAILABLE' | 'TOOLCHAIN_MISMATCH' | 'TARGET_DISABLED'};
  evidence?: AgentTargetEvidence;
  checks_blocked?: true;
  semantic_state?: {schema_version: number; digest: string};
  last_green_rev?: number;
  migration?: {source_rev: number; from_abi: number; to_abi: number; diagnostics_digest: string};
  rollback?: {source_rev: number; requires_approval: true};
};

export type AgentSdkMigration = {
  target: {work_id: string; revision: number};
  source_rev: number;
  from_abi: number;
  to_abi: number;
  status: 'guidance' | 'verified' | 'blocked';
  requires_approval: true;
  files: {path: string; line?: number}[];
  compatibility: {path: string; line?: number; api: string; replacement?: string}[];
  evidence: 'not_checked' | 'finish_gate_passed' | 'finish_gate_failed' | 'verification_unavailable';
};

export type AgentWiki = {
  revision: number;
  targets?: Partial<Record<AgentTarget, AgentTargetState>>;
  purpose: string;
  documents: {path: string; bytes: number}[];
  files: {path: string; role: string; bytes: number; hash: string; last_changed_round?: number; symbols?: string[]}[];
  contracts?: {kind: 'symbol' | 'file' | 'store'; from: string; to: string; line: number; symbol?: string}[];
  last_green_rev?: number;
  sdk?: AgentProjectSdk;
  lineage?: {
    kind: 'source' | 'nd4a' | 'project'; digest: string; artifactId?: string; source_abi?: number;
    lineageId?: string; rootId?: string; parentId?: string; generation?: number; ancestorIds?: string[];
  };
  sdk_migration?: {
    source_rev: number; from_abi: number; to_abi: number; diagnostics_digest: string;
    applied_fixes: {path: string; line?: number; api: string; replacement: string}[];
  };
  adapters?: {
    id: string; kind?: 'public' | 'custom'; permission: 'browser-anonymous-read';
    method: string; response: Record<string, string>; max_bytes: number; min_interval_ms: number;
    fresh_ms?: number; max_age_ms?: number;
  }[];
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
  target?: AgentTargetKey;
};

export type AgentFollowUp = {
  target: {work_id: string; revision: number; evidence: 'wasm' | 'compile'; require_green: boolean};
  status: 'pending' | 'verified' | 'blocked' | 'stopped';
  last_known: 'awaiting_check' | 'engine_busy' | 'confirmed' | 'gate_failed' | 'green_mismatch' |
    'verification_unavailable' | 'replaced' | 'cancelled' | 'irrelevant';
  stop_when: 'revision_outcome_or_observation_window';
  observe_until: number;
  next_check_at?: number;
  checked_at?: number;
  proposal?: {action: 'review_repair'; requires_approval: true};
};

export type AgentRepairDiagnostic = {
  kind: 'symbol' | 'file' | 'store';
  path: string;
  line: number;
  related_paths: string[];
  symbol?: string;
};

export type AgentRepair = {
  proposal_id: string;
  target: {work_id: string; revision: number};
  status: 'guidance' | 'pending' | 'applied' | 'rejected' | 'stopped';
  requires_approval: true;
  files: AgentChangeset['files'];
  diagnostics: AgentRepairDiagnostic[];
  evidence: 'not_checked' | 'finish_gate_passed' | 'finish_gate_failed' | 'verification_unavailable';
  proposed_at: number;
  expires_at: number;
  applied_revision?: number;
};

export type AgentState = {
  round: number;
  targets?: AgentWiki['targets'];
  sdk?: AgentProjectSdk;
  context?: {used_tokens: number; budget_tokens: number; compactions: number; pinned: boolean; deduped_tokens?: number};
  wiki?: {revision: number; files: number; has_notes: boolean};
  project_wiki?: AgentWiki;
  plan?: PlanStep[];
  changeset?: AgentChangeset;
  checkpoint?: {revision: number; at: number};
  recovery: AgentRecoveryEvent[];
  follow_up?: AgentFollowUp;
  repair?: AgentRepair;
  sdk_migration?: AgentSdkMigration;
};

export function appendAgentRecovery(state: AgentState, kind: AgentRecoveryEvent['kind'], round: number, code?: string, target?: AgentTargetKey) {
  state.recovery = [...state.recovery, {round, at: Date.now(), kind, code, target}].slice(-12);
}
