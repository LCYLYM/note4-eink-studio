import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {createStorage} from '../server/scripts/storage.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'note-v22-m5-'));
const storage = createStorage(':memory:');

try {
  const options = {bundle: true, platform: 'node', format: 'esm', target: 'node24', loader: {'.wasm': 'binary'}};
  const outfile = join(temp, 'core.mjs');
  await Promise.all([
    build({...options, outfile, stdin: {resolveDir: root, contents: [
      "export {Platform} from './server/src/index.ts';",
      "export {defaults} from './server/src/compiler.ts';",
      "export {runAgent} from './server/src/agent.ts';",
      "export {runPlaytest} from './server/src/vm-check.ts';",
    ].join('\n')}}),
    build({...options, outfile: join(temp, 'vm-check-worker.mjs'), entryPoints: [join(root, 'server/src/vm-check-worker.ts')]}),
  ]);
  const {Platform, defaults, runAgent, runPlaytest} = await import(pathToFileURL(outfile));
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true'});
  const auth = {id: 'dev-user', works: null};
  const relaySource = [
    'var relay=typeof N4_RELAY==="string"?N4_RELAY:"", status=-1, value=1;',
    'function draw(){ui.clear(15);ui.rect(20,20,20+value,30,0);ui.present();}',
    'function request(){if(relay)net.request({key:"relay",url:relay});}',
    'function on_start(){request();draw();}',
    'function on_key(){request();}',
    'function on_net(key,s,body){status=s;value=s===200?JSON.parse(body).value:2;draw();}',
    'function on_playtest_state(){return JSON.stringify({status:status,value:value,relay:relay});}',
  ].join('\n');
  const relaySpec = {js: {source: relaySource, conn_mode: 'relay', relay_url: 'https://example.invalid/private'}};
  const relayed = await runPlaytest(relaySpec, [
    {type: 'net_mock', online: true, responses: {relay: {status: 200, body: {value: 6}}},
      expect: {changed: true, state: {status: 200, value: 6}}},
    {type: 'net_mock', online: false},
    {type: 'key', key: 'ok', expect: {state: {status: 0, value: 2}}},
  ]);
  assert.equal(relayed.ok, true, relayed.error);
  assert.match(relayed.initial.state.relay, /^https:\/\/sandbox\.note4\.invalid\//);
  const noMock = await runPlaytest(relaySpec, [{type: 'key', key: 'ok', expect: {changed: false, state: {relay: '', status: -1}}}]);
  assert.equal(noMock.ok, true, noMock.error);
  console.log('ok relay replay: sandbox URL queues startup request; fixtures deliver online payload and offline status');
  const source = [
    'var score = 1, now = 0, epoch = Date.now(), touch = "", status = -1;',
    'function draw(){ui.clear(15);ui.rect(20,20,20+score,30,0);ui.present();}',
    'function request(){net.request({key:"score",url:"https://example.invalid/score"});}',
    'function on_start(){draw();}',
    'function on_key(k){if(k==="long_ok"){request();return;}score+=k==="ok"?2:1;draw();}',
    'function on_touch(kind,x,y,endX,endY){touch=kind;score+=kind==="drag"?endX-x:1;draw();}',
    'function on_tick(){now=Date.now()-epoch;score+=1;draw();}',
    'function on_net(key,s,body){status=s;score+=s===200?JSON.parse(body).bonus:1;draw();}',
    'function on_playtest_state(){return JSON.stringify({score:score,now:now,touch:touch,status:status});}',
  ].join('\n');
  const steps = [
    {type: 'key', key: 'ok', expect: {state: {score: 3}}},
    {type: 'touch', gesture: 'tap', x: 20, y: 30, expect: {state: {touch: 'tap', score: 4}}},
    {type: 'touch', gesture: 'drag', x: 20, y: 30, end_x: 25, end_y: 40, expect: {state: {touch: 'drag', score: 9}}},
    {type: 'tick', ms: 250, sketch: true, expect: {state: {now: 250, score: 10}}},
    {type: 'key', key: 'long_ok', expect: {changed: false}},
    {type: 'net_mock', online: true, responses: {score: {status: 200, body: {bonus: 3}}},
      expect: {changed: true, state: {status: 200, score: 13}}},
    {type: 'net_mock', online: false, expect: {changed: false}},
    {type: 'key', key: 'long_ok', expect: {state: {status: 0, score: 14}}},
    {type: 'key', key: 'back', expect: {state: {score: 15}}},
    {type: 'key', key: 'up', expect: {state: {score: 16}}},
    {type: 'key', key: 'down', expect: {state: {score: 17}}},
  ];
  const suite = JSON.stringify({cases: [
    {id: 'score-and-inputs', regression: true, steps},
    {id: 'exploratory', regression: false, steps: [{type: 'key', key: 'ok', expect: {state: {score: -1}}}]},
  ]});
  const sample = defaults('js');
  sample.js = {...sample.js, files: {'ui.js': source, 'tests/playtest.json': suite}};
  const work = platform.save(auth.id, sample);
  const ref = {work_id: work.id, base_rev: work.rev};
  const result = await platform.callTool('run_playtest', {...ref, steps}, auth);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.initial.state.score, 1);
  assert.deepEqual(result.steps.map(s => s.changed), [true, true, true, true, false, true, false, true, true, true, true]);
  assert.equal(result.steps[3].elapsed_ms, 250);
  assert.equal(result.steps[3].state.now, 250);
  for (const ev of result.steps) {
    assert.equal(ev.non_blank, true);
    assert.ok(ev.frame_ms >= 0 && ev.estimated_device_ms === ev.frame_ms * 36 && ev.estimated_device_ms <= 750);
    assert.ok(ev.memory.wasm_memory_bytes >= ev.memory.js_heap_capacity_bytes);
    assert.equal(ev.memory.js_heap_capacity_bytes, 512 * 1024);
    assert.equal(ev.memory.store_bytes, 0);
  }
  assert.match(result.steps[3].sketch, /[#.]/);
  assert.equal(platform.work(auth.id, work.id).rev, work.rev);
  console.log('ok replay: WASM worker, all key/touch types, deterministic tick/Date, online/offline fixtures, state, pixel deltas, sketch, time and memory');

  assert.throws(() => runPlaytest(work.spec, []), /at least 1/);
  assert.throws(() => runPlaytest(work.spec, [{type: 'touch', gesture: 'drag', x: 0, y: 0}]), /both end coordinates/);
  assert.throws(() => runPlaytest(work.spec, [{type: 'touch', gesture: 'tap', x: 400, y: 0}]), /399/);
  const noHooks = (replacement) => ({...work.spec, js: {...work.spec.js, files: undefined, source: 'function on_start(){ui.clear(15);ui.rect(20,20,20,20,0);ui.present();}'+replacement}});
  const frozen = await runPlaytest(noHooks('function on_key(){on_start();}'), [{type: 'key', key: 'ok'}]);
  assert.equal(frozen.failed_step, 1);
  assert.match(frozen.error, /Frozen Playtest frame/);
  assert.equal((await runPlaytest(noHooks(''), [{type: 'tick', ms: 10, expect: {changed: false}}])).ok, true);
  const blank = await runPlaytest(noHooks('function on_key(){ui.clear(15);ui.present();}'), [{type: 'key', key: 'ok'}]);
  assert.match(blank.error, /Blank Playtest frame/);
  const stuck = await runPlaytest(noHooks('function on_tick(){while(true){}}'), [{type: 'tick', ms: 1}]);
  assert.match(stuck.error, /Playtest timed out/);
  const out = await runPlaytest(noHooks('function on_key(){ui.rect(398,298,50,50,0);ui.present();}'), [{type: 'key', key: 'ok'}]);
  assert.match(out.error, /out-of-bounds/);
  console.log('ok guard: invalid/empty steps, expected idle, identical redraw, blank frame, looping callback and out-of-bounds drawing');

  platform.router.backends = () => [{context_tokens: 32768, max_output_tokens: 4096}];
  async function round(id, turns, workId = work.id) {
    platform.router.complete = async () => {
      assert.ok(turns.length, 'Unexpected model call');
      const next = turns.shift();
      const message = {role: 'assistant', content: typeof next === 'string' ? next : '',
        ...(typeof next === 'string' ? {} : {tool_calls: [{id: id + '-' + turns.length, type: 'function',
          function: {name: next.name, arguments: JSON.stringify(next.args)}}]})};
      return {data: {choices: [{message}]}, route: {known_tokens: 0, request_attempts: 1}};
    };
    const task = {id, owner: auth.id, work_id: workId, base_rev: platform.work(auth.id, workId).rev,
      message: '升级应用', steps: [], ...platform.get('task', id), state: 'queued'};
    platform.put('task', task);
    await runAgent(platform, task, auth);
    const done = platform.get('task', id);
    assert.equal(turns.length, 0, done.error);
    return done;
  }
  const check = await platform.checkWork(auth.id, work.id, work.rev);
  assert.deepEqual(check.js.regression_cases, ['score-and-inputs']);
  for (const [verify_case, error] of [
    ['missing', /Unknown plan verify_case: missing/],
    ['exploratory', /Playtest verify_case exploratory failed at step 1: Playtest state mismatch: score/],
  ]) {
    const rejected = await round('verify-' + verify_case, [
      {name: 'plan', args: {steps: [{id: 'baseline', title: '设置基线', verify_case}]}},
      {name: 'plan_step', args: {id: 'baseline', action: 'start', base_rev: work.rev}},
      {name: 'plan_step', args: {id: 'baseline', action: 'verify', base_rev: work.rev}},
      '已验证。', '已验证。', '已验证。',
    ]);
    assert.equal(rejected.state, 'paused', rejected.error);
    assert.equal(rejected.plan[0].status, 'doing');
    assert.match(rejected.steps.find(s => s.tool === 'plan_step' && s.result.ok === false).result.error, error);
    assert.equal(platform.work(auth.id, work.id).last_green_rev, undefined);
    const resumed = await platform.fetch(new Request('http://localhost/api/ai/tasks/' + rejected.id + '/resume', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}',
    }));
    assert.equal(resumed.status, 202);
    const child = await resumed.json();
    assert.equal(child.parent_id, rejected.id);
    assert.deepEqual(child.plan, rejected.plan);
    assert.deepEqual(child.steps, rejected.steps);
  }
  const followup = await platform.fetch(new Request('http://localhost/api/ai/tasks', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...ref, message: '另做新功能'}),
  }));
  assert.equal(followup.status, 202);
  assert.equal((await followup.json()).plan, undefined);
  console.log('ok resume: an explicit repair keeps the paused plan and receipts; a new follow-up does not inherit the plan');
  const invalidStep = {id: 'old', title: '旧计划', verify_case: 'contains spaces', status: 'doing'};
  platform.put('task', {id: 'legacy-invalid', owner: auth.id, work_id: work.id, state: 'paused', steps: [], plan: [invalidStep]});
  const repair = await platform.fetch(new Request('http://localhost/api/ai/tasks/legacy-invalid/resume', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}',
  }));
  assert.equal(repair.status, 202);
  const recovered = await repair.json();
  assert.equal(recovered.plan, undefined);
  assert.deepEqual(platform.get('task', 'legacy-invalid').plan, [invalidStep]);
  const plan = await round(recovered.id, [
    {name: 'plan', args: {steps: [invalidStep]}},
    {name: 'plan', args: {steps: [{id: 'baseline', title: '设置基线', verify_case: 'score-and-inputs'}]}},
    {name: 'plan_step', args: {id: 'baseline', action: 'start', base_rev: work.rev}},
    {name: 'plan_step', args: {id: 'baseline', action: 'verify', base_rev: work.rev}},
    '已验证。',
  ]);
  assert.equal(plan.state, 'completed', plan.error);
  assert.match(plan.steps.find(s => s.tool === 'plan' && s.result.ok === false).result.error, /Invalid plan verify_case/);
  console.log('ok verification IDs: invalid IDs are rejected and legacy paused plans can be replaced during repair');
  const green = platform.get('revision_gate', work.id + ':' + work.rev + ':green');
  assert.match(green.playtest_summary, /Playtest regressions passed: score-and-inputs/);
  assert.equal(platform.work(auth.id, work.id).last_green_rev, work.rev);

  const failed = await round('break', [
    {name: 'edit_file', args: {...ref, path: 'ui.js', old: 'k==="ok"?2:1', new: 'k==="ok"?1:1'}},
    '完成。', '完成。', '完成。',
  ]);
  assert.equal(failed.state, 'paused', failed.error);
  assert.match(failed.error, /regression score-and-inputs failed at step 1: Playtest state mismatch: score/);
  const draft = platform.work(auth.id, work.id);
  assert.equal(draft.last_green_rev, work.rev);
  assert.equal(platform.get('revision_gate', work.id + ':' + draft.rev + ':green'), undefined);
  assert.equal(platform.get('revision_gate', work.id + ':' + draft.rev + ':draft').gate_status, 'draft');
  assert.deepEqual(platform.get('revision_gate', green.id), green);

  const reseed = (newSuite) => {
    const replacement = structuredClone(sample);
    if (newSuite === undefined) delete replacement.js.files['tests/playtest.json'];
    else replacement.js.files['tests/playtest.json'] = newSuite;
    return platform.save(auth.id, replacement, work.id, platform.work(auth.id, work.id).rev);
  };
  for (const newSuite of [undefined, suite.replace('"regression":true', '"regression":false'),
    suite.replace('"score":3', '"score":2')]) {
    const edited = reseed(newSuite);
    await assert.rejects(platform.checkWork(auth.id, work.id, edited.rev), /Locked Playtest regression case.*score-and-inputs/);
  }
  const malformed = reseed('not JSON');
  await assert.rejects(platform.checkWork(auth.id, work.id, malformed.rev), /Invalid tests\/playtest\.json/);
  const restore = await platform.fetch(new Request('http://localhost/api/works/' + work.id + '/restore', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rev: 'last_green', base_rev: malformed.rev}),
  }));
  assert.equal(restore.status, 200, await restore.clone().text());
  assert.equal((await restore.json()).last_green_rev, malformed.rev + 1);
  console.log('ok Finish Gate: checks marked regressions only; broken old behavior blocks Agent green, baseline survives test removal/weakening, last green restores');

  const milestone = {id: 'milestone', title: '检查标记', verify_case: 'marker'};
  const nextStep = {id: 'next', title: '检查按键', verify_case: 'score-and-inputs'};
  const initialSuite = JSON.parse(suite);
  initialSuite.cases.push({id: 'marker', regression: false, steps: [{type: 'key', key: 'ok', expect: {state: {marker: 1}}}]});
  for (const scenario of ['next-step', 'finish', 'safe-edit']) {
    const candidate = platform.save(auth.id, {...sample, js: {...sample.js, files: {
      'ui.js': source.replace('{score:score,now:now', '{marker:1,score:score,now:now'),
      'tests/playtest.json': JSON.stringify(initialSuite),
    }}});
    const stage = (id, action, base_rev = candidate.rev) => ({name: 'plan_step', args: {id, action, base_rev}});
    const badEdit = scenario !== 'safe-edit';
    const second = scenario === 'next-step'
      ? [stage('next', 'start', candidate.rev + 1), stage('next', 'verify', candidate.rev + 1)] : [];
    const tested = await round('plan-' + scenario, [
      {name: 'plan', args: {steps: second.length ? [milestone, nextStep] : [milestone]}},
      stage('milestone', 'start'), stage('milestone', 'verify'),
      {name: 'edit_file', args: {work_id: candidate.id, base_rev: candidate.rev, path: 'ui.js',
        old: 'marker:1', new: badEdit ? 'marker:2' : 'marker:1 /* safe edit */'}},
      ...second, ...(badEdit ? ['完成。', '完成。', '完成。'] : ['完成。']),
    ], candidate.id);
    const current = platform.work(auth.id, candidate.id);
    assert.equal(current.rev, candidate.rev + 1);
    assert.equal(tested.plan[0].verified_rev, badEdit ? candidate.rev : current.rev);
    assert.equal(current.last_green_rev, badEdit ? candidate.rev : current.rev);
    assert.equal(tested.state, badEdit ? 'paused' : 'completed', tested.error);
    if (badEdit) {
      const failure = tested.steps.find(s => s.result?.error?.includes('Playtest verify_case marker failed'));
      assert.equal(failure.tool, second.length ? 'plan_step' : 'platform_final_check');
      assert.equal(platform.get('revision_gate', candidate.id + ':' + current.rev + ':green'), undefined);
    }
  }
  console.log('ok plan revisions: next-step and final gates recheck earlier non-regression cases after edits; safe edits advance verification');

  for (const scenario of ['convert', 'missing-case', 'named-finish-gate']) {
    const baseline = {id: 'baseline', title: '验证旧版', verify_case: 'finish_gate'};
    const namedFinishGate = scenario === 'named-finish-gate';
    const missingCase = scenario === 'missing-case';
    const {files: _files, ...legacyJs} = sample.js;
    const legacy = platform.save(auth.id, {...sample, js: {...legacyJs, source}});
    const stage = (id, action, base_rev) => ({name: 'plan_step', args: {id, action, base_rev}});
    const convertedRev = legacy.rev + 1;
    const next = {...nextStep, verify_case: missingCase || namedFinishGate ? 'finish_gate' : nextStep.verify_case};
    const convertedSuite = namedFinishGate ? JSON.stringify({cases: [...JSON.parse(suite).cases,
      {id: 'finish_gate', regression: false, steps: [{type: 'key', key: 'ok', expect: {state: {score: 99}}}]},
    ]}) : suite;
    const converted = await round('conversion-' + scenario, [
      {name: 'plan', args: {steps: [baseline, next]}},
      stage('baseline', 'start', legacy.rev), stage('baseline', 'verify', legacy.rev),
      {name: 'patch_fields', args: {work_id: legacy.id, base_rev: legacy.rev,
        changes: {'js.files': {'ui.js': source, 'tests/playtest.json': convertedSuite}}}},
      stage('next', 'start', convertedRev), stage('next', 'verify', convertedRev),
      ...(scenario === 'convert' ? ['完成。'] : ['完成。', '完成。', '完成。']),
    ], legacy.id);
    const latest = platform.work(auth.id, legacy.id);
    assert.equal(latest.rev, convertedRev);
    assert.equal(converted.plan[0].status, 'done');
    assert.equal(converted.state, scenario === 'convert' ? 'completed' : 'paused', converted.error);
    assert.equal(latest.last_green_rev, scenario === 'convert' ? convertedRev : legacy.rev);
    if (scenario !== 'convert') {
      const failure = converted.steps.find(s => s.tool === 'plan_step' && s.result.ok === false);
      assert.match(failure.result.error, missingCase ? /Unknown plan verify_case: finish_gate/ : /Playtest verify_case finish_gate failed/);
    }
  }
  console.log('ok plan conversion: verified legacy Finish Gate milestones survive conversion without bypassing new named Playtests');
  console.log('V2.2 M5 PASS: multi-step Playtest and locked regressions on the real NOTE4 WASM worker.');
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
