export type VirtualFiles = Record<string, string>;
export function exportVirtualProjectBundle(files: VirtualFiles, meta?: {title?: string; exported_at?: string; sdk_abi?: number}): string;
export function importVirtualProjectBundle(raw: unknown): {ok: true; title: string | undefined; sdk_abi?: number; files: VirtualFiles}
  | {ok: false; error: string};
export function diffVirtualProject(prevFiles: VirtualFiles, nextFiles: VirtualFiles): {
  changed: boolean;
  summary: {added: number; removed: number; modified: number; linesAdded: number; linesRemoved: number};
  files: {path: string; status: 'added' | 'removed' | 'modified' | 'unchanged'; bytesDelta: number;
    linesAdded: number; linesRemoved: number; previewLines: string[]}[];
};
export type Bundle = {source: string; spans: {path: string; start: number; end: number}[]};
export function projectTree(files: unknown): {files: {path: string; bytes: number}[]; total_bytes: number};
export function bundleProject(js: {source?: string; files?: VirtualFiles}): Bundle;
export function resolveBundleLine(bundled: Bundle, line: number): {path: string; line: number} | null;
export function readProjectFile(files: VirtualFiles, path: string, start?: number, end?: number): {
  path: string; start: number; end: number; total_lines: number; text: string;
};
export function editProjectFile(files: VirtualFiles, path: string, oldText: string, newText: string): VirtualFiles;
