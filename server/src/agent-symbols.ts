import {parse, type Node} from 'acorn';
import {ancestor} from 'acorn-walk';
import type {VirtualFiles} from '../../shared/unified-app/virtual-project.mjs';
import type {AgentRepairDiagnostic} from './agent-state';

type SymbolNode = Node & {name?: string};
type Use = {name: string; line: number};
type StoreUse = Use & {write: boolean; constant: boolean};

function inspect(text: string) {
  try {
    const program = parse(text, {ecmaVersion: 5, locations: true});
    const globals = new Set<string>();
    const locals = new Map<Node, Map<string, string | undefined>>();
    const refs: (Use & {scopes: Node[]; called: boolean; start: number; end: number})[] = [];
    const paths: Use[] = [];
    const stores: StoreUse[] = [];
    const storeCalls: {arg: any; scopes: Node[]; direct: boolean; write: boolean; line: number}[] = [];
    const constants = new Map<string, string | undefined>();
    const writes: {name: string; scopes: Node[]}[] = [];
    const scopes = (parents: Node[]) => parents.filter(node =>
      ['FunctionDeclaration', 'FunctionExpression', 'CatchClause'].includes(node.type));
    const recordWrite = (node: Node & {name?: string}, parents: Node[]) => {
      if (node.type !== 'Identifier' || !node.name) return;
      const binding = {name: node.name, scopes: scopes(parents)};
      writes.push(binding);
      if (parents.at(-1)?.type !== 'UpdateExpression') {
        refs.push({...binding, line: node.loc?.start.line ?? 1, start: node.start, end: node.end, called: false});
      }
    };
    const declare = (scope: Node | undefined, id?: SymbolNode | null, value?: string) => {
      if (!id?.name) return;
      let bindings = constants;
      if (scope) {
        const local = locals.get(scope) ?? new Map();
        locals.set(scope, local);
        bindings = local;
      } else {
        globals.add(id.name);
      }
      bindings.set(id.name, bindings.has(id.name) ? undefined : value);
    };
    const localBinding = (name: string, scopes: Node[]) => {
      const scope = scopes.slice().reverse().find(scope => locals.get(scope)?.has(name));
      return scope && locals.get(scope);
    };
    ancestor(program, {
      FunctionDeclaration(node, _state, parents) {
        const scope = scopes(parents.slice(0, -1)).at(-1);
        declare(scope, node.id);
        for (const param of node.params) declare(node, param);
      },
      FunctionExpression(node) {
        declare(node, node.id);
        for (const param of node.params) declare(node, param);
      },
      CatchClause(node) { declare(node, node.param); },
      VariableDeclarator(node, _state, parents) {
        const scope = scopes(parents).filter(scope => scope.type !== 'CatchClause').at(-1);
        const value = node.init?.type === 'Literal' ? node.init.value : undefined;
        declare(scope, node.id, typeof value === 'string' ? value : undefined);
      },
      AssignmentExpression(node, _state, parents) { recordWrite(node.left, parents); },
      UpdateExpression(node, _state, parents) { recordWrite(node.argument, parents); },
      ForInStatement(node, _state, parents) {
        recordWrite(node.left.type === 'VariableDeclaration' ? node.left.declarations[0].id : node.left, parents);
      },
      Identifier(node, _state, parents) {
        const parent = parents.at(-2);
        refs.push({name: node.name, line: node.loc?.start.line ?? 1, scopes: scopes(parents),
          start: node.start, end: node.end,
          called: parent?.type === 'CallExpression' && (parent as any).callee === node});
      },
      Literal(node) {
        if (typeof node.value === 'string' && /^(?:\.\.?\/)?[\w.-]+(?:\/[\w.-]+)*\.[\w-]+$/.test(node.value)) {
          paths.push({name: node.value, line: node.loc?.start.line ?? 1});
        }
      },
      CallExpression(node, _state, parents) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return;
        const store = callee.object;
        const method = callee.property.name;
        const direct = store.type === 'Identifier' && store.name === 'store';
        if (['get', 'set'].includes(method) &&
          (direct ||
            (store.type === 'MemberExpression' && !store.computed && store.property.type === 'Identifier' && store.property.name === 'store'))) {
          storeCalls.push({arg: node.arguments[0], line: node.loc?.start.line ?? 1, scopes: scopes(parents), direct, write: method === 'set'});
        }
      },
    });
    for (const write of writes) {
      (localBinding(write.name, write.scopes) ?? constants).set(write.name, undefined);
    }
    for (const {arg, scopes, direct, line, write} of storeCalls) {
      if (direct && localBinding('store', scopes)) continue;
      const local = arg?.type === 'Identifier' ? localBinding(arg.name, scopes) : undefined;
      const name = arg?.type === 'Literal' ? arg.value :
        arg?.type === 'Identifier' ? local ? local.get(arg.name) : arg.name : undefined;
      if (typeof name === 'string') stores.push({name, line, write, constant: arg.type === 'Identifier' && !local});
    }
    return {globals, refs: refs.filter(ref => !localBinding(ref.name, ref.scopes)), paths, stores, constants, localBinding};
  } catch { return undefined; }
}

