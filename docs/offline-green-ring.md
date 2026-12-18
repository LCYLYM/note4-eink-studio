# Offline green slots and sync

The simulator contract models three **logical** green slots, not a claim
about flash capacity or the firmware's existing two-install staging files.
An active slot has one local revision and a lineage identity
`{id,work_id,parent_id,studio_rev}`. Identity IDs are immutable content/revision
identifiers; Studio revision numbers and device-local revision numbers are
separate. `last_green_rev` is the selected local revision, not a Studio
revision. Null slots are empty. `ring_version` is the durable generation.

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
- `POST /api/devices/:id/green-ring/sync` takes
  `{expected_device_head,expected_studio_head,base_id,choose:"device"|"studio"}`
  to resolve a divergence explicitly. Head and common ancestor IDs must
  match; an unrelated work or unproven ancestry cannot be reconciled.
  No conflict decision implicitly marks device content green in Studio.

The two POST routes are **unsupported (409)** for physical devices in this
release, and never queue a firmware command. Use the simulator locally to
exercise offline switching and reconciliation; neither its snapshot nor
its sync plan is a physical action receipt.
