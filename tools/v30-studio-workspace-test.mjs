import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../web/studio.js', import.meta.url), 'utf8');
const elements = new Map(), handlers = new Map(), messages = [];
const classList = {add() {}, remove() {}};
const document = {
  activeElement: null,
  body: {insertAdjacentHTML() {}, classList}, documentElement: {classList},
  querySelector: selector => elements.get(selector) ?? null, querySelectorAll: () => [],
  getElementById: id => elements.get('#' + id),
  addEventListener: (type, fn) => handlers.set(type, fn),
};
const {S, ACTS, agentWorkspaceHtml, renderAgentWorkspace, appHtml} = runInNewContext(
  source.slice(0, source.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
  tell = text => messages.push(text);
  ({S, ACTS, agentWorkspaceHtml, renderAgentWorkspace, appHtml});`,
  {TextEncoder, document, window: {addEventListener() {}}, Note4USB: EventTarget,
    createSimHardwareVoice: () => ({}), messages});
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
  context: {used_tokens: 3500, budget_tokens: 10000, compactions: 2, pinned: true},
  project_wiki: {revision: 7, purpose: '<script>purpose</script>', documents: [{path: '<notes>.md'}, {path: 'removed.md'}]},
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
console.log('V3 Studio PASS: legacy and live snapshots, XSS, stale Wiki, recovery, context budgets, mobile pane retention, keyboard tabs and unsaved edits.');
