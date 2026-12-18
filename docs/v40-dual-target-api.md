# V4.0 dual-target API contract

This is an implementation contract, not a support announcement. SDK/packaging
owns the unified project validation, target build and preview records, package
verification and portable import/export. Studio owns `studio.js`, CSS and the
presentation. Agent/Wiki consumes the read-only inspection below. The device
path owns firmware capability and authenticated device acknowledgements. No
SDK kit, archive, proprietary headers or credentials are checked in or served.

## Discovery and keys

`GET /api/capabilities` and Agent `discover_capabilities` retain all existing
fields and add `v40: {version: 1, targets: TargetCapability[]}`:

```ts
type Target = 'note4-nd4a' | 'next-zxa'
type TargetKey = {work_id: string; rev: number; target: Target}
type TargetCapability = {
  target: Target
  supported: boolean
  reason?: 'TOOLCHAIN_UNAVAILABLE' | 'TOOLCHAIN_MISMATCH' | 'TARGET_DISABLED'
  toolchain?: Record<string, string>
  sdk_version: string
  generator_revision?: string   // present on supported Next and unified NOTE4 inspection
}
type Screen = {
  width: number; height: number; grays: number
  pixel_format: 'gray4' | 'gray2-msb'; stride_bytes: number
}
```

Missing `v40`, unknown version, unlisted target, or `supported:false` means
unavailable for new target builds. A supported target means the pinned build
backend is available, **not** that a given work, preview, device or transport
supports it. The NOTE4 screen is 400×300, 16 grays, `gray4`, 200 bytes per row
for its packed frame. The V4.0 Next preview profile is 480×800, four grays,
`gray2-msb`, 120 bytes per row. Coordinates are zero based; bounds are
`0 ≤ x < width`, `0 ≤ y < height`.

The legacy SDK version comes from `web/note4-sdk.json` (currently 4.0.0,
compatible SDK ABIs 3 and 4; ND4A container ABI is separate). Next pins the M3
build chain: NOTE App SDK **0.5.1** / package ABI **note-app-4**, ESP-IDF
**5.5.6**, Xtensa GNU **esp-14.2.0_20260121** for ESP32-S3, ELF Loader
**2.1.0**, and Emscripten **4.0.15**. The Next `toolchain` keys are
`esp_idf`, `xtensa_gnu`, `elf_loader`, `emscripten`; a version mismatch is
not a fallback build. Record actual pins on every build. See
[M3 comparison](m3-abc-comparison.md) and `tools/m3-run-host.mjs`.

## One Studio work, explicit opt-in

The additive field is `spec.unified_project?: UnifiedProject` on an existing
`spec.kind:'js'` work:

```ts
type UnifiedProject = {
  version: 1
  profile: 'daily-counter/v1' | 'game/v1' | 'cockpit/v1'
  definition: Record<string, unknown>
}
```

`definition` is the authoritative shared model, interpreted only by the named
versioned, server-registered profile. For `daily-counter/v1` this is the
validated declaration in `shared/unified-app/schema.json` and `validate.mjs`,
including both declaration targets `note4-legacy` and `note-next` (not the API
target names). The other two profile IDs are reserved for the registered
benchmark models; reject a profile until its schema and both target
generators exist. Target source is generated from that model by the registered
lowerings; raw compiler flags, SDK paths and arbitrary target source are not
accepted in this field. `spec.js` remains the compatibility projection for
legacy readers; generated NOTE4 `source`/ `files` are not separately editable in
the unified mode. An ordinary ES5 work without this field stays `note4-nd4a`
only; no source inference or ES5↔C/C++ translation.

- `GET /api/works/:id` returns the existing work, including the optional
  field. `POST /api/works` with `{spec: {...existingJsSpec, unified_project}}`
  creates a new unified work at its first revision. For a new benchmark use its
  explicit registered definition in the same POST; no second Studio or
  separate work identity.
