import {bundleProject, editProjectFile, type VirtualFiles} from '../../shared/unified-app/virtual-project.mjs';
import type {AgentChangeset} from './agent-state';
import {checkProjectContracts} from './agent-symbols';

type Change = {path: string; action: 'add' | 'edit' | 'remove'; old?: string; new?: string};

export function prepareChangeset(files: VirtualFiles, changes: unknown, base_rev: number) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 12) throw Error('Expected 1–12 file operations');
  const next = {...files};
  const paths = new Set<string>();
  const manifest: AgentChangeset = {base_rev, status: 'checking', files: []};
  for (const change of changes as Change[]) {
    const {path, action} = change ?? {};
    if (typeof path !== 'string' || paths.has(path) || !['add', 'edit', 'remove'].includes(action)) {
      throw Error('Use one add, edit, or remove operation per path');
    }
    const exists = Object.hasOwn(files, path);
    if (action === 'edit') {
      if (typeof change.old !== 'string' || typeof change.new !== 'string') throw Error('Edit requires old and new text');
      Object.assign(next, {[path]: editProjectFile(files, path, change.old, change.new)[path]});
    } else if (action === 'add') {
      if (exists || typeof change.new !== 'string') throw Error('Add requires a new file and its content: ' + path);
      Object.defineProperty(next, path, {value: change.new, enumerable: true, writable: true, configurable: true});
    } else {
      if (!exists || path === 'project.md') throw Error('Cannot remove missing file or project.md: ' + path);
      delete next[path];
    }
    paths.add(path);
    manifest.files.push({path, action});
  }
  bundleProject({files: next});
  checkProjectContracts(files, next);
  if (next['manifest.json'] !== undefined) JSON.parse(next['manifest.json']);
  manifest.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {files: next, manifest};
}
