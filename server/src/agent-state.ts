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
  context?: {used: number; limit: number; compactions: number};
  wiki?: {revision: number; files: number; has_notes: boolean};
  changeset?: AgentChangeset;
  checkpoint?: {revision: number; at: number};
  recovery: AgentRecoveryEvent[];
};
