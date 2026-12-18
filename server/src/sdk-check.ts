import {parse, type Node, type MemberExpression} from 'acorn';
import {ancestor} from 'acorn-walk';
import sdk from '../../web/note4-sdk.json';
import {sdkAliases, sdkPreamble} from '../../web/sdk-compat.js';

export function assertSdkSource(source: string, abi = sdk.legacyAbi) {
  sdkPreamble(abi);
  const methods = new Map(sdk.apis.map(({namespace, signatures}) => [
    namespace, signatures.map(signature => signature.split('(')[0]),
  ]));
  for (const alias of sdkAliases(abi)) methods.get(alias.namespace)?.push(alias.name);
  let tree;
  try { tree = parse(source, {ecmaVersion: 5, locations: true}); }
  catch { return; } // The device VM reports syntax errors with the app source context.
  const locals = new Map<Node, Set<string>>();
  const members: {node: MemberExpression; scopes: Node[]}[] = [];
  const functionScope = (node: Node) => node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression';
  const declare = (scope: Node | undefined, id?: Node & {name?: string} | null) => {
    if (!scope || !id?.name || !methods.has(id.name)) return;
    let names = locals.get(scope);
    if (!names) locals.set(scope, names = new Set());
    names.add(id.name);
  };
  ancestor(tree, {
    FunctionDeclaration(node, _state, parents) {
      declare(parents.slice(0, -1).reverse().find(functionScope), node.id);
      for (const param of node.params) declare(node, param);
    },
    FunctionExpression(node) {
      declare(node, node.id);
      for (const param of node.params) declare(node, param);
    },
    CatchClause(node) { declare(node, node.param); },
    VariableDeclarator(node, _state, parents) { declare(parents.slice().reverse().find(functionScope), node.id); },
    MemberExpression(node, _state, parents) {
      if (node.object.type === 'Identifier' && methods.has(node.object.name)) {
        members.push({node, scopes: parents.filter(parent => functionScope(parent) || parent.type === 'CatchClause')});
      }
    },
  });
  for (const {node, scopes} of members) {
    if (node.object.type !== 'Identifier') continue;
    const namespace = node.object.name;
    const allowed = methods.get(namespace);
    if (!allowed || scopes.some(scope => locals.get(scope)?.has(namespace))) continue;
    const name = !node.computed && node.property.type === 'Identifier' ? node.property.name :
      node.computed && node.property.type === 'Literal' ? node.property.value : undefined;
    if (sdk.optionalApis.some(api => api.namespace === namespace && api.name === name)) continue;
    if (typeof name === 'string' && !allowed.includes(name)) {
      const supported = sdk.apis.find(group => group.namespace === namespace)?.signatures ?? [];
      throw Error('Unknown NOTE4 SDK API ' + namespace + '.' + name + ' at line ' + node.loc?.start.line +
        ' (ABI ' + abi + '). Replace it with a supported ' + namespace + ' method: ' + supported.join(', '));
    }
  }
}
