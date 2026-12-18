export type GreenIdentity = {id: string; work_id: string; parent_id: string | null; studio_rev: number | null};
export type GreenSlot = {slot: 0 | 1 | 2; local_rev: number; identity: GreenIdentity};
export type SupportedGreenRing =
    {source: 'device' | 'simulator'; device_id: string; supported: true; ring_version: number;
     slots: [GreenSlot | null, GreenSlot | null, GreenSlot | null]; active_slot: GreenSlot['slot'] | null;
     active_identity: GreenIdentity | null; last_green_rev: number | null};
export type GreenRingSnapshot =
  | {source: 'device'; device_id: string; supported: false; reason: 'firmware_unsupported'}
  | SupportedGreenRing;

export type GreenSwitch = {expected_ring_version: number; expected_active_id: string | null;
  slot: GreenSlot['slot']; target_id: string};
export type SyncDecision = {expected_device_head: string; expected_studio_head: string;
  base_id: string; action: 'push' | 'pull'};
export type SyncPlan =
  | {status: 'in_sync' | 'studio_ahead' | 'device_ahead'; base_id: string | null; device_head: string; studio_head: string;
     allowed_actions: ('push' | 'pull')[]}
  | {status: 'conflict'; reason: 'diverged' | 'no_common_ancestor' | 'different_work';
     base_id: string | null; device_head: string; studio_head: string; allowed_actions: ('push' | 'pull')[]};

export type GreenArtifact = {identity: GreenIdentity; payload: string};
type GreenExpected = Pick<GreenSwitch, 'expected_ring_version' | 'expected_active_id'>;
export type OfflineGreenRing = {
  snapshot(): SupportedGreenRing;
  active(): GreenArtifact | null;
  install(candidate: GreenArtifact, expected: GreenExpected): SupportedGreenRing;
  switchSlot(expected: GreenSwitch): SupportedGreenRing;
};
export function openOfflineGreenRing(options: {device_id: string;
  storage: {readBank(bank: number): string | null; writeBank(bank: number, bytes: string): void};
  verify(artifact: GreenArtifact): boolean}): OfflineGreenRing;
export function planGreenSync(device: GreenIdentity, studio: GreenIdentity, ancestors?: GreenIdentity[]): SyncPlan;
export function reconcileGreenSync(ring: OfflineGreenRing, studio: GreenArtifact, ancestors: GreenIdentity[],
  decision: SyncDecision): {action: 'push'; snapshot: SupportedGreenRing} |
    {action: 'pull'; proposal: GreenArtifact; expected_studio_head: string; base_id: string};
