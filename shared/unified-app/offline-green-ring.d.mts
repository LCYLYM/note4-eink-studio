export type GreenIdentity = {id: string; work_id: string; parent_id: string | null; studio_rev: number | null};
export type GreenSlot = {slot: 0 | 1 | 2; local_rev: number; identity: GreenIdentity};
export type GreenRingSnapshot =
  | {source: 'device'; device_id: string; supported: false; reason: 'firmware_unsupported'}
  | {source: 'device' | 'simulator'; device_id: string; supported: true; ring_version: number;
     slots: [GreenSlot | null, GreenSlot | null, GreenSlot | null]; active_slot: GreenSlot['slot'] | null;
     active_identity: GreenIdentity | null; last_green_rev: number | null};

export type GreenSwitch = {expected_ring_version: number; expected_active_id: string | null;
  slot: GreenSlot['slot']; target_id: string};
export type SyncDecision = {expected_device_head: string; expected_studio_head: string;
  base_id: string; action: 'push' | 'pull'};
export type SyncPlan =
  | {status: 'in_sync' | 'studio_ahead' | 'device_ahead'; base_id: string | null; device_head: string; studio_head: string;
     allowed_actions: ('push' | 'pull')[]}
  | {status: 'conflict'; reason: 'diverged' | 'no_common_ancestor' | 'different_work';
     base_id: string | null; device_head: string; studio_head: string; allowed_actions: ('push' | 'pull')[]};
