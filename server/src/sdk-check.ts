import {parse, type Node, type MemberExpression} from 'acorn';
import {ancestor} from 'acorn-walk';
import sdk from '../../web/note4-sdk.json';
import {sdkAliases} from '../../web/sdk-compat.js';
import {finishError, type FixHint} from './finish-diagnostic';

export function assertSdkSource(source: string, abi = sdk.legacyAbi) {
  if (!sdk.compatibleAbis.includes(abi)) {
    const fix = 'Target js.sdk_abi=' + sdk.abi + ' and replace calls not listed by discover_capabilities.';
    throw finishError('Unsupported NOTE4 SDK ABI ' + abi + '. ' + fix,
      {code: 'SDK_UNSUPPORTED_ABI', subject: 'js.sdk_abi', fix});
  }
  const methods = new Map(sdk.apis.map(({namespace, signatures}) => [
    namespace, signatures.map(signature => signature.split('(')[0]),
  ]));
  for (const {namespace, signature} of sdk.shims) methods.get(namespace)?.push(signature.split('(')[0]);
  const aliases = sdkAliases(abi), hints: FixHint[] = [];
  let tree;
  try { tree = parse(source, {ecmaVersion: 5, locations: true}); }
  catch { return hints; } // The device VM reports syntax errors with the app source context.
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
    const line = node.loc?.start.line;
    const alias = aliases.find(alias => alias.namespace === namespace && alias.name === name);
    if (alias) {
      if (hints.length < 8) hints.push({code: 'SDK_DEPRECATED_API', subject: namespace + '.' + name,
        line, fix: 'Use ' + namespace + '.' + alias.replacement + ' instead.'});
      continue;
    }
    if (typeof name === 'string' && !allowed.includes(name)) {
      const supported = sdk.apis.find(group => group.namespace === namespace)?.signatures ?? [];
      const subject = namespace + '.' + name.slice(0, 100);
      const fix = 'Replace it with a supported ' + namespace + ' method: ' + supported.join(', ');
      throw finishError('Unknown NOTE4 SDK API ' + subject + ' at line ' + line + ' (ABI ' + abi + '). ' + fix,
        {code: 'SDK_UNKNOWN_API', subject, line, fix});
    }
  }
  return hints;
}