- `PATCH /api/works/:id` with `{base_rev, spec}` updates the validated
  unified definition and regenerates the legacy projection in the same saved
  revision. An owner can opt an existing work in only by explicitly submitting
  a complete valid definition and `confirm_unified: true` on the first PATCH;
  older revisions retain the original ES5 work. A legacy PATCH cannot silently
  drop the field or overwrite the generated projection on a unified work.
  Return `409 UNIFIED_CONFIRM_REQUIRED` for a missing first confirmation,
  `409 REVISION_CONFLICT` for a stale `base_rev`, and
  `422 UNSUPPORTED_PROFILE` for an unregistered profile.

The authorized `GET /api/benchmarks` returns the canonical starter in a separate `dual_target_starters` array (the legacy `benchmarks` list is unchanged). `GET /api/benchmarks/water-tracker-dual` returns the entry directly: `{id:'water-tracker-dual', title, unified_project}`, without generated source or SDK files.

## Build, evidence and read-only inspection

```ts
type Check = {
  id: string; status: 'pass' | 'fail' | 'not_checked'; code?: string; message?: string
}
type Evidence = {
  target: Target
  rev: number
  level: 'static' | 'simulated' | 'browser_wasm' | 'native_device'
  checks: Check[]
  digest: string          // SHA-256 of the complete artifact, not a frame or source digest
  recorded_at: number    // Unix milliseconds
}
type BuildRecord = TargetKey & {
  build_id: string
  sdk_version: string
  toolchain: Record<string, string>
  source_digest: string
  generator_revision?: string   // present on new Next and unified NOTE4 builds
  artifact: {
    format: 'nd4a' | 'zxa'; digest: string; byte_length: number
    artifact_url: string
    package_abi: number | 'note-app-4'
    sdk_abi?: number
    payloads?: {elf_sha256: string; wasm_sha256: string}
  }
  built_at: number
}
type TargetInspection = TargetKey & {
  capability: TargetCapability
  screen: Screen
  build: BuildRecord | null
  evidence: Evidence | null
  deliverable: boolean
  reason?: 'WORK_TARGET_UNAVAILABLE' | 'BUILD_STALE' | 'NO_BUILD' | 'NO_NATIVE_EVIDENCE' | 'CHECKS_BLOCKED'
  last_green_rev?: number
  migration?: {source_rev: number; from_abi: number; to_abi: number; diagnostics_digest: string}
  rollback?: {source_rev: number; requires_approval: true}
  semantic_state?: {schema_version: number; digest: string}
}
```

Each build binds the exact source digest, toolchain, SDK and immutable package.
Only one current build record exists per key; immutable build IDs remain
separate. Next cache reuse additionally requires the live generator revision
(a SHA-256 fingerprint of generator, renderer, and fonts); preflight binds
it and the builder echoes it on output. Unified NOTE4 builds bind a digest of the
currently generated ES5 and rebuild from the saved model, not the old generated
source. An older or unversioned build for either generated target is
stale and does not provide active evidence. Re-running build on the same
saved revision produces a new build ID with fresh evidence. A different
artifact digest never inherits evidence. Use lowercase
64-hex SHA-256 digests. ND4A uses the existing `compile` path and validates
header, length, package/SDK ABI and digest. ZXA uses the pinned SDK's dual
build, pack and verifier workflow: validate the full package and both
manifest-referenced payloads (native Xtensa ELF and browser Wasm). A build is
not a publish and does not mark the target green.

Evidence is joined by `{work_id, rev, target}` and the matching build
`artifact.digest`. `static` is a package/compile check; `simulated` is local
execution (including legacy device WASM or handoff simulation);
`browser_wasm` is actual execution of the ZXA's browser payload;
`native_device` requires authenticated, target-matched physical device
execution, with firmware, panel, transport, digest and regression results
recorded alongside it. Package validation, Chrome replay, a transfer or a
successful stage receipt alone is **not** hardware proof. Only matching,
passing native evidence for the required checks permits `deliverable:true`.
Unsupported or missing evidence must not be displayed as pass. A controlled
bench run may gather the first hardware evidence; ordinary publish never
defeats the deliverability gate to gather it.

