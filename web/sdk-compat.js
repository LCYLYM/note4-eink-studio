import sdk from './note4-sdk.json' with {type: 'json'};

export function sdkAliases(abi) {
  return sdk.aliases.filter(alias => alias.abi === abi);
}

export function sdkPreamble(abi = sdk.legacyAbi) {
  if (!sdk.compatibleAbis.includes(abi)) throw Error('Unsupported NOTE4 SDK ABI ' + abi + '; target js.sdk_abi=' + sdk.abi + ' and use the current SDK APIs');
  return sdkAliases(abi).map(({namespace, name, replacement}) =>
    namespace + '.' + name + '=' + namespace + '.' + replacement + ';\n').join('');
}
