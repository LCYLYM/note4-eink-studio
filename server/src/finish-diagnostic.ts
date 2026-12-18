export type FixHint = {
  code: 'SDK_UNKNOWN_API' | 'SDK_DEPRECATED_API' | 'API_UNREGISTERED' | 'SCREEN_BOUNDS';
  subject: string;
  fix: string;
  line?: number;
  x?: number;
  y?: number;
};

export function finishError(message: string, ...fix_hints: FixHint[]) {
  return Object.assign(Error(message), {fix_hints});
}

export function finishHints(error: unknown): FixHint[] {
  return error instanceof Error && 'fix_hints' in error && Array.isArray(error.fix_hints) ? error.fix_hints : [];
}
