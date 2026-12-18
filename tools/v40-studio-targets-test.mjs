import assert from 'node:assert/strict';
import {matchingTargetRecord, targetEvidenceModel, targetAgentState, targetAgentHtml, targetToolbarHtml, targetPanelHtml} from '../web/studio-targets.js';

const work = {id: 'project', rev: 4, last_green_rev: 4, spec: {unified_project: {version: 1}}};
const context = {work, userId: 'owner', view: 'app'};
const key = {work_id: work.id, rev: work.rev, target: 'next-zxa'};
const record = {...key, build: {...key, build_id: 'build-1', artifact: {digest: 'a'.repeat(64), artifact_url: '/api/builds/build-1/artifact'}},
  evidence: {...key, level: 'browser_wasm', checks: [{id: 'wasm', status: 'pass'}], digest: 'a'.repeat(64), recorded_at: 123}};
assert.equal(matchingTargetRecord(record, work, 'next-zxa'), true);
for (const value of [{...record, work_id: 'other'}, {...record, rev: 3}, {...record, target: 'note4-nd4a'}]) {
  assert.equal(matchingTargetRecord(value, work, 'next-zxa'), false);
  assert.equal(targetEvidenceModel(value, work, 'next-zxa'), null);
}
for (const evidence of [{...record.evidence, rev: 3}, {...record.evidence, target: 'note4-nd4a'}, {...record.evidence, level: 'green'}, {...record.evidence, work_id: 'other'}]) {
  assert.equal(targetEvidenceModel({...record, evidence}, work, 'next-zxa'), null);
}
assert.equal(targetEvidenceModel(record, work, 'next-zxa').level, 'browser_wasm', 'browser evidence is never upgraded to hardware');
assert.equal(targetAgentState(context, 'next-zxa'), null, 'legacy green cannot certify Next');
work.project_wiki = {targets: {'next-zxa': {...key, last_green_rev: 4}}};
assert.equal(targetAgentState(context, 'next-zxa').last_green_rev, 4);
context.task = {work_id: work.id, agent_state: {targets: {'next-zxa': {...key, rev: 2, last_green_rev: 2}}, recovery: [
  {kind: 'resumed', target: {...key, target: 'note4-nd4a'}}, {kind: 'interrupted', target: key}]}};
let html = targetAgentHtml(context, 'next-zxa');
assert.match(html, /目标检查记录 · v4/); assert.match(html, /制作中断/); assert.doesNotMatch(html, /继续制作/);
const state = {selected: 'next-zxa', compare: true, cap: {v40: {version: 1, targets: [{target: 'next-zxa', supported: true, sdk_version: '0.5.1'}]}}, records: {'next-zxa': record}};
html = targetPanelHtml(state, context, 'next-zxa');
assert.match(html, /浏览器 Wasm通过 · 不代表真机通过/); assert.doesNotMatch(html, /实体设备证据/);
assert.match(targetToolbarHtml(state, context), /aria-pressed="true"/);
assert.doesNotMatch(targetPanelHtml({...state, records: {'next-zxa': {...record, rev: 2}}}, context, 'next-zxa'), /浏览器 Wasm/);
assert.match(targetPanelHtml({...state, cap: {}}, context, 'next-zxa'), /当前目标暂不可用/);
console.log('V4 Studio target models PASS: exact work/rev/target evidence and recovery isolation, no hardware promotion.');
