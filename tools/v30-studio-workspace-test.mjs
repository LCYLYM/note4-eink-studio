import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
const elements = new Map(), handlers = new Map(), messages = [], timers = new Map();
let timerId = 0;
const classList = {add() {}, remove() {}};
const document = {
  activeElement: null,
  body: {insertAdjacentHTML() {}, classList}, documentElement: {classList},
  querySelector: selector => elements.get(selector) ?? null, querySelectorAll: () => [],
  getElementById: id => elements.get('#' + id),
  addEventListener: (type, fn) => handlers.set(type, fn),
  removeEventListener: type => handlers.delete(type),
};
const {S, ACTS, agentWorkspaceHtml, renderAgentWorkspace, appHtml, watchFollowUp, stopFollow, setApi} = runInNewContext(
  source.slice(0, source.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
  tell = text => messages.push(text);
  ({S, ACTS, agentWorkspaceHtml, renderAgentWorkspace, appHtml, watchFollowUp, stopFollow, setApi: fn => { api = fn; }});`,
  {TextEncoder, document, window: {addEventListener() {}}, Note4USB: EventTarget,
    createSimHardwareVoice: () => ({}), messages,
    setTimeout: (fn, delay) => { timers.set(++timerId, {fn, delay}); return timerId; },
    clearTimeout: id => timers.delete(id), clearInterval() {}});
S.work = {id: 'one', rev: 8, last_green_rev: 7, spec: {title: '测试', js: {
  source: 'var level = 1;', files: {'main.js': 'var level = 1;', '<notes>.md': '边界说明'},
}}};
S.view = 'app';
S.tasks = [{id: 'old', work_id: 'one', state: 'paused', error: 'MODEL_TRUNCATED',
  plan: [{id: 'a', title: '保留<按键>', verify_case: '按键有效', status: 'doing'}]}];
// An unrelated active task must not replace this project's own persisted status.
S.task = {id: 'other', work_id: 'other', state: 'running'};
let html = agentWorkspaceHtml();
assert.match(html, /待修复/);
assert.match(html, /保留&lt;按键&gt;/);
assert.match(html, /aria-expanded="false"/);
assert.doesNotMatch(html, /<notes>/);
S.agentTab = 'project';
html = agentWorkspaceHtml();
assert.match(html, /&lt;notes&gt;\.md/);
assert.match(html, /2 个文件/);
S.task = {...S.tasks[0], state: 'running'};
S.agentTab = 'recovery';
html = agentWorkspaceHtml();
assert.doesNotMatch(html, /data-act="resumeTask"|data-rev="last_green"/);
S.task.state = 'paused';
html = agentWorkspaceHtml();
assert.match(html, /data-act="resumeTask" data-id="old"/);
assert.match(html, /已验证版本 v7/);
S.task.plan = [null, {title: 'invalid', status: 'constructor'}];
S.agentTab = 'plan';
assert.doesNotThrow(agentWorkspaceHtml);
assert.match(agentWorkspaceHtml(), /还没有制作计划/);

S.task.agent_state = {
  round: 5,
  plan: [{title: '验收', verify_case: 'legacy', acceptance: '正文<不越界>', status: 'done'}],
  context: {used_tokens: 3500, budget_tokens: 10000, compactions: 2, pinned: true, deduped_tokens: 1200},
  project_wiki: {revision: 7, purpose: '<script>purpose</script>', documents: [{path: '<notes>.md'}, {path: 'removed.md'}],
    contracts: [{kind: 'symbol', from: '<view>.js', to: 'state.js', line: 3, symbol: '<state>'},
      {kind: 'UNKNOWN_PRIVATE_KIND', from: 'bad.js', to: 'hidden.js', line: 1}]},
  changeset: {base_rev: 7, revision: 8, status: 'rejected', files: [{path: '<main>.js', action: 'edit'}]},
  checkpoint: {revision: 8, at: Date.now()},
  recovery: [{round: 5, at: Date.now(), kind: 'model_retry', code: 'INTERNAL_RAW_VALUE'},
    {round: 5, kind: '<script>unknown</script>'}, {round: 5, kind: 'constructor'}],
};
assert.match(agentWorkspaceHtml(), /正文&lt;不越界&gt;/);
S.agentTab = 'wiki';
html = agentWorkspaceHtml();
assert.match(html, /&lt;script&gt;purpose&lt;\/script&gt;/);
assert.match(html, /历史快照/);
assert.match(html, /去重约 1.2K/);
assert.match(html, /1 处文件关联/);
assert.match(html, /&lt;view&gt;\.js:3/);
assert.match(html, /&lt;state&gt;/);
assert.doesNotMatch(html, /UNKNOWN_PRIVATE_KIND|hidden\.js/);
assert.match(html, /Wiki 已固定至上轮/);
assert.match(html, /压缩 2 次/);
assert.match(html, /约 35%/);
assert.match(html, /value="3500" max="10000"/);
assert.match(html, /data-path="removed.md" disabled/);
S.work.project_wiki = {revision: 8, purpose: 'current wiki', documents: [], files: [
  {path: 'main.js', role: 'code', last_changed_round: 4},
]};
assert.match(agentWorkspaceHtml(), /current wiki/);
assert.doesNotMatch(agentWorkspaceHtml(), /历史快照/);
S.agentTab = 'project';
html = agentWorkspaceHtml();
assert.match(html, /第 4 轮修改/);
assert.match(html, /未应用/);
assert.match(html, /&lt;main&gt;\.js/);
S.agentTab = 'recovery';
html = agentWorkspaceHtml();
assert.match(html, /已保存 v8/);
assert.match(html, /重试模型调用/);
assert.doesNotMatch(html, /INTERNAL_RAW_VALUE|unknown|constructor/);
S.task.agent_state.context.budget_tokens = 0;
S.agentTab = 'wiki';
assert.doesNotMatch(agentWorkspaceHtml(), /<progress/);
S.agentTab = 'plan';

// Completed-task follow-up is a bounded read-only observer, not another Agent run.
S.agentTab = 'plan';
S.task.state = 'completed';
S.task.agent_state.follow_up = {target: {work_id: 'one', revision: 8, evidence: 'wasm'},
  status: 'pending', last_known: 'engine_busy', observe_until: Date.now() + 120000, next_check_at: Date.now() + 1000};
assert.match(agentWorkspaceHtml(), /复核中/);
assert.match(agentWorkspaceHtml(), /停止复核/);
const requests = [];
setApi(async (...args) => {
  requests.push(args);
  return {...S.task, agent_state: {...S.task.agent_state, follow_up: {...S.task.agent_state.follow_up, status: 'verified', last_known: 'confirmed'}}};
});
watchFollowUp(S.task);
assert.equal(timers.size, 2, 'polling and the independent observation deadline are scheduled');
const [timer, scheduled] = [...timers][0];
assert.equal(scheduled.delay, 5000, 'even overdue checks never hammer the endpoint');
timers.delete(timer);
await scheduled.fn();
assert.equal(requests.length, 1);
assert.deepEqual(requests[0], ['/ai/tasks/old'], 'no model task or mutation is submitted');
assert.equal(timers.size, 0, 'confirmed outcome stops polling');
assert.equal(handlers.has('visibilitychange'), false, 'terminal outcomes remove the visibility observer');
assert.match(agentWorkspaceHtml(), /复核通过/);
S.task.agent_state.follow_up.status = 'blocked';
S.task.agent_state.follow_up.last_known = '<RAW_INTERNAL_CODE>';
S.task.agent_state.follow_up.proposal = {action: 'review_repair', requires_approval: true};
assert.match(agentWorkspaceHtml(), /准备修复请求/);
assert.doesNotMatch(agentWorkspaceHtml(), /RAW_INTERNAL_CODE/);
const prompt = {value: '已写好自己的要求', focus() {}};
elements.set('#prompt', prompt);
ACTS.reviewFollowUp();
assert.equal(prompt.value, '已写好自己的要求', 'repair proposals never overwrite unsent text');
prompt.value = '';
ACTS.reviewFollowUp();
assert.match(prompt.value, /检查 v8/);
assert.equal(requests.length, 1, 'repair proposal only prefills; the user must explicitly send');
S.task.agent_state.follow_up.target.revision = 7;
assert.doesNotMatch(agentWorkspaceHtml(), /data-act="reviewFollowUp"|data-act="stopFollowUp"/);
S.task.agent_state.follow_up.target.revision = 8;
S.task.agent_state.follow_up.status = 'pending';
watchFollowUp(S.task);
const [pendingId, pendingTimer] = [...timers][0];
timers.delete(pendingId);
let resolveRequest;
setApi(() => new Promise(resolve => { resolveRequest = resolve; }));
const pending = pendingTimer.fn();
const before = S.task;
stopFollow();
resolveRequest({...S.task, state: 'completed'});
await pending;
assert.equal(S.task, before, 'late responses cannot replace state after navigation/cancellation');
assert.equal(timers.size, 0);
S.task.agent_state.follow_up.observe_until = Date.now() - 1;
watchFollowUp(S.task);
assert.equal(timers.size, 0, 'observation window is finite');
assert.match(agentWorkspaceHtml(), /观察已结束/);
delete S.task.agent_state.follow_up;
elements.delete('#prompt');

const panel = {scrollTop: 51};
let writes = 0, focused = 0;
elements.set('#agentMount', {
  contains: () => true, querySelector: () => panel,
  set innerHTML(value) { writes++; this.html = value; },
});
elements.set('#agentTab-plan', {focus: () => focused++});
document.activeElement = {id: 'agentTab-plan'};
renderAgentWorkspace();
renderAgentWorkspace();
assert.equal(writes, 1, 'unchanged SSE snapshots do not replace focused content');
assert.equal(focused, 1);
assert.equal(panel.scrollTop, 51);
await ACTS.toggleAgent();
assert.equal(S.agentOpen, true);
assert.equal(writes, 2);
elements.set('#source', {value: 'unsaved edits', readOnly: false});
await ACTS.agentFile({dataset: {path: 'main.js'}});
assert.equal(S.inspectorFile, '');
assert.match(messages.at(-1), /先保存/);

const workspace = {dataset: {mobilePane: 'create'}};
elements.set('.workspace', workspace);
const unsavedEditor = elements.get('#source');
ACTS.workspacePane({dataset: {pane: 'preview'}});
assert.equal(S.mobilePane, 'preview');
assert.equal(workspace.dataset.mobilePane, 'preview');
assert.equal(elements.get('#source'), unsavedEditor, 'pane changes do not remount the editor/VM');
ACTS.workspacePane({dataset: {pane: '<bad>'}});
assert.equal(S.mobilePane, 'preview');
const tabs = ['plan', 'project', 'wiki', 'recovery'].map(tab => ({dataset: {tab}}));
const target = {
  ...tabs[0], getAttribute: () => 'tab', closest: () => true,
  parentElement: {querySelectorAll: () => tabs},
};
tabs[0] = target;
let prevented = 0;
handlers.get('keydown')({target, key: 'End', preventDefault() { prevented++; }});
assert.equal(prevented, 1);
assert.equal(S.agentTab, 'recovery');
handlers.get('keydown')({target, key: 'ArrowLeft', preventDefault() { prevented++; }});
assert.equal(S.agentTab, 'recovery', 'left arrow wraps from first to final tab');
S.tasks = [];
S.task = null;
S.work.last_green_rev = undefined;
const page = appHtml();
assert.match(page, /data-act="workspacePane"/);
assert.doesNotMatch(page, /一键接入语音\+Agent组件|主内容字号放大一点|加一页历史统计/);

// Terminal task handling calls the full render path, not only the live panel path.
const terminalElements = new Map();
const terminalDoc = {activeElement: {id: 'agentTab-recovery'}, getElementById: id => terminalElements.get('#' + id)};
terminalElements.set('#agentMount', {contains: node => node.id === 'agentTab-recovery'});
terminalElements.set('#agentPanel', {scrollTop: 120});
terminalElements.set('.agent-contracts', {open: true});
terminalElements.set('#prompt', {value: '尚未发送的下一轮要求'});
terminalElements.set('#root', {set innerHTML(value) {
  terminalDoc.activeElement = {tagName: 'BODY'};
  terminalElements.set('#agentPanel', {scrollTop: 0});
  terminalElements.set('.agent-contracts', {open: false});
  terminalElements.set('#prompt', {value: ''});
  terminalElements.set('#agentTab-recovery', {id: 'agentTab-recovery', focus() { terminalDoc.activeElement = this; }});
}});
const {render: renderTerminal} = runInNewContext(
  source.slice(source.indexOf('const KEEP_FOCUS_IDS'), source.indexOf('// ---- Actions & Event Delegation ----')) + '\n({render});',
  {S: {view: 'app', agentTab: 'recovery', work: {id: 'one', spec: {js: {source: 'var x = 1;'}}}},
    projectTargets: null, targetPackageImporter: null,
    document: terminalDoc, $: selector => terminalElements.get(selector), requestAnimationFrame() {},
    appHtml: () => '<main>completed task</main>', renderStream() {}, renderInspectorBody() {}, renderLive() {}, paint() {}, autoGrowPrompt() {}});
renderTerminal.at = 'appone';
renderTerminal();
assert.equal(terminalDoc.activeElement.id, 'agentTab-recovery', 'terminal renders retain Agent keyboard focus');
assert.equal(terminalElements.get('#agentPanel').scrollTop, 120, 'terminal renders retain panel scroll');
assert.equal(terminalElements.get('.agent-contracts').open, true, 'expanded associations survive task completion');
assert.equal(terminalElements.get('#prompt').value, '尚未发送的下一轮要求', 'terminal renders retain the next unsent prompt');
console.log('V3 Studio PASS: legacy and live snapshots, XSS, stale Wiki, recovery, context budgets, mobile pane retention, keyboard tabs and unsaved edits.');
