export function preflightVirtualProject(files: Record<string, string>): {file: string; line: number; code: string; message: string}[];
export function appendPreflightHints(error: string, files?: Record<string, string>): string;