Agent imports `inspectTargetState(work: {id, rev, spec}, target: Target):
Promise<TargetInspection>` and type `TargetInspection` from
`server/src/target-state.ts`. The function is read-only: project metadata and
exact-key observations in, a snapshot out; no builds, tokens, persistence or
device operations. `semantic_state` is an optional schema version and digest
of the shared semantic model, not a private app-store dump. `last_green_rev`
is the most recent local pass for that target at or before the inspected
revision. `migration` is a revision-bound summary and `rollback` is an
advisory historical candidate. Agent/Wiki can project these fields under
their exact-key target maps; existing legacy green/migration fields do not
create Next evidence. See [Agent state](agent-state.md).

### Work routes

Use same-origin authorized requests under
`/api/works/:id/targets/:target`. For POSTs below the body includes the exact
saved `rev`; work and target come from the path. Responses include the full
`TargetKey`, `screen` and nullable `evidence`; structured failures after the
key is authorized include `snapshot: TargetInspection` when available.

| Route | Input | Success |
| --- | --- | --- |
| `GET ?rev=<rev>` | exact saved revision, including historical | `200 TargetInspection` |
| `POST /build/preflight` | `{rev}` | `200 TargetInspection & {checks, build_token?, expires_at?}`; no build, token only for an eligible current revision |
| `POST /build` | `{rev, build_token}` | `201 TargetInspection` for the built revision, `200` for a matching existing build record |
| `POST /preview` | `{rev, build_id?}`; if supplied, `build_id` must match the selected exact-key record | `200 TargetInspection & {preview}`; no workflow mutation token or implicit build |

Artifacts use same-origin `GET /api/builds/:build_id/artifact` and the URL
returned by the record. Authorize access against that build's work and target
(or its assigned paired-device command for transport); filenames alone are
not authority. Unavailable targets never return some other target's preview
or bytes. Existing NOTE4 build/preview routes remain compatible.

### Preview renderer

```ts
type Preview =
  | {status: 'ready'; renderer: 'note4_vm' | 'next_browser_wasm';
     image: string; artifact_url: string}
  | {status: 'unsupported'; reason: 'WORK_TARGET_UNAVAILABLE' | 'BUILD_STALE' | 'NO_BUILD' |
     'PREVIEW_RUNTIME_UNAVAILABLE' | 'REPLAY_FAILED'}
```

`image` is a bounded PNG data URL at the exact dimensions in `screen`.
Next V4.0 exposes a verified **frame snapshot**, not executable Wasm bytes
for Studio to instantiate, not an iframe document, and not a live key API.
Use a frame produced by the exact artifact's Next browser replay; if no
trusted replay runner or matching frame is available, report unsupported.
Next ready responses carry matching `browser_wasm` evidence; NOTE4 VM
responses carry matching `simulated` evidence. Never reuse the NOTE4 VM or
its canvas as Next output. The Studio may display both real frames side by
side only if each target independently reports a ready frame.

The Next runner follows `tools/m3-replay-wasm.mjs`. The M3 runner's private
origin mounts `/sdk/zxa.js` (`readZxa`), `/sdk/app-abi.js` (call offsets and
budgets), `/sdk/app-preview-wasm.js` (loader dependency) and
`/packages/<variant>-v<version>` (whole ZXA bytes, not raw Wasm). These are
runner-local URLs, not Studio endpoints; the authorized Studio artifact URL
is the build record's `artifact_url` above. The runner calls
`WebAssembly.instantiate(pkg.module)` on the verified package's module and
uses exports `memory`, `note_app_buffer` and `note_app_run`. The little-endian
host call uses `ABI_VERSION`, `CALL_SIZE`, `layout_generation:1`, and
`pixel_format:2`; width/height and screen_width/screen_height are all set to
the appropriate 480×800 bounds. Require frame flags `3`, strictly increasing
`frame_id`, 1 through `PIXEL_BLOCKS` full-width bands at x=0 that cover
y=0..799 contiguously, 120-byte stride, and pixel offsets within
`PIXEL_BYTES`. Two-bit pixels are packed most-significant first, 0 black to
3 white. Handle at most one serial request per callback and enforce RX/TX
budgets. Simulated services are isolated clock, bounded app-owned storage
and package assets; no arbitrary network or browser permissions are granted.

