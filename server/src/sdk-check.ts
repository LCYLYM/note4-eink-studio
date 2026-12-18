import {parse} from 'acorn';
import {simple} from 'acorn-walk';
import sdk from '../../web/note4-sdk.json';
import {sdkAliases, sdkPreamble} from '../../web/sdk-compat.js';
import {finishError, type FixHint} from './finish-diagnostic';

export function assertSdkSource(source: string, abi = sdk.legacyAbi) {
  sdkPreamble(abi);
  const methods = new Map(sdk.apis.map(({namespace, signatures}) => [
    namespace, signatures.map(signature => signature.split('(')[0]),
  ]));
  for (const {namespace, signature} of sdk.shims) methods.get(namespace)?.push(signature.split('(')[0]);
  const aliases = sdkAliases(abi), hints: FixHint[] = [];
  let tree;
  try { tree = parse(source, {ecmaVersion: 5, locations: true}); }
  catch { return hints; } // The device VM reports syntax errors with the app source context.
  simple(tree, {MemberExpression(node) {
    if (node.object.type !== 'Identifier') return;
    const namespace = node.object.name;
    const allowed = methods.get(namespace);
    if (!allowed) return;
    const name = !node.computed && node.property.type === 'Identifier' ? node.property.name :
      node.computed && node.property.type === 'Literal' ? node.property.value : undefined;
    if (sdk.optionalApis.some(api => api.namespace === namespace && api.name === name)) return;
    const line = node.loc?.start.line;
    const alias = aliases.find(alias => alias.namespace === namespace && alias.name === name);
    if (alias) {
      if (hints.length < 8) hints.push({code: 'SDK_DEPRECATED_API', subject: namespace + '.' + name,
        line, fix: 'Use ' + namespace + '.' + alias.replacement + ' instead.'});
      return;
    }
    if (typeof name === 'string' && !allowed.includes(name)) {
      const supported = sdk.apis.find(group => group.namespace === namespace)?.signatures ?? [];
      const subject = namespace + '.' + name.slice(0, 100);
      const fix = 'Replace it with a supported ' + namespace + ' method: ' + supported.join(', ');
      throw finishError('Unknown NOTE4 SDK API ' + subject + ' at line ' + line + ' (ABI ' + abi + '). ' + fix,
        {code: 'SDK_UNKNOWN_API', subject, line, fix});
    }
  }});
  return hints;
}
