const slotCount = 3;
const lineageLimit = 256;
const token = value => typeof value === 'string' && /^[-a-zA-Z0-9_:.]{1,128}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const conflict = (message, code = 'GREEN_RING_STALE') => {
  throw Object.assign(new Error(message), {status: 409, code});
};

function identity({id, work_id, parent_id, studio_rev}) {
  if (!token(id) || !token(work_id) || (parent_id !== null && (!token(parent_id) || parent_id === id)) ||
      (studio_rev !== null && !positive(studio_rev))) throw new Error('Invalid green identity');
  return {id, work_id, parent_id, studio_rev};
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// A complete serialized generation is the commit record. A torn prefix
// cannot decode to a complete record; the previous bank is never written.
export function openOfflineGreenRing({device_id, storage, verify}) {
  if (!token(device_id)) throw new Error('Invalid simulator device identity');
  const empty = () => ({device_id, version: 0, active: null, slots: [null, null, null]});

  function revision(value) {
    const node = {identity: identity(value.identity), payload: value.payload};
    if (typeof node.payload !== 'string' || verify(node) !== true) throw new Error('Unverified green artifact');
    return node;
  }

  function decode(raw, bank) {
    if (typeof raw !== 'string') return null;
    try {
      const {device_id: owner, version, active, slots} = JSON.parse(raw);
      if (owner !== device_id || !positive(version) || version % 2 !== bank ||
          !Number.isInteger(active) || !Array.isArray(slots) || slots.length !== slotCount || !slots[active]) return null;
      const localRevs = new Set(), ids = new Set();
      const checked = slots.map(slot => {
        if (slot === null) return null;
        const node = revision(slot);
        if (!positive(slot.local_rev) || slot.local_rev > version || localRevs.has(slot.local_rev) ||
            ids.has(node.identity.id)) throw new Error('Invalid green slot');
        localRevs.add(slot.local_rev);
        ids.add(node.identity.id);
        return {local_rev: slot.local_rev, ...node};
      });
      const record = {device_id, version, active, slots: checked};
      return JSON.stringify(record) === raw ? record : null;
    } catch {
      return null;
    }
  }

  function recover() {
    const banks = [storage.readBank(0), storage.readBank(1)];
    const [a, b] = banks.map(decode);
    return (a && (!b || a.version > b.version) ? a : b) ?? empty();
  }

  function snapshot(record = recover()) {
    const node = record.slots[record.active];
    return {source: 'simulator', device_id, supported: true, ring_version: record.version,
      slots: record.slots.map((entry, slot) => entry && {slot, local_rev: entry.local_rev, identity: entry.identity}),
      active_slot: record.active, active_identity: node?.identity ?? null, last_green_rev: node?.local_rev ?? null};
  }

  function expected(record, version, activeId) {
    if (version !== record.version || activeId !== (record.slots[record.active]?.identity.id ?? null)) {
      conflict('Green ring changed');
    }
  }

  function commit(record) {
    const bank = record.version % 2, bytes = JSON.stringify(record);
    storage.writeBank(bank, bytes);
    if (storage.readBank(bank) !== bytes) throw new Error('Incomplete green ring write');
    return snapshot(record);
  }

  function advance(record) {
    if (!positive(record.version + 1)) throw new Error('Green ring generation exhausted');
    record.version++;
  }

  function install(candidate, {expected_ring_version, expected_active_id}) {
    const next = revision(candidate); // The download must finish and verify before writing either bank.
    const record = recover();
    expected(record, expected_ring_version, expected_active_id);
    const found = record.slots.findIndex(slot => slot?.identity.id === next.identity.id);
    if (found >= 0) {
      const {identity, payload} = record.slots[found];
      if (!equal(identity, next.identity) || payload !== next.payload) conflict('Immutable green identity mismatch', 'GREEN_IDENTITY_MISMATCH');
      return select(record, found);
    }
    let slot = record.slots.indexOf(null);
    if (slot < 0) {
      // A rollback does not make the active slot evictable, even if it is oldest.
      slot = record.slots.reduce((oldest, entry, index) => index !== record.active &&
        (oldest < 0 || entry.local_rev < record.slots[oldest].local_rev) ? index : oldest, -1);
    }
    advance(record);
    record.slots[slot] = {local_rev: record.version, ...next};
    record.active = slot;
    return commit(record);
  }

  function select(record, slot) {
    if (record.active === slot) return snapshot(record);
    advance(record);
    record.active = slot;
    return commit(record);
  }

  function switchSlot({expected_ring_version, expected_active_id, slot, target_id}) {
    const record = recover();
    expected(record, expected_ring_version, expected_active_id);
    if (!Number.isInteger(slot) || !record.slots[slot] || record.slots[slot].identity.id !== target_id) {
      conflict('Green slot changed');
    }
    return select(record, slot);
  }

  function active() {
    const record = recover();
    const entry = record.slots[record.active];
    return entry ? {identity: entry.identity, payload: entry.payload} : null;
  }

  return {snapshot: () => snapshot(), active, install, switchSlot};
}

export function planGreenSync(device, studio, ancestors = []) {
  const local = identity(device), remote = identity(studio);
  const heads = {device_head: local.id, studio_head: remote.id};
  const blocked = reason => ({status: 'conflict', reason, ...heads, base_id: null, allowed_actions: []});
  if (local.work_id !== remote.work_id) return blocked('different_work');
  if (ancestors.length > lineageLimit) throw new Error('Green lineage limit exceeded');
  const nodes = new Map();
  for (const item of [local, remote, ...ancestors.map(identity)]) {
    if (item.work_id !== local.work_id) continue;
    if (nodes.has(item.id) && !equal(nodes.get(item.id), item)) throw new Error('Conflicting green identity');
    nodes.set(item.id, item);
  }

  function chain(head) {
    const ids = new Set();
    for (let node = head; node; node = nodes.get(node.parent_id)) {
      if (ids.has(node.id)) throw new Error('Cyclic green lineage');
      ids.add(node.id);
    }
    return ids;
  }

  const localChain = chain(local), remoteChain = chain(remote);
  const base = [...localChain].find(id => remoteChain.has(id));
  if (!base) return blocked('no_common_ancestor');
  const plan = {...heads, base_id: base};
  if (local.id === remote.id) return {status: 'in_sync', ...plan, allowed_actions: []};
  if (base === local.id) return {status: 'studio_ahead', ...plan, allowed_actions: ['push']};
  if (base === remote.id) return {status: 'device_ahead', ...plan, allowed_actions: ['pull']};
  return {status: 'conflict', reason: 'diverged', ...plan, allowed_actions: ['push', 'pull']};
}

export function reconcileGreenSync(ring, studio, ancestors, decision) {
  const snapshot = ring.snapshot(), device = ring.active();
  if (!device || snapshot.active_identity?.id !== device.identity.id) conflict('No stable device head', 'SYNC_STALE');
  const plan = planGreenSync(device.identity, studio.identity, ancestors);
  if (decision.expected_device_head !== plan.device_head || decision.expected_studio_head !== plan.studio_head ||
      decision.base_id !== plan.base_id) conflict('Updated sync plan required', 'SYNC_STALE');
  if (!plan.allowed_actions.includes(decision.action)) conflict('Sync action unavailable', 'SYNC_UNAVAILABLE');
  if (decision.action === 'pull') {
    return {action: 'pull', proposal: device, expected_studio_head: plan.studio_head, base_id: plan.base_id};
  }
  return {action: 'push', snapshot: ring.install(studio, {expected_ring_version: snapshot.ring_version,
    expected_active_id: plan.device_head})};
}
