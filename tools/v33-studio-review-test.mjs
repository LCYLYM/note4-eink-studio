import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
const program = source.slice(0, source.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '');
const sharedLocal = new Map();
function harness() {
  let time = 1800000000000, timerId = 0;
  class Clock extends Date { static now() { return time; } }
  const timers = new Map(), elements = new Map(), handlers = new Map(), session = new Map();
  const messages = [], calls = [], counters = {runs: 0, renders: 0};
  const storage = map => ({getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value)});
  const classList = {add() {}, remove() {}};
  const document = {hidden: false, activeElement: {tagName: 'BODY'}, body: {insertAdjacentHTML() {}, classList},
    documentElement: {classList}, querySelector: key => elements.get(key) ?? null, querySelectorAll: () => [],
    getElementById: id => elements.get('#' + id), addEventListener: (type, fn) => handlers.set(type, fn),
    removeEventListener: type => handlers.delete(type)};
  const exports = runInNewContext(program + `
    tell = message => messages.push(message);
    render = () => { counters.renders++; };
    run = async () => { counters.runs++; };
    history = async () => {};
    ({S, ACTS, agentWorkspaceHtml, agentRepairHtml, watchFollowUp, stopFollow, notifyFollowUpOutcome,
      captureAgentView, readAgentView, restoreAgentView, scheduleRepairExpiry, setApi: fn => { api = fn; }});`,
    {TextEncoder, Date: Clock, document, localStorage: storage(sharedLocal), sessionStorage: storage(session),
      window: {addEventListener() {}}, Note4USB: EventTarget, createSimHardwareVoice: () => ({}), messages, counters,
      setTimeout: (fn, delay) => { timers.set(++timerId, {fn, delay, at: time + delay}); return timerId; },
      clearTimeout: id => timers.delete(id), clearInterval() {}});
  const {S} = exports;
  S.view = 'app'; S.user = {id: 'owner'};
  S.work = {id: 'one', rev: 8, spec: {title: 'test', js: {source: 'var n = 1;', files: {'main.js': 'var n = 1;'}}}};
  S.task = {id: 'task', work_id: 'one', state: 'completed', agent_state: {follow_up: {
    target: {work_id: 'one', revision: 8, evidence: 'wasm'}, status: 'pending',
    observe_until: time + 120000, next_check_at: time + 1000}}};
  S.tasks = [S.task]; S.agentTab = 'recovery'; S.agentOpen = true;
  exports.setApi(async (...args) => { calls.push(args); return S.task; });
  const tick = async () => {
    assert.ok(timers.size, 'expected a scheduled check');
    const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
    timers.delete(id); time = timer.at; await timer.fn();
  };
  const visible = async hidden => { document.hidden = hidden; await handlers.get('visibilitychange')?.(); await Promise.resolve(); };
  const proposal = () => {
    S.task.state = 'paused';
    delete S.task.agent_state.follow_up;
    S.task.agent_state.repair = {proposal_id: 'candidate-1', target: {work_id: 'one', revision: 8}, status: 'pending',
      requires_approval: true, expires_at: time + 60000, proposed_at: time, evidence: 'finish_gate_passed',
      files: [{path: '<view>.js', action: 'edit'}], diagnostics: [
        {kind: 'symbol', path: '<view>.js', line: 4, symbol: '<state>', related_paths: ['state.js']},
        {kind: 'UNKNOWN_CODE', path: 'private', line: 1}]};
    return S.task.agent_state.repair;
  };
  return {...exports, document, elements, handlers, session, messages, calls, counters, timers, tick, visible, proposal,
    nextTimer: () => [...timers.values()].sort((a, b) => a.at - b.at)[0],
    advance: delta => { time += delta; }, now: () => time};
}

// Hidden pages do not poll or publish outcomes, and resume exactly one request.
{
  const h = harness();
  h.watchFollowUp(h.S.task);
  await h.visible(true);
  assert.equal(h.timers.size, 1, 'only the independent expiry remains while hidden');
  h.advance(10000);
  let resolve;
  h.setApi((...args) => { h.calls.push(args); return new Promise(done => { resolve = done; }); });
  await h.visible(false);
  await h.visible(true); await h.visible(false);
  assert.equal(h.calls.length, 1, 'visibility toggles never overlap checks');
  resolve({...h.S.task, agent_state: {follow_up: {...h.S.task.agent_state.follow_up, status: 'verified'}}});
  await Promise.resolve(); await Promise.resolve();
  assert.equal(h.S.task.agent_state.follow_up.status, 'verified');
  assert.equal(h.messages.length, 1);
  assert.equal(h.timers.size, 0, 'terminal outcomes clear polling and deadline timers');
  assert.equal(h.calls[0].length, 1, 'observation is GET only');
  const reloaded = harness();
  reloaded.notifyFollowUpOutcome(reloaded.S.task, h.S.task);
  assert.equal(reloaded.messages.length, 0, 'a reload cannot repeat an already announced outcome');
}
{
  const h = harness();
  h.watchFollowUp(h.S.task);
  let resolve;
  h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.tick();
  await h.visible(true);
  resolve({...h.S.task, agent_state: {follow_up: {...h.S.task.agent_state.follow_up, status: 'blocked'}}});
  await pending;
  assert.equal(h.S.task.agent_state.follow_up.status, 'pending', 'hidden in-flight outcomes are deferred');
  assert.equal(h.messages.length, 0);
  assert.equal(h.timers.size, 1, 'hidden in-flight checks retain only the expiry timer');
}

