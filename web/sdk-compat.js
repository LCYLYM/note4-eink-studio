import sdk from './note4-sdk.json' with {type: 'json'};

export function sdkAliases(abi) {
  return sdk.aliases.filter(alias => alias.abi === abi);
}

export function sdkPreamble(abi = sdk.legacyAbi) {
  if (!sdk.compatibleAbis.includes(abi)) throw Error('Unsupported NOTE4 SDK ABI ' + abi + '; target js.sdk_abi=' + sdk.abi + ' and use the current SDK APIs');
  return sdkAliasPreamble(abi) +
    'net.result=function(s){var codes=' + JSON.stringify(Object.fromEntries(Object.entries(sdk.adapterStatuses).map(([code, status]) => [status, code]))) +
    ',code=codes[s];return {ok:s>=200&&s<300||code==="stale",stale:code==="stale",error:code==="stale"?null:code||(s===0?"offline":s>=200&&s<300?null:"http")};};\n';
}

export function sdkAliasPreamble(abi) {
  return sdkAliases(abi).map(({namespace, name, replacement}) =>
    namespace + '.' + name + '=' + namespace + '.' + replacement + ';\n').join('');
}

export function adapterSdkStatus({status, stale, error}) {
  return stale ? sdk.adapterStatuses.stale : sdk.adapterStatuses[error] ?? status;
}
