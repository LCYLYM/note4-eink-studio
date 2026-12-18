# V3.5 contract: SDK, adapters, imports and remix identity

This pins the implementation contract, not the availability of these features in
V3.4. Studio UI owns `web/studio.js`, Studio styles, the SDK/adapter panel,
`web/wish-share.js` and `web/lineage.js`. The interfaces below are headless.
Physical NOTE4, physical camera scanning and production deployment are unverified.

## Discovery and errors

`GET /api/capabilities` and Agent `discover_capabilities` retain existing fields
and add:

```ts
v35: {
  version: 1
  sdk_migration: true
  adapter_governance: true
  imports: { declarative_share: true; project_preview: true }
}
```

Absent flags or unknown versions mean unsupported. Browser clipboard, camera
and image decoding additionally require feature detection and browser permission;
paste/link and short code remain usable without them. Browser adapter support
does not imply device or Worker egress.

New routes and V3.5 error branches return JSON
`{error: string, code: string, ...details}`. Missing session: 401
`AUTH_REQUIRED`; out of scope: 403 `FORBIDDEN`; missing target: 404 `NOT_FOUND`;
invalid fields: 400 `INVALID_REQUEST`; unsupported target/kind/ABI: 422
`UNSUPPORTED` (SDK-specific exceptions below). On 409 refresh or preview again;
never automatically replay a user decision. Existing success shapes stay intact.

## SDK and explicit migration

`web/note4-sdk.json` remains canonical; `capabilities.sdk` includes
`version` (SemVer), `abi`, `legacyAbi`, `compatibleAbis`, and
`abiMatrix: [{abi, status: 'current'|'compatible', since}]`.
ABI 4 is the V3.5 SDK target; ABI 3 stays supported and is inferred for
unversioned legacy JS. This is **not** an ND4A container ABI bump. A safe rename
keeps its shim on the older ABI for its supported lifetime; aliases include
`deprecatedSince` (SemVer) and `removeInAbi` (first ABI without that alias).
Unsupported ABIs are never silently retargeted. New works use the current ABI.
Source declaration is `spec.js.sdk_abi` (`js.sdk_abi` inside the spec), and
editable ND4A carries top-level `sdk_abi` in its manifest.

Finish Gate uses the existing `fix_hints` array (on a successful JS report or
its structured failure). SDK hints have:

```ts
type SdkHint = {
  code: 'SDK_UNKNOWN_API' | 'SDK_DEPRECATED_API' | 'SDK_REMOVED_API' | 'SDK_UNSUPPORTED_ABI'
  subject: string
  fix: string
  path?: string       // project path when known
  line?: number       // 1-based
  replacement?: string
  from_abi?: number
  to_abi?: number
}
```

Deprecation is advisory on the compatible ABI; removed/unknown members and
unsupported ABIs block. Adapter and layout hints retain their existing codes.
`web/sdk-compat.js` supplies runtime shims/status normalization, not mutations.

All paths below are under `/api/works/:id/sdk-migration`:

- `POST /preview` takes `{base_rev: number, to_abi: number}`. The exact saved
  JS revision must be current; only the current supported ABI is a migration
  target. No source edits, save, publish or green marking occurs. Response:

  ```ts
  {
    source_rev: number; from_abi: number; to_abi: number
    status: 'guidance' | 'verified' | 'blocked'
    requires_approval: true
    files: {path: string; line?: number}[]
    compatibility: {path: string; line?: number; api: string; replacement?: string}[]
    fix_hints: SdkHint[]
    evidence: 'not_checked' | 'finish_gate_passed' | 'finish_gate_failed' | 'verification_unavailable'
    migration_token?: string; expires_at?: number
  }
  ```

  Only a Finish Gate-passing candidate with no ambiguous rewrites gets a token.
  Unsupported source/target ABI returns 422 `SDK_UNSUPPORTED_ABI` with
  `fix_hints`. Revision conflict returns 409 `MIGRATION_STALE` with
  `current_rev`. Evidence is simulator/local evidence, not hardware validation.