// Browser regression: an unresolved GET must not keep expired controls visible.
{
  const h = harness(), original = h.S.task;
  h.watchFollowUp(original);
  let resolve;
  h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.tick();
  await h.tick(); // The independent deadline fires while the HTTP promise is unresolved.
  assert.match(h.agentWorkspaceHtml(), /观察已结束/);
  assert.doesNotMatch(h.agentWorkspaceHtml(), /data-act="stopFollowUp"/);
  assert.equal(h.timers.size, 0);
  resolve({...original, agent_state: {follow_up: {...original.agent_state.follow_up, status: 'blocked'}}});
  await pending;
  assert.equal(h.S.task, original);
  assert.equal(h.messages.length, 0);
}

// Navigation, replacement and deadline paths reject late snapshots and never extend the window.
for (const invalidate of [h => { h.stopFollow(); h.S.work = {...h.S.work, id: 'two'}; },
  h => { h.S.work.rev++; }, h => { h.advance(120000); }]) {
  const h = harness(), original = h.S.task;
  h.watchFollowUp(original);
  let resolve;
  h.setApi(() => new Promise(done => { resolve = done; }));
  const pending = h.tick();
  invalidate(h);
  resolve({...original, agent_state: {follow_up: {...original.agent_state.follow_up, status: 'blocked'}}});
  await pending;
  assert.equal(h.S.task, original);
  assert.equal(h.timers.size, 0);
  assert.equal(h.messages.length, 0);
}
{
  const h = harness();
  h.S.task.agent_state.follow_up.observe_until = h.now() + 2000;
  h.watchFollowUp(h.S.task);
  await h.tick();
  assert.equal(h.calls.length, 0, 'no request starts at or beyond the observation deadline');
  assert.equal(h.timers.size, 0);
  assert.match(h.agentWorkspaceHtml(), /观察已结束/);
}
{
  const h = harness();
  h.watchFollowUp(h.S.task);
  h.setApi(async () => { throw Error('offline'); });
  await h.tick();
  assert.equal(h.nextTimer().delay, 10000);
  await h.tick();
  assert.equal(h.nextTimer().delay, 20000);
  assert.equal(h.messages.length, 0, 'backoff does not spam toasts');
}

