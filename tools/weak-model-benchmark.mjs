import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from '../server/node_modules/esbuild/lib/main.js';
import {encode} from '../server/node_modules/fast-png/lib/index.js';
import {parse} from '../server/node_modules/acorn/dist/acorn.mjs';
import {createStorage} from '../server/scripts/storage.mjs';
import {bundleProject} from '../shared/unified-app/virtual-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = name => process.argv.find(arg => arg.startsWith(name + '='))?.slice(name.length + 1);
const repo = resolve(option('--repo') ?? root);
const output = option('--output');
const only = option('--case');
const adapters = process.argv.includes('--adapters');
const model = process.env.MODEL_NAME;
const key = process.env.MODEL_API_KEY;
const base = process.env.MODEL_BASE_URL;
if (!model || !key || !base || !output || /[,\s]/.test(model)) {
  throw Error('Supply one MODEL_NAME, MODEL_API_KEY, MODEL_BASE_URL, and an existing --output=<dir>.');
}

const cases = [
  ['timer', 'create', '做一个十分钟专注计时器，确认键开始或暂停。'],
  ['weather', 'create', '做一个天气桌面卡，标注示例数据，确认键切换今天和明天。'],
  ['words', 'create', '做一款背词闪卡，确认键翻面，上下切换单词。'],
  ['score', 'create', '做一个双队记分牌，上下选队，用确认键给当前队加一分。'],
  ['cup', 'edit', '在现有饮水记录增加目标 8 杯的进度显示，保留原有确认加一和详情页。'],
  ['inventory', 'edit', '在现有库存计数器达到 6 件后显示满库存提示，两页都显示，保留计数。'],
  ['steps', 'edit', '保留确认增加一次记录；首屏与统计页把每次记录显示为 100 步。'],
  ['tickets', 'edit', '给现有领票计数增加剩余票数（总量 20），两页显示，别破坏已有加一。'],
  ['laps', 'recovery', '修复计圈应用，保留确认加一和上下在两页之间导航。'],
  ['stock', 'recovery', '修复库存应用，保留确认加一和上下在两页之间导航。'],
  ['books', 'recovery', '修复阅读记录，保留确认加一和上下在两页之间导航。'],
  ['practice', 'recovery', '修复练习计数器，保留确认加一和上下在两页之间导航。'],
];
if (adapters) cases.push(
  ['api-repo', 'create', '用注册 GitHub repo 适配器做收藏仓库卡；确认键可切页。加载、空、离线、429、旧数据都能用，长名称不越界。用目标 NOTE4 SDK 并保存 API 状态回放为锁定回归。'],
  ['push-doc', 'create', '做推送文档看板，只读 relay state.title，确认键切换概要与正文。加载、空、离线和旧数据要能翻页，长文本限宽限行。用目标 NOTE4 SDK 并保存对应锁定回归。'],
);
const seed = (spec, id) => ({...spec, title: id, js: {...spec.js, files: {
  'project.md': '# Counter\nOK increments; up and down switch overview and detail. Keep the regression.',
  'logic.js': 'var n=0,screen="main";function add(){n+=1;}',
  'ui.js': 'function on_start(){ui.clear(15);ui.text(16,16,screen==="main"?"Overview":"Detail",1,0);ui.text(16,90,String(n),2,0);ui.present();}\n' +
    'function on_key(k){if(k==="ok")add();else if(k==="up"||k==="down")screen=screen==="main"?"detail":"main";on_start();}\n' +
    'function on_playtest_state(){return JSON.stringify({screen:screen,count:n});}',
  'tests/playtest.json': JSON.stringify({cases: [{id: 'navigate', regression: true, steps: [
    {type: 'key', key: 'ok', expect: {state: {count: 1}}},
    {type: 'key', key: 'down', expect: {state: {screen: 'detail'}}},
    {type: 'key', key: 'up', expect: {state: {screen: 'main'}}},
  ]}]}),
}}});