Daily-counter replay acceptance requires all five `evidence.checks` IDs to
pass: `daily-counter.cold-start`, `daily-counter.increment`,
`daily-counter.undo`, `daily-counter.readable-content` (definition title,
metric and progress labels, count/target, optional hint, and the ordered
action labels with the correct focus match rendered glyphs), and
`daily-counter.visible-count-change` (the entire number line and filled cup
cells show 0, then 1, then 0). The water starter shows eight outlined cells at
target 8. The starter clamps goals to 1–24, reflows up to eight cups per row
(9 becomes 5+4), and fills up to the goal even when the count reaches 999.
The readable-content case also checks that blank rows separate the header,
metric, number line, progress label, cups, hint, and action rows, with blank
margins around the frame. The real-kit regression replays all 24 goals,
including full and over-goal gauges, with the last action focused.
Both runtimes compare actual frame pixels to expected text, not merely
frame coverage or a pixel delta. A failed, absent, or `not_checked` case
blocks replay acceptance even when an image is available. Older evidence
without the two visual IDs does not pass. Rebuild older bars-only packages
without editing the saved revision. These checks never replace native-device evidence.

The count and target use one 48 px Inter 4.1 SemiBold line on both targets
(34×48 glyph cells, 4-bit coverage, SIL OFL 1.1). Regenerate the subset with
`python3 tools/build-counter-display.py > shared/unified-app/counter-display.mjs`
using Pillow 12.0.0. The script pins the upstream font and notice hashes. Next
renders the full 48 px source cell at 4:3 scale to give digits about 48 px of
visible height, and quantizes it to four framebuffer grays. Other labels still use the
coarse 16×16 bitmap. The app-quality branch's face 4 is not embedded because
its Avenir Next Demi Bold bitmaps have no redistribution notice in the repo.

For a private local run, activate ESP-IDF 5.5.6 (ESP32-S3) and Emscripten
4.0.15, then configure `NOTE_SDK_ROOT` to the unpacked **read-only C/C++
SDK 0.5.1 outside the repo**, and `NOTE_NEXT_CHROME` to the Chrome binary.
Run `node tools/v40-next-kit-test.mjs`; optionally set
`NOTE_NEXT_EVIDENCE_DIR` to an existing private directory outside the repo
to retain the packages, PNGs, and evidence. Studio's local development
server uses the same private binding when configured. The Worker still
requires a private `NEXT_TARGET` deployment; no kit files are served or
included in the repo. The kit's `local-ref/simulator/device.py` is an HTTP
NOTE4 consumer simulator, not a Next hardware transport.

## Publish, update and rollback

`GET /api/devices` may add `device.v40: {version:1, targets:[{target,
transport, supported, reason?, max_bytes?}]}` (`transport:'wifi'|'usb'`).
Missing entries mean unsupported. The server uses authenticated paired
firmware/transport capabilities and actual compatibility, never just the
device label. Offline compatibility does not prove readiness; USB still
requires the matching authorized port and device. Existing device routes
and the V3.4 legacy/simulator flows retain their contracts.

The scoped routes are `POST /api/devices/:id/target-publish/preflight`,
`POST /api/devices/:id/target-publish`, and
`GET /api/devices/:id/target-publish/:publish_id`.

- Preflight takes `{work_id, rev, target, transport, action}` where
  `action:'install'|'update'|'rollback'`. Returns
  `200 TargetInspection & {ok, device_id, transport, action, checks,
  publish_token?, expires_at?}`. Only a verified, deliverable artifact and
  compatible destination get a token. Install and update require the current
  saved revision; rollback instead selects an explicit previously activated
  artifact of the same work/target, not merely an older revision number.
  All actions check exact artifact identity, ABI, size, and state compatibility.
  Unknown state compatibility blocks rather than resetting private state.
- Confirm takes the same tuple plus `{publish_token, request_id}`, where
  `request_id` is a client-generated UUID. Returns `201` once or `200` for
  identical replay, with `{work_id, rev, target, screen, evidence, device_id,
  transport, action, publish_id, command_id, stage, build, updated_at,
  transfer?, error?}`. GET returns the same snapshot. Stages and optional
  transfer/error shapes follow [the paired-device contract](device-sync-api.md).
  Tokens bind the observed installed head as well as the selected artifact,
  device and transport. A changed head requires new preflight and consent.

