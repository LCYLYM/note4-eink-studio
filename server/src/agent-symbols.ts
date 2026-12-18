import {parse, type Node} from 'acorn';
import {ancestor} from 'acorn-walk';
import type {VirtualFiles} from '../../shared/unified-app/virtual-project.mjs';

type SymbolNode = Node & {name?: string};

function inspect(text: string) {
  try {
    const program = parse(text, {ecmaVersion: 5, locations: true});
    const globals = new Set<string>();
    const locals = new Map<Node, Set<string>>();
    const calls: {name: string; line: number; scopes: Node[]}[] = [];
    const scopes = (parents: Node[]) => parents.filter(node =>
      ['FunctionDeclaration', 'FunctionExpression', 'CatchClause'].includes(node.type));
    const declare = (scope: Node | undefined, id?: SymbolNode | null) => {
      if (!id?.name) return;
      if (!scope) globals.add(id.name);
      else {
        let names = locals.get(scope);
        if (!names) locals.set(scope, names = new Set());
        names.add(id.name);
      }
    };
    ancestor(program, {
      FunctionDeclaration(node, _state, parents) {
        declare(scopes(parents.slice(0, -1)).at(-1), node.id);
        for (const param of node.params) declare(node, param);
      },
      FunctionExpression(node) {
        declare(node, node.id);
        for (const param of node.params) declare(node, param);
      },
      CatchClause(node) { declare(node, node.param); },
      VariableDeclarator(node, _state, parents) {
        declare(scopes(parents).filter(scope => scope.type !== 'CatchClause').at(-1), node.id);
      },
      CallExpression(node, _state, parents) {
        if (node.callee.type === 'Identifier') {
          calls.push({name: node.callee.name, line: node.loc?.start.line ?? 1, scopes: scopes(parents)});
        }
      },
    });
    return {globals, calls: calls.filter(call => !call.scopes.some(scope => locals.get(scope)?.has(call.name)))};
  } catch { return undefined; }
}

export function virtualSymbols(text: string) {
  return [...(inspect(text)?.globals ?? [])].filter(name => name.length <= 64).sort().slice(0, 12);
}

export function checkRemovedGlobals(before: VirtualFiles, after: VirtualFiles) {
  const previous = new Map<string, Set<string>>();
  for (const [path, content] of Object.entries(before)) {
    if (!path.endsWith('.js')) continue;
    for (const name of inspect(content)?.globals ?? []) {
      let paths = previous.get(name);
      if (!paths) previous.set(name, paths = new Set());
      paths.add(path);
    }
  }
  const next = Object.entries(after).filter(([path]) => path.endsWith('.js')).map(([path, text]) => ({path, ast: inspect(text)}));
  const globals = new Set(next.flatMap(({ast}) => [...(ast?.globals ?? [])]));
  for (const {path, ast} of next) {
    for (const {name, line} of ast?.calls ?? []) {
      const sources = previous.get(name);
      if (sources && !sources.has(path) && !globals.has(name)) {
        throw Error(path + ':' + line + ': still calls removed project symbol ' + name);
      }
    }
  }
}
