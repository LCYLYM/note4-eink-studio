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
const {S, ACTS, agentWorkspaceHtml, renderAgentWorkspace} = runInNewContext(
  source.slice(0, source.indexOf('\nboot().catch(')).replace(/^import .*;$/gm, '') + `
  tell = text => messages.push(text);
  ({S, ACTS, agentWorkspaceHtml, renderAgentWorkspace});`,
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
console.log('V3.0 Studio PASS: task scope, plan/file escaping, recovery guards, live focus/scroll, and unsaved edits.');
