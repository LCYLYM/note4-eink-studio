# V3.4 paired NOTE4 publish and sync API

This is the Studio integration contract, not a statement of firmware support. All routes below are same-origin JSON, use the existing paired-device owner session, and reject work-scoped grants. `GET /api/devices`, `POST /api/devices/:id/install`, and `POST /api/usb/observed` retain their legacy contracts. New routes use `/api/devices/:id` as their prefix. Field names below are wire names; fields marked `?` are omitted when unavailable.

## Discover support

`GET /api/devices` adds at most an optional `device_sync` field per device:

```ts
type Transport = 'wifi' | 'usb'
type Support = {
  supported: boolean
  reason?: 'NOT_PAIRED_FOR_TRANSPORT' | 'FIRMWARE_UNSUPPORTED' | 'STORAGE_UNSUPPORTED'
  max_bytes?: number
  package_abis?: number[]
  sdk_abis?: number[]
  resumable?: boolean
}
type DeviceSync = {
  version: 1
  wifi: { publish: Support; sync: Support }
  usb: { publish: Support; sync: Support }
}
```

An absent field, unrecognized version, or missing capability means unsupported for V3.4. Support is explicit, based on paired identity and reported firmware/storage capabilities, not a firmware version guess. This contract requires verified atomic activation for publish; old firmware may still use legacy install but must not be represented as supporting the new flow. Wi-Fi support is not the same as being online: a paired compatible offline device can queue a publish. USB support is not the same as browser readiness: the UI also needs Web Serial permission, a connected port and a matching device identity. Capability alone is not a hardware acceptance result. Unsupported operations return HTTP 409 with `code: "UNSUPPORTED"` and optional `reason`; they do not silently fall back.

## Check and publish an exact revision

Both POSTs use `{work_id: string, rev: number, transport: Transport}`. No implicit latest revision and no client-provided build or manifest.

- `POST /publish/preflight` is read-only. Returns HTTP 200 for a valid authorized target, including blocked targets, with:

```ts
type Diagnostic = {
  check: 'revision' | 'green' | 'size' | 'sdk' | 'adapter' | 'transport'
  status: 'pass' | 'blocked' | 'not_checked'
  code: string
  message?: string
}
type PublishManifest = {
  format: 'note4.publish/1'
  work_id: string
  rev: number
  build_id: string
  byte_length: number
  sha256: string       // lowercase hex over the complete ND4A bytes
  package_abi: number
  sdk_abi?: number    // JS only
}
type Preflight = {
  ok: boolean
  device_id: string
  work_id: string
  rev: number
  transport: Transport
  current_rev: number
  last_green_rev: number | null
  diagnostics: Diagnostic[]
  artifact?: Omit<PublishManifest, 'build_id' | 'sha256'> & {max_bytes: number}
}
```

The revision must be the current saved revision of that work and have an exact green gate record. A previous green revision does not make the current draft green; restore and verify it as a current revision before publishing. The server checks the compiled package size against both platform and device limits, package/SDK ABI, registered adapter requirements, and transport support. A blocked or unchecked required diagnostic means `ok: false`. Non-JS SDK and adapter checks pass as not applicable. No build or command is created by preflight.

- `POST /publish` additionally requires `request_id: string` (client-generated UUID). For a new ID the server rechecks preflight against the exact tuple before enqueueing. An identical replay returns the original publish, even if the work subsequently changed; reusing the ID for another tuple returns 409 `IDEMPOTENCY_CONFLICT`. Returns HTTP 201 on creation or 200 on replay, with the publish snapshot below. A stale revision returns 409 `REVISION_CONFLICT`; other gate failures return 409 `PREFLIGHT_BLOCKED`. Both include `preflight`; unsupported transport uses `UNSUPPORTED` and may include `preflight`.
- `GET /publish/:publish_id` returns the same snapshot. Poll only while tracking an operation; no new global poll is required.

```ts
type Publish = {
  publish_id: string
  command_id: string
  device_id: string
  transport: Transport
  manifest: PublishManifest
  artifact_url?: string
  stage: 'queued' | 'transferring' | 'written' | 'running' | 'failed'
  transfer?: {received_bytes: number; total_bytes: number; resumable: boolean}
  error?: {code: string; message?: string}
  updated_at: number  // Unix milliseconds
}
```

- **Queued**: the exact immutable build/command exists; no device write implied.
- **Transferring**: bytes are going to staging storage. Optional byte progress is the acknowledged offset, never proof of installation. If resumable, resume against the same command and manifest at the device-confirmed offset; retrying the POST is a lookup, not a second install. A disconnect is not by itself a terminal failure.
- **Written**: device acknowledged a complete, verified and durably staged package; not proof that the app ran.
- **Running**: device acknowledged activation of the matching command/build. This is a successful install receipt, not a live runtime heartbeat.
- **Failed**: terminal rejection/failure for this command. A new explicit attempt uses a new `request_id`. No stage may advance on a mismatched or stale receipt.