// Only a current, checked, unexpired candidate can be explicitly approved.
{
  const h = harness(), p = h.proposal();
  const html = h.agentRepairHtml(h.S.task);
  assert.match(html, /批准并应用/);
  assert.match(html, /&lt;view&gt;\.js:4/);
  assert.match(html, /&lt;state&gt;/);
  assert.doesNotMatch(html, /UNKNOWN_CODE|private/);
  h.setApi(async (...args) => {
    h.calls.push(args);
    return args[1] === 'POST' ? {...h.S.task, agent_state: {repair: {...p, status: 'applied', applied_revision: 9}}}
      : {...h.S.work, rev: 9};
  });
  await h.ACTS.approveRepair({dataset: {proposal: p.proposal_id}});
  assert.equal(h.S.work.rev, 9);
  assert.equal(h.S.task.state, 'paused', 'approval must not auto-resume the model');
  assert.equal(h.S.task.agent_state.repair.status, 'applied');
  assert.equal(h.calls[0][0], '/ai/tasks/task/repair/approve');
  assert.equal(h.calls[0][2].base_rev, 8);
  assert.equal(h.calls[0][2].proposal_id, 'candidate-1');
  assert.equal(h.calls.filter(c => c[1] === 'POST').length, 1);
  assert.equal(h.counters.runs, 1);
}
for (const status of ['pending', 'guidance']) {
  const h = harness(), p = h.proposal(); p.status = status;
  if (status === 'guidance') assert.doesNotMatch(h.agentRepairHtml(h.S.task), /approveRepair/);
  h.setApi(async (...args) => { h.calls.push(args); return {...h.S.task, agent_state: {repair: {...p, status: 'rejected'}}}; });
  await h.ACTS.rejectRepair({dataset: {proposal: p.proposal_id}});
  assert.equal(h.S.work.rev, 8);
  assert.equal(h.S.task.agent_state.repair.status, 'rejected');
  assert.equal(h.calls.length, 1, 'reject never reloads or writes work');
  assert.equal(h.calls[0][0], '/ai/tasks/task/repair/reject');
}
for (const invalidate of [h => { h.S.work.rev++; }, h => { h.advance(60000); },
  h => { h.S.task.agent_state.repair.evidence = 'finish_gate_failed'; },
  h => { h.S.task.agent_state.repair.proposal_id = 'replacement'; },
  h => { h.S.task.agent_state.repair.status = 'guidance'; },
  h => { h.elements.set('#source', {readOnly: false, value: 'unsaved source'}); }]) {
  const h = harness(); h.proposal(); invalidate(h);
  await h.ACTS.approveRepair({dataset: {proposal: 'candidate-1'}});
  assert.equal(h.calls.length, 0, 'stale, unchecked, replaced or dirty proposals cannot write');
}
for (const replace of [h => { h.S.work = {...h.S.work, id: 'two'}; },
  h => { h.S.task.agent_state.repair.proposal_id = 'replacement'; }]) {
  const h = harness(); h.proposal();
  let resolve;
  h.setApi((...args) => { h.calls.push(args); return new Promise(done => { resolve = done; }); });
  const pending = h.ACTS.rejectRepair({dataset: {proposal: 'candidate-1'}});
  await h.ACTS.rejectRepair({dataset: {proposal: 'candidate-1'}});
  assert.equal(h.calls.length, 1, 'double activation submits one decision');
  const original = h.S.task; replace(h);
  resolve({...original, agent_state: {repair: {...original.agent_state.repair, status: 'rejected'}}});
  await pending;
  assert.equal(h.S.task, original, 'a late decision cannot replace another project/proposal');
  assert.equal(h.messages.length, 0);
}
{
  const h = harness(), p = h.proposal();
  h.setApi(async (...args) => {
    h.calls.push(args);
    if (args[1] === 'POST') throw Object.assign(Error('stale'), {status: 409});
    return {...h.S.task, agent_state: {repair: {...p, proposal_id: 'replacement'}}};
  });
  await h.ACTS.approveRepair({dataset: {proposal: p.proposal_id}});
  assert.equal(h.S.task.agent_state.repair.proposal_id, 'replacement');
  assert.equal(h.S.work.rev, 8);
  assert.equal(h.calls.filter(c => c[1] === 'POST').length, 1, '409 never retries a decision automatically');
}

// Reload restores session-only metadata for this account/work/revision, without stealing typing focus.
{
  const h = harness();
  const focus = {id: 'agentTab-recovery', tagName: 'BUTTON', focus() { h.document.activeElement = this; }};
  h.elements.set('#agentMount', {contains: node => node === focus});
  const disclosure = {open: true};
  let scroll = 120;
  h.elements.set('#agentPanel', {get scrollTop() { return scroll; },
    set scrollTop(value) { scroll = disclosure.open ? value : 0; }});
  h.elements.set('#agentTab-recovery', focus);
  h.elements.set('.agent-contracts', disclosure);
  h.document.activeElement = focus;
  h.captureAgentView();
  const saved = h.readAgentView();
  assert.equal(saved.scroll, 120);
  assert.equal(saved.focus, focus.id);
  assert.doesNotMatch([...h.session.values()][0], /var n|source|prompt|credential/);
  h.elements.get('#agentPanel').scrollTop = 0;
  disclosure.open = false; // Browser reload starts with a collapsed, non-scrollable disclosure.
  h.document.activeElement = {tagName: 'BODY'};
  h.restoreAgentView(saved);
  assert.equal(h.elements.get('#agentPanel').scrollTop, 120, 'reopen disclosures before restoring browser-clamped scroll');
  assert.equal(h.document.activeElement, focus);
  const prompt = {tagName: 'TEXTAREA', id: 'prompt'};
  h.document.activeElement = prompt;
  h.restoreAgentView(saved);
  assert.equal(h.document.activeElement, prompt);
  h.S.work.rev++;
  assert.equal(h.readAgentView(), null);
  h.S.work.rev--; h.S.user.id = 'another';
  assert.equal(h.readAgentView(), null);
}
console.log('V3.3 Studio PASS: hidden/navigation/revision/deadline/reload guards, deduped outcomes, candidate approve/reject, stale proposals, unsaved edits and late responses.');
