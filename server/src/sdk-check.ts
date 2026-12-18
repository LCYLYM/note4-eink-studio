import {parse} from 'acorn';
import {simple} from 'acorn-walk';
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
  simple(tree, {MemberExpression(node) {
    if (node.object.type !== 'Identifier') return;
    const namespace = node.object.name;
    const allowed = methods.get(namespace);
    if (!allowed) return;
    const name = !node.computed && node.property.type === 'Identifier' ? node.property.name :
      node.computed && node.property.type === 'Literal' ? node.property.value : undefined;
    if (sdk.optionalApis.some(api => api.namespace === namespace && api.name === name)) return;
    if (typeof name === 'string' && !allowed.includes(name)) {
      const supported = sdk.apis.find(group => group.namespace === namespace)?.signatures ?? [];
      throw Error('Unknown NOTE4 SDK API ' + namespace + '.' + name + ' at line ' + node.loc?.start.line +
        ' (ABI ' + abi + '). Replace it with a supported ' + namespace + ' method: ' + supported.join(', '));
    }
  }});
}
