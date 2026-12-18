# NOTE4 SDK and public adapters

## Adding a device API

1. Add the binding to the device runtime and rebuild the simulator WASM from the same runtime. Do not ship a simulator-only device API.
2. Add its signature to `web/note4-sdk.json`. The simulator probes these signatures on initialization; the Finish Gate and Agent use the same list. Keep `js.sdk_abi` separate from the ND4A container's `template.abi`: existing JS apps without a target use `legacyAbi`.
3. For a compatible rename, add an `aliases` entry (target ABI, namespace, old name, replacement). Use a direct alias only when the calling convention and behavior match. For an incompatible change, update `abi` and `compatibleAbis` only when the corresponding runtime and compatibility path are available. Generate new code using the current name.
4. Add a Finish Gate case for the new API and any alias, and run `npm run check`, `npm run test:v2`, and `node tools/verify-templates.mjs`. Verify device behavior on matching firmware before claiming hardware support.

## Adding a public HTTP adapter

Add an entry to `web/public-adapters.js` and a matching skill card in `server/src/public-apis.ts` with an example URL and offline fixture. Browser preview limits size and request frequency per adapter, omits credentials for anonymous adapters, and validates successful JSON responses. The Finish Gate checks requests reached during WASM replay and validates supplied fixtures without making network calls. Device-side transport and existing user-configured relay connections are separate.

Studio imports editable asset-free JS ND4A and ES5 source as separate, offline works. Their SHA-256 lineage refers to the exact source or artifact bytes, not to a mutable work. Private declarative shares use their definition digest and preserve the parent digest when reshared.

Registered browser adapters keep the last valid response per adapter for the current tab. The URL and Accept header must match; private and relay requests are never cached. If a refresh fails offline, `on_net(key, status, body)` still receives the original body. Use `net.result(status)` for `{ok, stale, error}`; parse the body only when `ok` is true and mark stale values in the app. Physical NOTE4 builds include the helper for ordinary HTTP and offline statuses, but browser cache entries are not transferred to the device.
