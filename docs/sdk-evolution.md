# NOTE4 SDK and public adapters

## Adding a device API

1. Add the binding to the device runtime and rebuild the simulator WASM from the same runtime. Do not ship a simulator-only device API.
2. Add its signature to `web/note4-sdk.json`. The simulator probes these signatures on initialization; the Finish Gate and Agent use the same list. Keep `js.sdk_abi` separate from the ND4A container's `template.abi`: existing JS apps without a target use `legacyAbi`.
3. For a compatible rename, add an `aliases` entry (target ABI, namespace, old name, replacement, `deprecatedSince` and `removeInAbi`). Use a direct alias only when the calling convention and behavior match. Update `version`, `abi`, `compatibleAbis` and `abiMatrix` together when the corresponding runtime and migration path are available. Generate new code using the current name; verify supported older works before applying any migration.
4. Add a Finish Gate case for the new API and any alias, and run `npm run check`, `npm run test:v2`, and `node tools/verify-templates.mjs`. Verify device behavior on matching firmware before claiming hardware support.

## Adding a public HTTP adapter

Add an entry to `web/public-adapters.js` and a matching skill card in `server/src/public-apis.ts` with an example URL and offline fixture. Browser preview limits size and request frequency per adapter, omits credentials for anonymous adapters, and validates successful JSON responses. The Finish Gate checks requests reached during WASM replay and validates supplied fixtures without making network calls. Device-side transport and existing user-configured relay connections are separate.

Studio imports editable asset-free JS ND4A and ES5 source as separate, offline works. Their SHA-256 lineage refers to the exact source or artifact bytes, not to a mutable work. Private declarative shares use their definition digest and preserve the parent digest when reshared.

Registered browser adapters keep a bounded last valid response per adapter for the current tab. The URL and Accept header must match; private and relay requests are never cached. A transient refresh failure (including 408/429) can return the previous body until maximum age, without advancing its timestamp. Permanent rejection clears it. Use `net.result(status)` for `{ok, stale, error}`; parse the body only when `ok` is true, mark stale values, and keep the primary operation usable without data. Physical NOTE4 builds include the helper for ordinary HTTP and offline statuses, but browser cache entries are not transferred to the device. See the [V3.5 contract](v35-sdk-adapters-lineage-api.md) for declared permissions and result states.
