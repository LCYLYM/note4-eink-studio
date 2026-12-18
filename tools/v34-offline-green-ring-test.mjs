import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createLocalAgent} from '../shared/unified-app/local-agent.mjs';
import {openOfflineGreenRing, planGreenSync, reconcileGreenSync} from '../shared/unified-app/offline-green-ring.mjs';
import seed from '../shared/unified-app/water-tracker-v1.json' with {type: 'json'};

const sha = value => createHash('sha256').update(value).digest('hex');
function artifact(app, parent = null, studio_rev = null, work_id = 'water') {
  const payload = JSON.stringify(app), parent_id = parent?.identity.id ?? null;
  const id = sha(JSON.stringify([work_id, parent_id, studio_rev, payload]));
  return {identity: {id, work_id, parent_id, studio_rev}, payload};
}
const verify = ({identity: {id, work_id, parent_id, studio_rev}, payload}) =>
  id === sha(JSON.stringify([work_id, parent_id, studio_rev, payload]));

function disk(previous = [null, null]) {
  const banks = [...previous];
  const storage = {readBank: bank => banks[bank], writeBank: (bank, bytes) => { banks[bank] = bytes; }};
  return {banks, storage, boot: () => openOfflineGreenRing({device_id: 'fixture', storage, verify})};
}
const expected = ({ring_version, active_identity}) =>
  ({expected_ring_version: ring_version, expected_active_id: active_identity?.id ?? null});
const install = (ring, node) => ring.install(node, expected(ring.snapshot()));
function select(ring, slot) {
  const snapshot = ring.snapshot();
  return ring.switchSlot({...expected(snapshot), slot, target_id: snapshot.slots[slot].identity.id});
}
const a = artifact(seed, null, 1);
const goal = value => ({...seed, params: {...seed.params, dailyTarget: {...seed.params.dailyTarget, default: value}}});
const b = artifact(goal(9), a, 2), c = artifact(goal(10), b, 3), d = artifact(goal(11), c, 4);
const drive = disk(), ring = drive.boot();
assert.equal(ring.snapshot().last_green_rev, null);
for (const node of [a, b, c]) install(ring, node);
assert.equal(ring.snapshot().source, 'simulator');
assert.equal(select(ring, 0).last_green_rev, 1);
const baseline = ring.snapshot();

for (const operation of [current => install(current, d), current => select(current, 2)]) {
  const complete = disk(drive.banks);
  const committed = operation(complete.boot());
  const nextBank = committed.ring_version % 2, record = complete.banks[nextBank];
  for (let offset = 0; offset < record.length; offset++) {
    const reboot = disk(drive.banks);
    reboot.storage.writeBank = (bank, bytes) => { reboot.banks[bank] = bytes.slice(0, offset); };
    assert.throws(() => operation(reboot.boot()), /Incomplete green ring write/);
    assert.deepEqual(reboot.boot().snapshot(), baseline);
    assert.deepEqual(reboot.boot().active(), a);
  }
  for (let repeat = 0; repeat < 3; repeat++) {
    const reboot = disk(drive.banks);
    const interrupted = {...d, payload: d.payload.slice(0, d.payload.length - 1 - repeat)};
    assert.throws(() => install(reboot.boot(), interrupted), /Unverified green artifact/);
    assert.deepEqual(reboot.banks, drive.banks);
    reboot.storage.writeBank = (bank, bytes) => { reboot.banks[bank] = bytes; throw Error('power lost after commit'); };
    assert.throws(() => operation(reboot.boot()), /power lost after commit/);
    assert.deepEqual(reboot.boot().snapshot(), committed);
    assert.equal(reboot.boot().active().identity.id, committed.active_identity.id);
  }
}

const after = install(ring, d);
assert.deepEqual(after.slots.map(slot => slot.identity.id), [a.identity.id, d.identity.id, c.identity.id]);
assert.equal(after.last_green_rev, 5);
assert.deepEqual(install(ring, d), after);
assert.throws(() => ring.switchSlot({...expected(baseline), slot: 2, target_id: c.identity.id}), {code: 'GREEN_RING_STALE'});
assert.throws(() => ring.switchSlot({...expected(after), slot: 1, target_id: b.identity.id}), {code: 'GREEN_RING_STALE'});
assert.deepEqual(ring.snapshot(), after);
console.log('ok offline green ring: three slots, deterministic eviction, stale switch, truncated downloads, every torn-write offset and restart after commit');

let official = {app: seed, data: null, previous: null};
const local = createLocalAgent({seed, offlineHistory: true, now: () => 0, store: {
  read: () => official, write: next => { official = next; }
}});
local.dispatch({type: 'WRITE'});
local.dispatch({type: 'PARAM', key: 'dailyTarget', value: 11});
local.dispatch({type: 'PREVIEW'});
assert.equal(local.dispatch({type: 'CONFIRM'}).phase, 'saved');
const tweak = artifact(official.app, a);
assert.equal(JSON.parse(tweak.payload).params.dailyTarget.default, 11);

const lineage = [a.identity, b.identity];
const plan = (device, studio, evidence = lineage) => planGreenSync(device.identity, studio.identity, evidence);
const fixture = disk().boot();
install(fixture, a);
assert.equal(plan(a, a).status, 'in_sync');
assert.equal(plan(a, c).status, 'studio_ahead');
assert.equal(plan(tweak, a).status, 'device_ahead');
assert.deepEqual(plan(tweak, c, [...lineage].reverse()), plan(tweak, c));
assert.equal(plan(tweak, c, []).reason, 'no_common_ancestor');
assert.equal(plan(tweak, artifact(seed, null, 1, 'other')).reason, 'different_work');
assert.throws(() => planGreenSync({...a.identity, parent_id: tweak.identity.id}, tweak.identity), /Cyclic/);
install(fixture, tweak);
const divergence = plan(tweak, c);
assert.equal(divergence.status, 'conflict');
assert.equal(divergence.base_id, a.identity.id);
assert.deepEqual(divergence.allowed_actions, ['push', 'pull']);
const decision = (plan, action) => ({expected_device_head: plan.device_head, expected_studio_head: plan.studio_head, base_id: plan.base_id, action});
assert.throws(() => reconcileGreenSync(fixture, d, lineage, decision(divergence, 'push')), {code: 'SYNC_STALE'});
assert.throws(() => reconcileGreenSync(fixture, c, lineage, {...decision(divergence, 'pull'), base_id: b.identity.id}), {code: 'SYNC_STALE'});
assert.throws(() => reconcileGreenSync(fixture, c, [], decision(plan(tweak, c, []), 'push')), {code: 'SYNC_UNAVAILABLE'});
assert.deepEqual(reconcileGreenSync(fixture, c, lineage, decision(divergence, 'pull')),
  {action: 'pull', proposal: tweak, expected_studio_head: c.identity.id, base_id: a.identity.id});
assert.deepEqual(fixture.active(), tweak);
assert.equal(reconcileGreenSync(fixture, c, lineage, decision(divergence, 'push')).snapshot.active_identity.id, c.identity.id);
assert.deepEqual(fixture.active(), c);
assert.equal(plan(c, c).status, 'in_sync');
assert.throws(() => reconcileGreenSync(fixture, c, lineage, decision(divergence, 'push')), {code: 'SYNC_STALE'});
console.log('ok offline sync: local tweak lineage, both directions, deterministic divergence, explicit decision, stale/replayed decisions and unknown ancestors');