if (only && !cases.some(([id]) => id === only)) throw Error('Unknown --case');
const limit = {calls: 14, tokens: 350000, context: 32768, output: 4096};
function usesSdkIcon(node) {
  if (!node || typeof node !== 'object') return false;
  if (/^Function/.test(node.type ?? '') && /^n4/.test(node.id?.name ?? '')) return false;
  if (node.type === 'CallExpression') {
    const arg = node.arguments[{n4Icon: 0, n4TimerMark: 0, n4Header: 4, n4KeyHints: 3, n4Dialog: 6}[node.callee.name]];
    if (arg && (arg.type !== 'Literal' || arg.value)) return true;
  }
  return Object.values(node).some(usesSdkIcon);
}
const safe = text => String(text ?? '').replaceAll(key, '[redacted]').replace(/sk-[a-zA-Z0-9_-]+/g, '[redacted]').slice(0, 300);
const revision = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: repo, encoding: 'utf8'}).trim();
await realpath(output);
const temp = await mkdtemp(join(tmpdir(), 'note4-bench-'));
const storage = createStorage(':memory:');
try {
  const bundle = join(temp, 'core.mjs');
  await build({stdin: {resolveDir: repo, contents: [
    "export {Platform} from './server/src/index.ts';",
    "export {defaults, buildFontPreamble, ensureVoiceComponentSource} from './server/src/compiler.ts';",
    "export {runAgent} from './server/src/agent.ts';",
    "export {Note4Vm} from './web/vm.js';",
    "export {sdkPreamble} from './web/sdk-compat.js';",
  ].join('\n')}, outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node24',
  loader: {'.wasm': 'binary'}, nodePaths: [join(root, 'server/node_modules')]});
  const {Platform, defaults, runAgent, Note4Vm, sdkPreamble, buildFontPreamble, ensureVoiceComponentSource} = await import(pathToFileURL(bundle));
  const asset = path => readFile(join(repo, path));
  const vm = await Note4Vm.create(await asset('wasm/note4_vm.wasm'), await asset('firmware/main/js_font16.bin'),
    300, await asset('firmware/main/js_fonts_aa.bin'));
  const platform = new Platform(storage.ctx, {DEV_MODE: 'true', MODEL_BASE_URL: base, MODEL_API_KEY: key, MODEL_NAME: model,
    MODEL_THINKING: 'disabled', MODEL_BACKENDS_JSON: JSON.stringify([{id: 'benchmark', model, context_tokens: limit.context, max_output_tokens: limit.output}])});
  platform.queueAlarm = () => {};
  const originalComplete = platform.router.complete.bind(platform.router);
  const originalSave = platform.save.bind(platform);
  const originalCheck = platform.checkWorkCandidate.bind(platform);
  const rows = [];
  for (const [id, category, message] of cases) {
    if (only && only !== id) continue;
    platform.save = originalSave;
    const auth = {id: 'bench-' + id, works: null};
    const starter = defaults('js');
    const work = platform.save(auth.id, category === 'create' ? starter : seed(starter, id));
    if (category !== 'create') {
      const verified = await originalCheck(work, work.spec);
      if (!verified.ok) throw Error('Invalid benchmark seed: ' + id);
      await platform.recordProjectGate(auth.id, work.id, work.rev, null, 'green', 'Benchmark fixture', 'Verified');
    }
    const task = {id, owner: auth.id, work_id: work.id, base_rev: work.rev, message: category === 'recovery'
      ? message + ' 两页标题改成与用途相符的中文；若写入遭遇暂时冲突，读取当前修订并重试。' : message,
    state: 'queued', steps: [], token_budget: limit.tokens};
    platform.put('task', task);
    let calls = 0, fault = false;
    const checks = [];
    const modelTurnErrors = [];
    const toolRounds = [];
    platform.router.complete = async (...args) => {
      if (calls >= limit.calls) throw Error('BENCHMARK_CALL_LIMIT');
      calls++;
      try {
        const response = await originalComplete(...args);
        const calls = response.data?.choices?.[0]?.message?.tool_calls;
        toolRounds.push(calls?.map(call => call.function?.name) ?? []);
        return response;
      } catch (e) {
        modelTurnErrors.push({round: calls, code: safe(e.code ?? e.message), maxOutput: args[1].max_tokens});
        throw e;
      }
    };
    platform.save = (...args) => {
      if (category === 'recovery' && !fault && args[2] === work.id) {
        fault = true;
        throw Error('Revision conflict: transient fixture rejection; no write occurred. Read current work/revision and retry.');
      }
      return originalSave(...args);
    };
    platform.checkWorkCandidate = async (current, spec, ...args) => {
      const candidate = spec.js && (spec.js.source !== work.spec.js.source || JSON.stringify(spec.js.files) !== JSON.stringify(work.spec.js.files));
      try {
        const report = await originalCheck(current, spec, ...args);
        if (candidate) checks.push({round: calls, ok: report.ok && !report.js?.fix_hints?.length, errors: report.js?.layout_errors ?? []});
        return report;
      } catch (e) {
        if (candidate) checks.push({round: calls, ok: false, errors: [e.message]});
        throw e;
      }
    };
    await runAgent(platform, task, auth);
    const done = platform.get('task', id);
    const final = platform.work(auth.id, work.id);
    const report = done.check?.js;
    const edited = final.rev !== work.rev;
    let sdkIconSource = false, usable = false;
    if (edited) {
      const js = final.spec.js;
      const {source} = bundleProject(js);
      try { sdkIconSource = usesSdkIcon(parse(source, {ecmaVersion: 5})); } catch {}
      const relay = js.conn_mode === 'relay' ? 'var N4_RELAY="https://sandbox.note4.invalid/api/relay/mock",SECRET=N4_RELAY;\n' : '';
      const src = relay + sdkPreamble(js.sdk_abi) + buildFontPreamble(js.font) + ensureVoiceComponentSource(source);
      if (vm.start(src, {}, js.refresh, js.asset ? 64 : (js.photos?.length ?? 0)) === 0 && vm.dirty()) {
        const pixels = vm.pixels(false);
        usable = !vm.oob().count && pixels.some(pixel => pixel !== pixels[0]);
        await writeFile(join(output, id + '.png'), encode({width: 400, height: 300, data: pixels.map(gray => gray * 17), channels: 1}));
      }
    }
    const adapterCase = id === 'api-repo' || id === 'push-doc';
    const adapterRegression = !adapterCase || (report?.regression_cases?.length > 0 &&
      final.spec.js?.conn_mode === (id === 'api-repo' ? 'public' : 'relay'));
    const row = {id, category, calls, fault, firstPass: checks[0]?.ok === true,
      repairRounds: new Set(checks.filter(check => !check.ok).map(check => check.round)).size,
      overflowChecks: checks.filter(check => check.errors.some(error => /out.of.bounds|文字超出|text.*overflow/i.test(error))).length,
      interactionChecks: report?.verified_actions?.length ?? 0, lockedRegressions: report?.regression_cases?.length ?? 0,
      sdkIconSource, usable, httpRequests: done.http_requests ?? 0,
      verifiedIconSlots: report?.verified_icons?.length ?? 0,
      ...(adapterCase ? {adapterRegression} : {}),
      ...(!done.changed || done.state !== 'completed' ? {toolRounds} : {}),
      ...(modelTurnErrors.length ? {modelTurnErrors} : {}),
      ...(checks.some(check => !check.ok) ? {firstGateError: safe(checks.find(check => !check.ok).errors[0])} : {}),
      ...(!done.changed || done.state !== 'completed' ? {toolFailures: [...new Set(done.steps.filter(step => step.result?.ok === false)
        .map(step => safe(step.tool + ': ' + (step.result.error ?? step.result.engine_check?.layout_errors?.[0] ?? 'failed'))))].slice(-8)} : {}),
      passed: done.state === 'completed' && done.changed && usable && report?.finish_gate_passed === true && (!report?.fix_hints?.length) && adapterRegression &&
        (category === 'create' || report?.regression_cases?.includes('navigate')) &&
        (category !== 'recovery' || fault),
      ...(!done.changed || done.state !== 'completed' ? {error: safe(done.error ?? 'No source edit completed')} : {})};
    rows.push(row);
    console.log(JSON.stringify(row));
    await writeFile(join(output, 'results.json'), JSON.stringify({model, revision, limit, rows}, null, 2));
    if (/模型调用失败|MODELS_UNAVAILABLE|熔断冷却/.test(done.error ?? '')) break;
  }
  console.log(`Live ${model}: ${rows.filter(row => row.passed).length}/${rows.length} Finish Gate; ${rows.filter(row => row.firstPass).length}/${rows.length} first candidate`);
} finally {
  storage.close();
  await rm(temp, {recursive: true, force: true});
}
