# Offline green slots and sync

The simulator contract models three **logical** green slots, not a claim
about flash capacity or the firmware's existing two-install staging files.
An active slot has one local revision and a lineage identity
`{id,work_id,parent_id,studio_rev}`. Identity IDs are immutable content/revision
identifiers; Studio revision numbers and device-local revision numbers are
separate. `last_green_rev` is the selected local revision, not a Studio
revision. Null slots are empty. `ring_version` is the durable generation.

In the simulator, install verifies the artifact before writing. It fills
the lowest empty slot, then evicts the oldest inactive slot. Switching
preserves slot contents. The storage adapter writes a complete generation
to the inactive bank, then reads it back. On reopen, the newest complete,
verified generation wins; torn writes leave the prior active slot and its
`last_green_rev` intact. This model assumes that the inactive bank can be
written without affecting the other bank. App-owned runtime data is not
part of this artifact journal and is not modified by a switch.

## Studio endpoints

- `GET /api/devices/:id/green-ring` is owner-scoped. Currently it returns
  `{source:"device",device_id,supported:false,reason:"firmware_unsupported"}`
  for both USB and Wi-Fi devices. Firmware does not report a three-slot ring.
  Do not infer slots, capacity, or rollback support from installations or
  browser history. A local simulator snapshot has `source:"simulator"` and
  must never appear as a device report.
- `POST /api/devices/:id/green-ring/switch` (also used for rollback) takes
  `{expected_ring_version,expected_active_id,slot,target_id}`. All tokens
  must match the observed generation and identities, otherwise conflict (409).

The switch route is **unsupported (409, `GREEN_RING_UNSUPPORTED`)** for
physical devices in this release and never queues a command.

## Sync inspection and decisions

Studio has one sync UI contract: paired-device `GET /api/devices/:id/sync?work_id=<id>&transport=wifi|usb`
and `POST /api/devices/:id/sync` (see the V3.4 paired-device publish/sync
contract). GET is the source of `studio`, `device`, `base`, `allowed_actions`
and the opaque `sync_token`; POST echoes that token with the selected
`action: "push"|"pull"`, `work_id`, `transport`, and `request_id`.
Do not synthesize actions or tokens from the green-ring snapshot. There is
no separate `/green-ring/sync` endpoint.

The simulator's lineage planner returns its own bounded `SyncPlan` with
`device_head`, `studio_head`, `base_id`, conflict reason and
`allowed_actions`. The simulator decision must echo the exact head and base
IDs; these are not wire tokens. An unrelated work or unproven ancestry
cannot be reconciled. Pull is a Studio proposal, not a source overwrite or a
green result. Neither a simulator snapshot nor a sync plan is a physical
action receipt.