- `POST /apply` takes only `{migration_token: string}`. Owner only, explicit
  confirmation, exact source revision and immutable verified candidate, bound
  to owner/work/current SDK registry; single use and expires in ten minutes.
  Success returns the updated work in the usual work shape with the next
  revision and `sdk_migration` record. It does not publish or upgrade a device.
  Changed revision/registry or used token: 409 `MIGRATION_STALE`; timed-out
  token: 409 `MIGRATION_EXPIRED`. Another owner's token is not disclosed.

The persisted last-applied `work.sdk_migration` record is:

```ts
{
  source_rev: number; from_abi: number; to_abi: number
  applied_fixes: {path: string; line?: number; api: string; replacement: string}[]
  diagnostics_digest: string // lowercase SHA-256 of the server's preview diagnostics
}
```

`project_wiki.sdk` can project `source_abi`, `current_abi`,
`registry_version?`, and retain its existing `abi`/version aliases where
present. `task.agent_state.sdk_migration` is the Agent's read-only,
revision-bound proposal using the same `source_rev`, `from_abi`, `to_abi`,
`files`, `compatibility` and `evidence` meanings. It contains no apply token
and grants no mutation authority.

Agent/server callers may import `inspectSdkMigration(work: {id, rev, spec}, toAbi): Promise<SdkMigrationInspection>` from `server/src/sdk-migration.ts`; it returns the same read-only inspection without a token or expiry.

## Declarative adapters

`capabilities.public_adapters` and Agent discovery are fed by the same registry
as the browser request matcher and Finish Gate. Keep existing fields:
`id, endpoint, path, method, auth, minIntervalMs, burst?, maxBytes, response`.
Add `kind: 'public'|'custom'`, `permission: 'browser-anonymous-read'`,
`freshMs`, `maxAgeMs` (total lifetime since last valid success), and explicit
query rules (`query`, map of permitted keys to value regex strings). Response
schema maps required JSON fields to primitive/array/object types.

Custom means a deploy-time, reviewed recipe, not a browser-provided URL, proxy,
credential or executable callback. No registration, permission-grant, cache
mutation or arbitrary fetch HTTP endpoint is exposed. Recipes narrow approved
HTTPS origin/path/query, GET only, no body, Accept-only headers, no credentials
or redirects, response size/schema limits, finite rate and cache limits.
Unregistered target, invalid query, or unknown permission fails closed.
Finish Gate uses offline fixtures, never live requests; discovery metadata
must not include cache bodies, secrets or user request URLs.

`web/public-adapters.js` exposes `PUBLIC_ADAPTERS`, `publicAdapter(request)`
and `adapterResponseMatches(adapter,text)`. `web/api-adapter.js` exposes
`createApiAdapter()`; for registered calls it returns
`{status, body, error, stale?, state, last_success_at?, adapter_id?}`.
`state` is `fresh | stale | expired | denied | unavailable`; times are Unix
milliseconds. The matching cache is browser-tab-only and keyed by the exact
adapter/request representation. All states preserve existing SDK status
normalization; `net.result(status)` continues to expose `{ok, stale, error}`.

| State | Data and UI action |
| --- | --- |
| `fresh` | Valid live response or fresh cache. No warning. |
| `stale` | Last valid response after freshness lapses or transient failure (including network/timeout, 408, 429, 5xx). Show stale icon; retry within limits. Never advance `last_success_at`. |
| `expired` | Cache past maximum age; no body. Retry within limits; continue offline without data. |
| `denied` | Target/permission not approved or permanent 4xx (not 408/429). No cached fallback; clear the matching entry on permanent rejection. Fix the request rather than retrying automatically. |
| `unavailable` | No usable cache and temporary failure, local rate limit, invalid/oversize response. No data; retry within limits. |

## References and confirmed imports

`web/share-reference.js`: keep legacy `shareReference(text, origin)` returning
`{link}`, `{code}` or `null`. New `typedShareReference(text, origin)` returns
`{kind:'declarative', ref:{link}|{code}}`,
`{kind:'project', ref:{link}}` or `null`. Project links, if present, are only
same-origin existing `/api/works/:id/project-bundle` download links, with normal
work authorization: sharing one does not give a recipient access. Transfer the
exported bundle file to other users. No project short codes, public source
links/QR, or declarative↔ES5 conversion. Files enter Studio directly; declarative
links/codes/clipboard/image QR/camera QR all go to the same Wish preview.
Focus-time clipboard offers require already-granted permission and never import.

