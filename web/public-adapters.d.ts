export interface PublicAdapter {
  id: string;
  endpoint: string;
  path: string;
  method: string;
  auth: {kind: 'none'; scope: 'browser'};
  minIntervalMs: number;
  burst?: number;
  maxBytes: number;
  response: Record<string, string>;
}
export const PUBLIC_ADAPTERS: PublicAdapter[];
export function publicAdapter(request: {url: string; method: string; headers?: string | Record<string, string>; body?: string}): PublicAdapter | undefined;
export function adapterResponseMatches(adapter: PublicAdapter, text: string): boolean;