Install/update/rollback use atomic activation, preserve the previous complete
package on interruption, and advance the per-target installed head only on
matching device acknowledgement. Rollback never changes the Studio draft,
never touches the other target and does not overwrite incompatible state.
Simulator receipts remain simulated, including offline interruption tests.

## Share and import

Existing V3.5 Wish clipboard/link/short code/QR shares remain declarative,
with `remix_receipt` and lineage identity unchanged. Do not extend their
bearer references to executable packages. Package artifact links remain
authorized downloads; exporting the file does not give the recipient work
or device access. Neither path exports device bindings, credentials or
private runtime state.

- Legacy `.nd4a`, standalone ES5, project bundles and legacy ZIPs remain
  independently importable through the existing [V3.5 preview/confirm
  routes](v35-sdk-adapters-lineage-api.md). Existing compatible editable
  ND4A imports produce a new NOTE4 work. The original standalone artifact
  still runs through the legacy path; no Next build or evidence is inferred.
  Unified project ZIPs use the same ZIP preview/confirm routes and carry the
  validated `spec.unified_project`; confirming creates a new work, not new
  build evidence. Serialized artifact claims, approvals and evidence are not
  trusted. For either ZIP kind the existing preview returns its lineage and
  an additional `targets: Target[]` (eligible work formats, not device support).
- `POST /api/target-imports/preview?target=next-zxa` accepts raw `.zxa`
  bytes (not a URL), owner-only; requires available pinned package verifier.
  Returns `200 {work_id:null, target, rev:null, screen, evidence:null, digest, preview_token,
  expires_at, package_abi, checks}`. Static package checks are shown in
  `checks`; there is no work revision to which to bind Evidence.
  `POST /api/target-imports` takes `{target, preview_token}` and returns
  `201 {import_id, work_id:null, target, rev:null, screen, evidence:null, digest, package_abi,
  artifact_url}`. This is an independent, authorized **package-only** import,
  not new editable source, a trusted native receipt, or a publish token.
  Its immutable file is served to the owner at
  `GET /api/target-imports/:import_id/artifact`. Shared-project editing requires
  the unified model, not reverse compilation of a binary.

## Tokens and errors

All new mutations are full-owner only; an Agent/work-scoped grant may read
the exact work within its scope but receives no confirmation token. New
tokens use the V3.5 opaque, single-use, ten-minute convention. Build binds
owner, work, revision, target, source and toolchain pins; publish additionally
binds the destination, action, prior head and artifact digest; import binds
owner, target and verified bytes. Imports have no saved revision before
confirmation (`rev:null` on package-only import); a caller cannot swap bytes,
target or the owner with a token. Check and consume atomically with the
authorized mutation; resolving an identical publish `request_id` is a lookup,
not re-authorization or a second install.

Use the V3.5 envelope `{error, code, ...details}`: 400 `INVALID_REQUEST`,
401 `AUTH_REQUIRED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`; 422 `UNSUPPORTED`
for unavailable targets/format (optional `reason`). Inspect/preflight can
instead report unsupported normally without a token. For HTTP 409:

| Code | Meaning / next action |
| --- | --- |
| `REVISION_CONFLICT` | Requested current revision no longer matches; reload `current_rev`. |
| `BUILD_STALE` / `BUILD_EXPIRED` | Exact tuple/pins changed, token used or missing, or expired; preflight again. |
| `PREVIEW_STALE` | Supplied build ID differs from the current record for the exact key; refresh inspection. |
| `PUBLISH_STALE` / `PUBLISH_EXPIRED` | Preflight no longer matches device/head/artifact or token cannot be used; preflight again. |
| `PREFLIGHT_BLOCKED` | A required check is unavailable or failed; see `snapshot` and `checks`. |
| `IDEMPOTENCY_CONFLICT` | A publish request ID was already used for a different tuple. |
| `IMPORT_STALE` / `IMPORT_EXPIRED` | Invalidated/used/expired preview; preview again. |
| `UNIFIED_CONFIRM_REQUIRED` | Explicit owner approval is needed before replacing existing ES5 with the model's generated projection. |

No request automatically retries a stale user decision. No physical NOTE4,
physical NOTE Next, camera or production validation is implied by this
contract.
