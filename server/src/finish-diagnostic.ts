export type FixHint = {
  code: 'SDK_UNKNOWN_API' | 'SDK_DEPRECATED_API' | 'SDK_REMOVED_API' | 'SDK_UNSUPPORTED_ABI' | 'API_UNREGISTERED' | 'API_INVALID_FIXTURE' | 'SCREEN_BOUNDS' | 'JS_UNDEFINED_HELPER';
  subject: string;
  fix: string;
  line?: number;
  path?: string;
  replacement?: string;
  from_abi?: number;
  to_abi?: number;
  x?: number;
  y?: number;
};

export function finishError(message: string, ...fix_hints: FixHint[]) {
  return Object.assign(Error(message), {fix_hints});
}

export function finishHints(error: unknown): FixHint[] {
  return error instanceof Error && 'fix_hints' in error && Array.isArray(error.fix_hints) ? error.fix_hints : [];
}