export function virtualSymbols(text: string) {
  return [...(inspect(text)?.globals ?? [])].filter(name => name.length <= 64).sort().slice(0, 12);
}

type Contract = {kind: 'symbol' | 'file' | 'store'; from: string; to: string; name: string; line: number};

function projectContracts(files: VirtualFiles, previousFiles = files) {
  const paths = Object.keys(files).sort();
  const asts = paths.flatMap(path => {
    const ast = path.endsWith('.js') ? inspect(files[path]) : undefined;
    return ast ? [{path, ast}] : [];
  });
  const globals = new Map<string, string[]>();
  const writers = new Map<string, string[]>();
  const constants = new Map<string, string | undefined>();
  for (const {ast} of asts) {
    for (const [name, value] of ast.constants) constants.set(name, constants.has(name) ? undefined : value);
  }
  const storeUses = (stores: StoreUse[]) => stores.flatMap(store => {
    const name = store.constant ? constants.get(store.name) : store.name;
    return name === undefined ? [] : [{...store, name}];
  });
  const add = (map: Map<string, string[]>, name: string, path: string) =>
    map.set(name, [...new Set([...(map.get(name) ?? []), path])]);
  for (const [path, name] of [['data.json', 'data'], ['levels.json', 'levels']]) {
    if (Object.hasOwn(files, path)) add(globals, name, path);
  }
  for (const {path, ast} of asts) {
    for (const name of ast.globals) add(globals, name, path);
    for (const store of storeUses(ast.stores)) if (store.write) add(writers, store.name, path);
  }
  const contracts: Contract[] = [];
  const pathUses = (from: string, {name, line}: Use) => {
    const parts = name.startsWith('.') ? [...from.split('/').slice(0, -1)] : [];
    for (const part of name.split('/')) {
      if (part === '..') { if (!parts.length) return; parts.pop(); }
      else if (part !== '.') parts.push(part);
    }
    const to = parts.join('/');
    if (to !== from && (Object.hasOwn(files, to) || Object.hasOwn(previousFiles, to))) {
      contracts.push({kind: 'file', from, to, name: to, line});
    }
  };
  const unresolved: {from: string; name: string; line: number; called: boolean}[] = [];
  const readers: {from: string; name: string; line: number}[] = [];
  for (const {path: from, ast} of asts) {
    for (const ref of ast.refs) {
      const sources = globals.get(ref.name);
      if (!sources) unresolved.push({from, name: ref.name, line: ref.line, called: ref.called});
      for (const to of sources ?? []) if (!sources?.includes(from)) {
        contracts.push({kind: 'symbol', from, to, name: ref.name, line: ref.line});
      }
    }
    for (const ref of ast.paths) pathUses(from, ref);
    for (const store of storeUses(ast.stores)) if (!store.write) {
      if (!writers.has(store.name)) readers.push({from, name: store.name, line: store.line});
      for (const to of writers.get(store.name) ?? []) if (to !== from) {
        contracts.push({kind: 'store', from, to, name: store.name, line: store.line});
      }
    }
  }
  for (const from of paths.filter(path => path.endsWith('.md'))) {
    for (const [i, line] of files[from].split(/\r\n?|\n/).entries()) {
      for (const [, name] of line.matchAll(/\]\(([\w./-]+)(?:#[\w-]+)?\)/g)) pathUses(from, {name, line: i + 1});
    }
  }
  return {contracts, globals, writers, unresolved, readers};
}

export function wikiContracts(files: VirtualFiles) {
  const seen = new Set<string>();
  return projectContracts(files).contracts.flatMap(({kind, from, to, name, line}) => {
    const item = {kind, from, to, ...(kind === 'symbol' && name.length <= 64 ? {symbol: name} : {})};
    const key = JSON.stringify(item);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{...item, line}];
  }).slice(0, 24);
}

export class ProjectContractError extends Error {
  code = 'PROJECT_CONTRACT';
  constructor(message: string, readonly diagnostics: AgentRepairDiagnostic[]) { super(message); }
}

export function checkProjectContracts(before: VirtualFiles, after: VirtualFiles) {
  const previous = projectContracts(before);
  const next = projectContracts(after, before);
  let message = '';
  const diagnostics: AgentRepairDiagnostic[] = [];
  const add = (item: AgentRepairDiagnostic, detail: string) => {
    if (diagnostics.length === 8) return;
    if (diagnostics.some(d => d.kind === item.kind && d.path === item.path && d.line === item.line &&
      d.symbol === item.symbol && d.related_paths.join('/') === item.related_paths.join('/'))) return;
    message ||= detail;
    diagnostics.push(item);
  };
  for (const {from, name, line, called} of next.unresolved) {
    const sources = previous.globals.get(name);
    if (sources) {
      add({kind: 'symbol', path: from, line, related_paths: sources, ...(name.length <= 64 ? {symbol: name} : {})},
        from + ':' + line + ': still ' + (called ? 'calls' : 'references') +
        ' removed project symbol ' + name + ' from ' + sources.join(', ') + '; update all dependent files in this changeset.');
    }
  }
  for (const {kind, from, to, line} of next.contracts) {
    if (kind === 'file' && !Object.hasOwn(after, to)) {
      add({kind: 'file', path: from, line, related_paths: [to]},
        from + ':' + line + ': still references removed project file ' + to + '; update the path in this changeset.');
    }
  }
  for (const {from, name, line} of next.readers) {
    const sources = previous.writers.get(name)?.filter(path => path !== from);
    if (sources?.length) {
      add({kind: 'store', path: from, line, related_paths: sources},
        from + ':' + line + ': reads a store key no longer written by ' + sources.join(', ') +
        '; coordinate the reader and writer (and preserve or migrate saved data).');
    }
  }
  if (diagnostics.length) throw new ProjectContractError(message, diagnostics);
}

export function repairDirectCalls(before: VirtualFiles, renamed: VirtualFiles, owner: string, oldName: string, newName: string) {
  const next = {...renamed};
  let replacements = 0;
  for (const path of Object.keys(before).filter(path => path.endsWith('.js')).sort()) {
    const ast = inspect(before[path]);
    if (!ast || ast.globals.has(newName) || ast.refs.some(ref => ref.name === newName) ||
        (path !== owner && ast.globals.has(oldName))) return;
    const refs = ast.refs.filter(ref => ref.name === oldName);
    if (path === owner) {
      if (!ast.globals.has(oldName) || refs.length || !inspect(renamed[path])?.globals.has(newName)) return;
      continue;
    }
    if (refs.some(ref => !ref.called || ast.localBinding(newName, ref.scopes))) return;
    replacements += refs.length;
    if (replacements > 24) return;
    for (const {start, end} of refs.sort((a, b) => b.start - a.start)) {
      next[path] = next[path].slice(0, start) + newName + next[path].slice(end);
    }
  }
  return replacements ? next : undefined;
}