Existing same-origin routes under `/api/note-next/shares`:

| POST | Input | Success |
| --- | --- | --- |
| `/create` | `{kind:'declarative', definition, ttlSeconds?, remix_receipt?}` | 201 `{link, studioLink, qrPayload, code, expiresAt, digest, ...identity}` |
| `/preview` | exactly one `{link}` or `{code}` | 200 `{image, digest, ...identity}`, 400×300 simulator PNG data URL |
| `/import` | exactly one `{link}` or `{code}`, after user confirms preview | 200 `{kind:'declarative', definition, digest, expiresAt, remix_receipt?, ...identity}` |
| `/revoke` | `{link}`, owner only | 200 `{revoked:true}` |

Create and revoke require a full owner session. A live same-origin reference
authorizes read/preview/import, not other owner operations. Declarative import
reads server state only; Wish writes an independent browser copy on confirmation,
without source state or device/auth bindings. No server confirm token is needed
on that path. Expired/revoked references reject with 410 `SHARE_GONE` (unknown
or purged references can be 404). Invalid origin or unknown permissions are
denied. Link syntax and `GET /api/note-next/shares/import` redirect stay the same.

Studio's existing `GET /api/works/:id/project-bundle` returns
`{bundle, revision}`. For any Studio import that creates a work:

- `POST /api/project-bundles/preview` takes exactly one of
  `{bundle}`, `{nd4a: string, title?}` (base64, editable JS only), or
  `{source: string, title?, sdk_abi?: number}` (ES5). It validates the artifact
  or source without creating a work and returns
  `{preview_token, digest, expires_at, title, lineage}`.
- `POST /api/project-bundles` takes only `{preview_token}` and returns
  HTTP 201 with the new work. The token is opaque, bound to the owner and the
  immutable validated digest, single-use and good for ten minutes. The confirmed
  content is exactly what was previewed; the client sends no replacement payload.
  Missing/used or changed preview: 409 `IMPORT_STALE`; expired preview: 409
  `IMPORT_EXPIRED`. Both require a fresh preview. Scoped grants may not import.
  Validation failures do not create works. Studio drag/drop and file/source paste
  use this path, not separate validators.
- The ZIP backup path `POST /api/import` uses the same gate:
  `POST /api/import/preview` takes the existing raw ZIP bytes, and
  `POST /api/import` confirms with JSON `{preview_token}`. Current and
  compatible SDK ABI are preserved on export/import, with no device bindings,
  private state or credentials in exported artifacts.

## Identity and provenance

```ts
type Identity = {
  lineageId: string     // stable node identity, not a bearer reference
  rootId: string        // stable across verified descendants
  parentId?: string     // immediate parent node
  generation: number    // root = 0
  ancestorIds?: string[]  // ordered oldest retained to nearest, excludes self and parent
  parentDigest?: string   // unchanged legacy field
  ancestors?: string[]    // unchanged legacy digest chain, oldest to nearest, excludes parent
}
type ImportLineage = Identity & {
  kind: 'nd4a' | 'source' | 'project'
  digest: string
  artifactId?: string
  source_abi: number    // resolved ABI at import; never rewritten by a later migration
}
```

Existing names `work.lineage`, `digest`, `parentDigest` and `ancestors`
stay unchanged; old records may lack the added fields. Digests and IDs are
lowercase 64-hex strings, but a content digest is not a node identity. Separate
shares can contain identical content without collapsing branches. Keep at most
five earlier ancestors plus the immediate parent; root identity and absolute
generation are retained even if the displayed chain is truncated. No endpoint
resolves a node ID to a private share, owner, source or secret.

A successful declarative import may return opaque `remix_receipt`; saved
copies retain it privately and submit it on a later create. The Worker derives
the new node and parent/root/ancestor metadata from the verified prior import,
not client-supplied digests. The receipt attests provenance of a copy already
imported; it does not reopen a revoked/expired link or carry the definition.
Existing create clients can still send optional `parentDigest` and
`ancestors` without a receipt; those are legacy display hints, not verified
parent identities. Verified roots must not be inferred from such hints. Local
project files without trusted ancestry establish a new root; imported files
can't claim a verified parent by supplying arbitrary digest fields. Declarative
Wish copies use `kind:'share'` and omit `source_abi` (no JS SDK involved).