Wi-Fi reuses the assigned install command and artifact download. USB returns `artifact_url` and uses the existing serial begin/chunk/commit transport; resume uses the same publish and negotiated offset. The browser reports device evidence through `POST /api/usb/observed` with its existing `{device_id, command_id, status}` or `{device_id, command_id, error}` contract. On V3.4 commands, serial `status` may additionally report `sha256` and `received_bytes`; only same-command/build evidence advances the new snapshot. Do not send the terminal `error` form for a resumable disconnect. An interruption before verified activation leaves a complete previous app available; receipt retries must not repeat activation. The device verifies length, digest and embedded package identity/ABI before activation. A successful HTTP download or browser upload alone never maps to written/running.

## Inspect and reconcile sync

`GET /sync?work_id=<id>&transport=wifi|usb` observes the current snapshots and does not change either side. A missing device snapshot is `null`, not an empty state. A source draft is not a device sync revision.

```ts
type SyncHead = {
  rev: number                // verified Studio revision associated with this head
  artifact_sha256: string
  state_sha256: string       // digest of the bounded, app-owned sync snapshot
  receipt?: {publish_id: string; stage: Publish['stage']; updated_at: number}
}
type SyncSnapshot = {
  device_id: string
  work_id: string
  transport: Transport
  status: 'unavailable' | 'in_sync' | 'studio_ahead' | 'device_ahead' | 'conflict'
  reason?: 'UNSUPPORTED' | 'NO_DEVICE_SNAPSHOT' | 'NO_GREEN_REVISION'
  studio: SyncHead | null
  device: SyncHead | null
  base: SyncHead | null
  sync_token?: string
  allowed_actions: ('push' | 'pull')[]
  pending?: {request_id: string; action: 'push' | 'pull'}
}
```

Compare both heads to the last acknowledged common base: equal heads are in sync; one-sided changes are ahead; divergent changes on both sides (including unequal established heads with no common base) are a conflict. Never compare timestamps to pick a winner. Only show actions listed in `allowed_actions`: `push` means keep the verified Studio revision/state on the device, `pull` means keep the verified device head/state in Studio. Conflict resolution is an explicit selection of one of these actions, not an automatic overwrite or merge. Pull records the device revision and receipt and updates its separate synced state; it does not overwrite the Studio source draft or turn an unknown artifact into a green revision. Unknown/unverified heads and incompatible state schemas cannot be applied. Choosing neither leaves both copies unchanged.

`POST /sync` takes `{work_id, transport, action: "push" | "pull", sync_token, request_id}`. All fields are required. `sync_token` is the opaque token returned by GET and binds the exact observed heads/base, device, work and transport. Duplicate `request_id` with identical payload is idempotent. A changed snapshot returns HTTP 409 `SYNC_STALE` with `snapshot`; refresh and ask again rather than replaying a stale choice. A different payload with the same ID returns 409 `IDEMPOTENCY_CONFLICT`. Returns the same snapshot with status 200 for a completed reconciliation or 202 with `pending` until the selected transport acknowledges it. The common base does not advance until acknowledgement. The application state is bounded, schema-compatible app data only; device bindings, credentials, credentials embedded in source, and unrelated state are not part of the exchange.

Malformed requests return 400; missing session or denied ownership returns 401/403; unknown publish IDs return 404. Error JSON uses `{error: string, code: string}` plus the optional payloads described above. The UI should branch on `code`, `stage`, `status`, and `allowed_actions`, not on message text.

## Scope vs green-ring

`/sync` reconciles the installed app and bounded app-owned state. It uses `push` / `pull` and the `sync_token` returned by `GET /sync`. The [offline green ring](offline-green-ring.md) models simulator-only logical slots; physical devices report it unsupported in V3.4. It uses its own `expected_*` / `base_id` fields and simulator plans, not a `/sync` token. Never show both decisions in one prompt.

## Transport implementation status

The new flow is enabled only on explicitly capable local simulated devices. Existing physical firmware has no verified end-to-end digest/resume/state exchange contract and is not enabled. The reference target verifies and atomically exchanges one journal record supplied by its local storage adapter; this is not evidence of flash power-loss recovery. USB reports `resumable: false` and restarts at zero. Wi-Fi supports byte ranges on assigned artifacts. Legacy paths remain separate.

For the transport harness, `/api/device/state-sync` uses device authentication on Wi-Fi; `/api/devices/:id/sync/usb` uses the paired owner's serial bridge on USB. GET with `work_id` returns a pending push with the expected device head, target head, state, manifest and artifact URL; the target checks its head and verifies the package before applying. Device POST reports `{work_id, publish_id, state, state_seq, ack_request_id?}` plus `boot_id` and `connection_epoch` on Wi-Fi. Assign a positive safe-integer `state_seq` when capturing a report (including acknowledgements), persist it across installs and reconnects for each device/work/transport, and reuse it on retries. Older reports and conflicting reports with the same sequence return `409 SYNC_STALE`. The sender must opt in only app-owned fields. `state` is `{schema, values}` and limited to 64 KiB in canonical JSON. Studio reads and seeds its separately synced state via `/api/devices/:id/sync/state?transport=…` (GET also takes `work_id`; POST takes `{work_id, publish_id, state}`). These are transport/state exchange routes, not additional conflict choices.
