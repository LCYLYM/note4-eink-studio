import wasm from '../../wasm/note4_vm.wasm';
import {encode as encodePng} from 'fast-png';
import {declarationFrameSource} from '../../shared/unified-app/eink-frame.mjs';
import {hasWhiteGaps, hasWhiteMargins, matchNumberLine, matchesCupGauge} from '../../shared/unified-app/counter-presentation.mjs';
import {Note4Vm} from '../../web/vm.js';
import {fontData} from './font';
import {ensureVoiceComponentSource, buildFontPreamble} from './compiler';
import {bundleProject, resolveBundleLine} from '../../shared/unified-app/virtual-project.mjs';
import {appendPreflightHints} from '../../shared/unified-app/eink-preflight.mjs';
import {lockedRegressionCases, playtestSteps, type PlaytestStep} from './playtest';
import {auditEinkFrame, lintEinkContrast, measureEinkFrame, refreshBudget, summarizeEink} from './playtest-eink';
import {interactionCases, type AppLayout} from './app-layout';
import {APP_UI_SOURCE, type APP_ICONS} from './app-ui';
import {existsSync, readFileSync} from 'node:fs';
import sdk from '../../web/note4-sdk.json';
import {sdkPreamble} from '../../web/sdk-compat.js';
import {assertSdkSource} from './sdk-check';
import {finishError, finishHints} from './finish-diagnostic';
import {adapterResponseMatches, publicAdapter} from '../../web/public-adapters.js';
import {dailyCounterChecks, type Check} from './target-state';
const sdkScreen = sdk.screen;

export function grayscalePng(width: number, height: number, data: Uint8Array) {
  const png = encodePng({width, height, data, channels: 1});
  let binary = '';
  for (let i = 0; i < png.length; i += 8192) binary += String.fromCharCode(...png.subarray(i, i + 8192));
  return 'data:image/png;base64,' + btoa(binary);
}

export async function note4TargetFrame(bytes: ArrayBuffer, definition?: any, checkGoalRange = false) {
  const view = new DataView(bytes);
  const manifestEnd = 12 + view.getUint32(4, true);
  const decoder = new TextDecoder();
  const manifest = JSON.parse(decoder.decode(bytes.slice(12, manifestEnd)));
  if (manifest.template !== 'js') throw Error('JS preview is required');
  const v = await load();
  const source = decoder.decode(bytes.slice(manifestEnd, bytes.byteLength - (manifest.asset_bytes ?? 0)));
  v.setClock(definition ? Date.UTC(2026, 11, 17, 15, 59) : 0);
  try {
    if (v.start(source, {}, manifest.refresh, manifest.frames ?? 0) !== 0 || !v.dirty() || v.oob().count) {
      throw Error('The NOTE4 VM did not produce an in-bounds frame');
    }
    const initial = v.pixels(false);
    const image = grayscalePng(sdkScreen.width, sdkScreen.height, initial.map(gray => gray * 17));
    const checks: Check[] = [];
    const goalFrames: Record<string, string> = {};
    if (definition) {
      const block = (type: string) => definition.components.find((c: any) => c.type === type);
      const actions: {action: string; label: string}[] = block('actionList').items;
      const operations = actions.map(({action}) => definition.actions[action].op);
      const observe = () => JSON.parse(v.store().unified_state);
      const coldState = checkGoalRange ? observe() : undefined;
      const record = (id: string, test: () => boolean) => {
        try { checks.push({id, status: test() ? 'pass' : 'fail'}); }
        catch { checks.push({id, status: 'fail'}); }
      };
      record(dailyCounterChecks[0], () => observe().count === 0 &&
        observe().params[definition.stateSchema.targetParam] === definition.params[definition.stateSchema.targetParam].default);
      let focus = 0;
      const tap = (index: number) => {
        for (; focus !== index; focus = (focus + 1) % operations.length) {
          if (v.key('down') !== 0 || v.oob().count) return false;
        }
        return v.key('ok') === 0 && !v.oob().count;
      };
      const increment = operations.indexOf('increment'), undo = operations.indexOf('undo');
      let incrementFrame: Uint8Array | undefined, undoFrame: Uint8Array | undefined;
      if (increment !== -1) record(dailyCounterChecks[1], () => {
        if (!tap(increment)) return false;
        incrementFrame = v.pixels(false);
        return observe().count === 1 && observe().undoStack[0] === 0;
      });
      if (increment !== -1 && undo !== -1) record(dailyCounterChecks[2], () => {
        if (!tap(undo)) return false;
        undoFrame = v.pixels(false);
        return observe().count === 0 && !observe().undoStack.length;
      });
      const matches = (frame: Uint8Array | undefined, text: string, x: number, y: number,
        scale: number, width: number, inverted = false) => {
        if (!frame) return false;
        const bg = inverted ? 0 : 15, fg = inverted ? 15 : 0;
        const commands = `ui.clear(${bg});ui.text(${x},${y},${JSON.stringify(text)},${scale},${fg},${width});ui.present();`;
        if (v.start('function on_start(){' + commands + '}', {}, 'fast', 0) !== 0 || v.oob().count) return false;
        const expected = v.pixels(false);
        let ink = 0;
        for (let row = y; row < y + 16 * scale; row++) for (let col = x; col < x + width; col++) {
          const i = row * sdkScreen.width + col;
          if (expected[i] !== bg) ink++;
          if (frame[i] !== expected[i]) return false;
        }
        return ink > 0;
      };
      const targetParam = definition.stateSchema.targetParam;
      const {default: goal, min, max} = definition.params[targetParam];
      const pixels = (frame: Uint8Array) => (x: number, y: number) => frame[y * sdkScreen.width + x];
      const count = (frame: Uint8Array | undefined, n: number, target = goal) =>
        !!frame && matchNumberLine(pixels(frame), n + ' / ' + target, 10, 58, 15);
      const cups = (frame: Uint8Array | undefined, n: number, target = goal) =>
        !!frame && matchesCupGauge(pixels(frame), n, target, 10, 130, 380, 24, 15);
      const hint = block('text')?.text;
      const readable = (frame: Uint8Array | undefined, n: number, focus: number, target = goal) =>
        !!frame && hasWhiteMargins(pixels(frame), sdkScreen.width, sdkScreen.height, 10, 8, 287, 15) &&
        hasWhiteGaps(pixels(frame), 10, 380, 15,
          [[24, 31], [32, 38], [54, 58], [106, 110], [126, 130], [154, 158], [174, 179]]) &&
        matches(frame, block('header').text, 10, 8, 1, 380) &&
        matches(frame, block('metric').label, 10, 38, 1, 380) && count(frame, n, target) &&
        matches(frame, block('progress').label, 10, 110, 1, 380) &&
        (!hint || matches(frame, hint, 10, 158, 1, 380)) &&
        actions.every(({label}, i) => {
          const y = 179 + i * 22, selected = i === focus, pixel = pixels(frame);
          return pixel(10, y) === (selected ? 0 : 15) &&
            pixel(389, y + 19) === (selected ? 0 : 15) &&
            hasWhiteGaps(pixel, 10, 380, 15, [[y + 20, y + 22]]) &&
            matches(frame, label, 18, y + 2, 1, 364, selected);
        });
      record(dailyCounterChecks[3], () => readable(initial, 0, 0) &&
        (increment === -1 || readable(incrementFrame, 1, increment)) &&
        (undo === -1 || increment === -1 || readable(undoFrame, 0, undo)));
      if (increment !== -1 && undo !== -1) record(dailyCounterChecks[4], () =>
        count(initial, 0) && count(incrementFrame, 1) && count(undoFrame, 0) &&
        cups(initial, 0) && cups(incrementFrame, 1) && cups(undoFrame, 0));
      if (checkGoalRange) {
        const capture = (n: number, target: number, save: boolean) => {
          const fail = () => { throw Error(`NOTE4 goal-range frame failed: ${n} / ${target}`); };
          const state = {...coldState, count: n, params: {...coldState.params, [targetParam]: target}};
          if (v.start(source, {unified_state: JSON.stringify(state)}, manifest.refresh, manifest.frames ?? 0) !== 0 ||
              !v.dirty() || v.oob().count) fail();
          const focus = actions.length - 1;
          for (let i = 0; i < focus; i++) if (v.key('down') !== 0 || v.oob().count) fail();
          const frame = v.pixels(false);
          if (!readable(frame, n, focus, target) || !cups(frame, n, target)) fail();
          if (save) goalFrames[`${n}-of-${target}`] =
            grayscalePng(sdkScreen.width, sdkScreen.height, frame.map(gray => gray * 17));
        };
        for (let target = min; target <= max; target++) capture(0, target, [min, 8, 9, max].includes(target));
        capture(max, max, true);
        if (max < 999) capture(999, max, true);
      }
    }
    return checkGoalRange ? {image, checks, goalFrames} : {image, checks};
  } finally {
    v.setClock(undefined);
  }
}

// wasm takes about 8 ms on the benchmark the device runs in 292 ms.
export const DEVICE_SLOWDOWN = 36;
const DEVICE_LIMIT_MS = 1000, NET_LIMIT_MS = 3000, TICK_LIMIT = 300;
const WORKER_WALL_TIMEOUT_MS = 4500, MAX_PENDING_CHECKS = 8;
let vm: Promise<Note4Vm> | undefined;
function loadAaFont(): Uint8Array | undefined {
  for (const rel of ['../firmware/main/js_fonts_aa.bin', '../web/vendor/fonts_aa.bin', 'firmware/main/js_fonts_aa.bin', 'web/vendor/fonts_aa.bin']) {
    if (existsSync(rel)) return new Uint8Array(readFileSync(rel));
  }
  return undefined;
}
const load = () =>
  (vm ??= Note4Vm.create(wasm as any, Uint8Array.from(atob(fontData), c => c.charCodeAt(0)), TICK_LIMIT, loadAaFont()).then(v => {
    // Warm up V8 WASM tier-up once so the first user on_start check does not pay cold-JIT latency.
    v.start('function on_start(){ui.clear(15);ui.glass(16,16,80,40,8,14,2);ui.font("sans");ui.text(24,24,"OK",1,0);ui.present();}', {}, 'clear', 0);
    return v;
  }));

export async function shareSnapshot(definition: unknown) {
  const v = await load();
  v.setClock(undefined);
  if (v.start(declarationFrameSource(definition), {}, 'clear') !== 0 || !v.dirty() || v.oob().count) {
    throw Error('Declaration cannot render in the simulator');
  }
  return grayscalePng(sdkScreen.width, sdkScreen.height, v.pixels(false).map(gray => gray * 17));
}

function checkPublicRequest(request: Note4Vm['netQueue'][number], spec: any) {
  if (spec.js.conn_mode !== 'public') return undefined;
  const adapter = publicAdapter(request);
  if (!adapter) {
    const fix = 'Use lookup_public_api to select an allowed GET endpoint without credentials.';
    throw finishError('Unregistered public API for request "' + request.key + '". ' + fix,
      {code: 'API_UNREGISTERED', subject: request.key, fix});
  }
  return adapter;
}

function checkPublicResponse(adapter: ReturnType<typeof publicAdapter>, status: number, body: string) {
  if (adapter && (new TextEncoder().encode(body).length > adapter.maxBytes ||
      ((status >= 200 && status < 300 || status === sdk.adapterStatuses.stale) && !adapterResponseMatches(adapter, body)))) {
    const fix = 'Use the response shape and byte limit from lookup_public_api for fresh and stale fixtures.';
    throw finishError('Invalid fixture for ' + adapter.id + ': ' + fix,
      {code: 'API_INVALID_FIXTURE', subject: adapter.id, fix});
  }
}

// Coarse layout sketch so the agent can notice blank or misplaced screens.
function sketch(px: Uint8Array) {
  const rows: string[] = [];
  for (let y = 0; y < 300; y += 16) {
    let row = '';
    for (let x = 0; x < 400; x += 8) {
      let dark = 0;
      for (let a = y; a < y + 16 && a < 300; a++)
        for (let b = x; b < x + 8; b++) if (px[a * 400 + b] < 8) dark++;
      row += dark > 24 ? '#' : dark > 0 ? '.' : ' ';
    }
    rows.push(row.trimEnd());
  }
  return rows.join('\n');
}

const fail = (where: string, log: string, srcForCtx?: string, locate?: (line: number) => string | undefined) => {
  let msg = `JS ${where} failed on the device engine: ${log.trim().slice(0, 500)}`;
  const m = srcForCtx ? log.match(/app\.js:(\d+)(?::(\d+))?/) : null;
  if (m && srcForCtx) {
    const ln = Number(m[1]), lines = srcForCtx.split('\n');
    const location = locate?.(ln);
    if (location) msg += '\nVirtual source: ' + location;
    const lo = Math.max(1, ln - 1), hi = Math.min(lines.length, ln + 1);
    const snip = [];
    for (let i = lo; i <= hi; i++) snip.push(`${i === ln ? '>' : ' '}${i}: ${(lines[i - 1] ?? '').slice(0, 180)}`);
    msg += `\nOffending source lines:\n${snip.join('\n')}`;
    if (/unexpected character/i.test(log) && /[^\x00-\x7f]/.test(lines[ln - 1] ?? '')) {
      msg += `\nHint: MicroQuickJS (strict ES5) identifiers and unquoted object keys MUST be ASCII (a-zA-Z0-9_$); quote Chinese keys like {'主题': val} or use ASCII keys like {topic: val}!`;
    }
  }
  const helper = log.match(/ReferenceError: variable '(label|block|fit|prefix)' is not defined/)?.[1];
  if (helper) {
    const fix = `"${helper}" is example code, not an SDK function. Reuse an existing project function or add its complete ES5 definition and dependencies in the same edit. For a short fixed string, use ui.text directly.`;
    throw finishError(msg + '\n' + fix, {code: 'JS_UNDEFINED_HELPER', subject: helper, fix});
  }
  throw Error(msg);
};

export type MockNetMap = Record<string, {status?: number; body?: unknown}>;
export type VmCheckOptions = {steps?: PlaytestStep[]; lockedPlaytest?: string; appLayout?: AppLayout};

const PLAYTEST_DEVICE_LIMIT_MS = 750;
const PLAYTEST_EPOCH_MS = Date.UTC(2026, 0, 1);

function mockNetPreamble(connMode: string | undefined) {
  return 'var N4_RELAY="https://sandbox.note4.invalid/api/relay/mock";\n' +
    (connMode === 'apikey' ? 'var SECRET="sandbox-mock-key";\n' : 'var SECRET=N4_RELAY;\n');
}

function assertScreenFit(v: Note4Vm, where: string) {
  const off = v.oob();
  if (off.count) {
    const fix = 'Keep shapes (including stroke/radius) within x=0..399, y=0..299; measure text with ui.measure() in its active font, then fit it to the available width and line count.' +
      (where.startsWith('on_net') ? ' For remote text, use label()/block() from the layout recipe in a fixed slot; replay the same status with long text.' : '');
    throw finishError(`${where}: out-of-bounds drawing near x=${off.x}, y=${off.y} on the 400x300 screen. ${fix}`,
      {code: 'SCREEN_BOUNDS', subject: where, x: off.x, y: off.y, fix});
  }
}

function replay(v: Note4Vm, spec: any, steps: PlaytestStep[], mockNet?: MockNetMap,
  inspectFrame?: (pixels: Uint8Array, screen: unknown) => void, provisionRelay = false) {
  const bundle = spec.js.files ? bundleProject(spec.js) : undefined;
  const source = bundle?.source ?? spec.js.source;
  assertSdkSource(source, spec.js.sdk_abi);
  const fixtures = mockNet && Object.keys(mockNet).length ? mockNet : undefined;
  const src = (fixtures || steps.some(step => step.type === 'net_mock') ||
    (provisionRelay && spec.js.conn_mode === 'relay') ? mockNetPreamble(spec.js.conn_mode) : '') +
    sdkPreamble(spec.js.sdk_abi) + buildFontPreamble(spec.js.font) + ensureVoiceComponentSource(source);
  const prefixLines = src.slice(0, src.length - source.length).split('\n').length - 1;
  const locate = bundle ? (line: number) => {
    const location = resolveBundleLine(bundle, line - prefixLines);
    return location ? location.path + ':' + location.line : undefined;
  } : undefined;
  let elapsed_ms = 0, callbackMs = 0, previous: Uint8Array, index = -1;
  let network: Extract<PlaytestStep, {type: 'net_mock'}> | undefined;
  let initial;
  const mode = spec.js.refresh ?? 'fast';
  const refresh = refreshBudget(mode);
  const contrastFrames: ReturnType<typeof lintEinkContrast>[] = [];
  const invoke = (where: string, fn: () => number) => {
    v.clearLog();
    const start = performance.now();
    const result = fn();
    callbackMs += performance.now() - start;
    if (v.ticks() > TICK_LIMIT || callbackMs * DEVICE_SLOWDOWN > PLAYTEST_DEVICE_LIMIT_MS) {
      throw Error(where + ': Playtest timed out (750ms estimated device budget per step)');
    }
    if (result !== 0) fail(where, v.log(), src, locate);
    for (const request of v.netQueue) checkPublicRequest(request, spec);
    assertScreenFit(v, where);
  };
  const drainNetwork = () => {
    if (!network && !fixtures) {
      if (v.netQueue.length > 8) throw Error('Playtest network queue exceeds eight pending requests');
      return;
    }
    let delivered = 0;
    while (v.netQueue.length) {
      if (delivered++ >= 8) throw Error('Playtest network queue exceeds eight callbacks per step');
      const request = v.netQueue.shift()!;
      const {key} = request;
      const responses = network ? network.responses : fixtures;
      const response = responses && (Object.hasOwn(responses, key) ? responses[key] :
        !network && Object.hasOwn(responses, '*') ? responses['*'] : undefined);
      if (network?.online && !response) throw Error('Missing online Playtest fixture for request: ' + key);
      if (!network && !response) continue;
      const body = response?.body;
      const status = network ? response?.status ?? 0 : Number.isInteger(response?.status) ? Number(response?.status) : 200;
      const payload = typeof body === 'string' ? body :
        network ? body === undefined ? '' : JSON.stringify(body) : JSON.stringify(body ?? {});
      checkPublicResponse(checkPublicRequest(request, spec), status, payload);
      invoke('on_net', () => v.net(key, status, network ? payload : payload.slice(0, 65536)));
    }
  };
  const frame = (step?: PlaytestStep) => {
    const presented = v.dirty();
    const pixels = presented ? v.pixels(false) : previous;
    const eink = previous ? measureEinkFrame(previous, pixels, presented) : undefined;
    const changed = eink ? eink.changedPixelRatio > 0 : presented;
    if (!pixels) throw Error('Blank Playtest frame');
    const clear = presented && v.takeClear();
    const waveform = presented ? refresh.present(clear, v.tickMs(), changed) : 'idle';
    const audit = presented ? auditEinkFrame(pixels, clear ? 'clear' : mode) : undefined;
    if (audit?.error) throw Error(audit.error.startsWith('Blank screen') ? 'Blank Playtest frame: ' + audit.error : audit.error);
    const contrast = presented ? lintEinkContrast(pixels) : contrastFrames.at(-1);
    if (presented && contrast) contrastFrames.push(contrast);
    const non_blank = pixels.some(pixel => pixel !== pixels[0]);
    previous = pixels;
    const frame_ms = callbackMs;
    invoke('on_playtest_state', () => v.playtestState());
    if (v.dirty()) throw Error('on_playtest_state must not present a frame');
    const json = v.playtestStateJson();
    let state: any;
    if (json) {
      try { state = JSON.parse(json); }
      catch { throw Error('on_playtest_state returned invalid JSON'); }
    }
    inspectFrame?.(pixels, state?.screen);
    return {
      elapsed_ms, changed, non_blank, frame_ms, waveform, estimated_device_ms: frame_ms * DEVICE_SLOWDOWN,
      memory: v.playtestMemory(), contrast, ...(json ? {state} : {}), ...(eink ? {eink} : {}),
      ...(audit?.hints.length ? {visual_hints: audit.hints} : {}),
      ...((step?.sketch ?? (!step || step.type === 'key' || step.type === 'touch')) ? {sketch: sketch(pixels)} : {}),
    };
  };

  const evidence: ({index: number; type: PlaytestStep['type']} & ReturnType<typeof frame>)[] = [];
  const summary = () => ({...summarizeEink(evidence.flatMap(step => step.eink ? [step.eink] : []), contrastFrames),
    waveformBudget: refresh.summary()});
  try {
    v.setClock(PLAYTEST_EPOCH_MS);
    invoke('on_start', () => v.start(src, {}, mode, spec.js.asset ? 64 : (spec.js.photos?.length ?? 0)));
    if (fixtures) drainNetwork();
    initial = frame();
    if (!initial.non_blank) throw Error('Blank Playtest frame');
    for (const step of steps) {
      index++;
      callbackMs = 0;
      switch (step.type) {
        case 'key': invoke('on_key', () => v.key(step.key)); break;
        case 'touch': invoke('on_touch', () => v.playtestTouch(step.gesture, step.x, step.y, step.end_x ?? step.x, step.end_y ?? step.y)); break;
        case 'tick':
          elapsed_ms += step.ms;
          v.setClock(PLAYTEST_EPOCH_MS + elapsed_ms);
          invoke('on_tick', () => v.tick());
          break;
        case 'net_mock': network = step; break;
      }
      drainNetwork();
      const measured = frame(step);
      evidence.push({index: index + 1, type: step.type, ...measured});
      if (!measured.non_blank) throw Error('Blank Playtest frame');
      const expectedChange = step.expect?.changed ?? (step.type === 'net_mock' ? undefined : true);
      if (expectedChange !== undefined && measured.changed !== expectedChange) {
        throw Error(expectedChange ? 'Frozen Playtest frame: expected screen change' : 'Unexpected Playtest screen change');
      }
      for (const [key, value] of Object.entries(step.expect?.state ?? {})) {
        if (!measured.state || !Object.hasOwn(measured.state, key) || measured.state[key] !== value) {
          throw Error('Playtest state mismatch: ' + key);
        }
      }
    }
    return {ok: true as const, initial, steps: evidence, einkSummary: summary()};
  } catch (e) {
    const fixHints = finishHints(e);
    return {ok: false as const, initial, steps: evidence, einkSummary: summary(),
      failed_step: index + 1, error: (e as Error).message, ...(fixHints.length ? {fix_hints: fixHints} : {})};
  } finally {
    v.setClock(undefined);
  }
}

// Preemptive Worker isolation (A1): prevents infinite or heavy drawing loops inside WASM
// from blocking the main HTTP/SSE event loop, terminating hung checks after 4.5s wall time.
let queue: Promise<unknown> = Promise.resolve();
let pendingChecks = 0;
let checkWorker: any = null;
let checkSeq = 0;
let workerEnvPromise: Promise<{Worker: any; workerPath: string} | null> | undefined;

function getWorkerEnv() {
  return (workerEnvPromise ??= (async () => {
    try {
      const wt = await import('node:worker_threads');
      if (!wt.isMainThread) return null;
      const {fileURLToPath} = await import('node:url');
      const p = fileURLToPath(new URL('./vm-check-worker.mjs', import.meta.url));
      return existsSync(p) ? {Worker: wt.Worker, workerPath: p} : null;
    } catch {
      return null;
    }
  })());
}

function runInWorker(WorkerCtor: any, workerPath: string, spec: any, mockNet?: MockNetMap, options?: VmCheckOptions): Promise<any> {
  return new Promise((resolve, reject) => {
    let w = checkWorker;
    if (!w) {
      const created = new WorkerCtor(workerPath, {resourceLimits: {maxOldGenerationSizeMb: 96}});
      created.on('error', () => { if (checkWorker === created) checkWorker = null; });
      created.on('exit', () => { if (checkWorker === created) checkWorker = null; });
      created.unref();
      checkWorker = created;
      w = created;
    }
    const id = ++checkSeq;
    let settled = false;
    w.ref();
    const cleanup = () => {
      clearTimeout(timer);
      w?.off('message', onMsg);
      w?.off('error', onErr);
      w?.off('exit', onExit);
      if (checkWorker === w && pendingChecks <= 1) w.unref();
    };
    const killWorker = () => {
      if (checkWorker === w) checkWorker = null;
      try { w?.terminate(); } catch {}
    };
    const onMsg = (m: any) => {
      if (!m || m.id !== id || settled) return;
      settled = true;
      cleanup();
      if (m.ok) resolve(m.value);
      else reject(finishError(m.error || 'JS check failed', ...(m.fix_hints ?? [])));
    };
    const onErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      killWorker();
      reject(err);
    };
    const onExit = (code: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (checkWorker === w) checkWorker = null;
      reject(Error(`JS check worker exited unexpectedly (code ${code})`));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      killWorker();
      reject(Error(`JS check timed out after ${WORKER_WALL_TIMEOUT_MS}ms on server: infinite loop or excessive drawing in handler`));
    }, WORKER_WALL_TIMEOUT_MS);

    w.on('message', onMsg);
    w.on('error', onErr);
    w.on('exit', onExit);
    try {
      w.postMessage({id, spec, mockNet, options});
    } catch (e) {
      settled = true;
      cleanup();
      reject(e);
    }
  });
}

export function checkJs(spec: any, mockNet?: MockNetMap, options?: VmCheckOptions): Promise<any> {
  if (pendingChecks >= MAX_PENDING_CHECKS) {
    return Promise.reject(Object.assign(Error('真机校验队列繁忙，请稍后重试'), {status: 429, code: 'CHECK_BUSY'}));
  }
  pendingChecks++;
  const run = queue.then(async () => {
    const env = await getWorkerEnv();
    const files = spec.js?.files;
    try {
      const report = await (env ? runInWorker(env.Worker, env.workerPath, spec, mockNet, options) : runCheckDirect(spec, mockNet, options));
      if (files && report?.ok === false && typeof report.error === 'string') {
        report.error = appendPreflightHints(report.error, files);
      }
      return report;
    } catch (error) {
      if (files && error instanceof Error) error.message = appendPreflightHints(error.message, files);
      throw error;
    }
  });
  queue = run.catch(() => {});
  return run.finally(() => { pendingChecks = Math.max(0, pendingChecks - 1); });
}

export function runPlaytest(spec: any, steps: unknown) {
  if (!spec.js) throw Error('Playtest requires a JS app');
  if (new TextEncoder().encode(JSON.stringify(steps)).length > 16384) throw Error('Playtest steps exceed 16 KiB');
  return checkJs(spec, undefined, {steps: playtestSteps.parse(steps)}) as Promise<ReturnType<typeof replay>>;
}

export async function runCheckDirect(spec: any, mockNet?: MockNetMap, options?: VmCheckOptions) {
  const v = await load();
  if (options?.steps) return replay(v, spec, options.steps);
  const regressions = lockedRegressionCases(spec.js.files?.['tests/playtest.json'], options?.lockedPlaytest);
  const keys = ['ok', 'up', 'down', 'ok', 'down', 'up', ...(spec.js.wave ? ['wave'] : [])];
  const frames = spec.js.asset ? 64 : (spec.js.photos?.length ?? 0);
  let slowest = 0;
  const bundle = spec.js.files ? bundleProject(spec.js) : null;
  const source = bundle?.source ?? spec.js.source;
  const fixHints = assertSdkSource(source, spec.js.sdk_abi);
  const jsSrc = sdkPreamble(spec.js.sdk_abi) + buildFontPreamble(spec.js.font) + ensureVoiceComponentSource(source);
  let activeSrc = jsSrc;
  const timed = (fn: () => number, where: string, retryOnJitter = true, limitMs = DEVICE_LIMIT_MS, ctxSrc = activeSrc) => {
    const locate = bundle ? (line: number) => {
      const preambleLines = ctxSrc.slice(0, ctxSrc.length - source.length).split('\n').length - 1;
      const location = resolveBundleLine(bundle, line - preambleLines);
      return location ? location.path + ':' + location.line : undefined;
    } : undefined;
    v.clearLog();
    const t = performance.now(), r = fn();
    let ms = (performance.now() - t) * DEVICE_SLOWDOWN;
    if (r !== 0) fail(where, v.log(), ctxSrc, locate);
    for (const request of v.netQueue) checkPublicRequest(request, spec);
    assertScreenFit(v, where);
    if (ms > limitMs && retryOnJitter && ms < 60000) {
      // Single idempotent retry filters out transient Node GC / OS scheduler hiccups.
      v.clearLog();
      const t2 = performance.now(), r2 = fn();
      const ms2 = (performance.now() - t2) * DEVICE_SLOWDOWN;
      if (r2 !== 0) fail(where, v.log(), ctxSrc, locate);
      for (const request of v.netQueue) checkPublicRequest(request, spec);
      assertScreenFit(v, where);
      ms = Math.min(ms, ms2);
    }
    slowest = Math.max(slowest, ms);
    if (ms > limitMs) {
      throw Error(`${where} would take about ${Math.round(ms)} ms on the device; handlers must stay under ${limitMs} ms`);
    }
  };

  const formatIssues = (m: ReturnType<Note4Vm['layout']>, label?: string) => {
    if (!m || m.maxX < 0 || !m.issues?.length) return [] as string[];
    const pfx = label ? `[${label}] ` : '';
    const seen = new Set<string>();
    const out: string[] = [];
    for (const it of m.issues) {
      let msg = '';
      const sideNames = ['', '左', '右', '上', '下'];
      const sideTips = ['', '请增大文字 x 或左移容器', '请缩短文案/用 ui.measure() 或加宽容器', '请下移文字 y 或上移容器', '请上移文字 y 或增高卡片 h'];
      switch (it.code) {
        case 1: { const s = it.detail >> 12, px = it.detail & 0xfff; msg = `${pfx}文字超出/骑跨卡片${sideNames[s] ?? ''}边框 ${px}px（位置 x=${it.x}, y=${it.y}），${sideTips[s] || '请调整坐标或尺寸'}`; break; }
        case 2: { const s = it.detail >> 12, px = it.detail & 0xfff; msg = `${pfx}文字离卡片${sideNames[s] ?? ''}边框偏近（仅余 ${px}px，位置 x=${it.x}, y=${it.y}），建议留足内边距`; break; }
        case 3: msg = `${pfx}白条/色块/图形(x=${it.x}, y=${it.y})在文字(y=${it.detail})之后绘制并直接遮挡文字！背景框与按钮底条必须先画在文字下面`; break;
        case 4: msg = `${pfx}按钮/浮层框(x=${it.x}, y=${it.y})边缘裁切到旁边文字(y=${it.detail})，请拉开间距或明确遮盖层级`; break;
        case 5: msg = `${pfx}两处文字互相重叠（位置 x=${it.x}, y=${it.y}，重叠宽 ${it.detail}px），请调整坐标与行距`; break;
        case 6: msg = `${pfx}文字(x=${it.x}, y=${it.y})压在分割线/进度条(y=${it.detail})上，请分开垂直位置`; break;
        case 7: msg = `${pfx}文字与背景/白条对比度不足（${it.detail}% 笔画融进底色，位置 x=${it.x}, y=${it.y}），浅底配深字(0..4)、深底配白字(14..15)`; break;
        case 8: msg = `${pfx}文字靠近屏幕物理边框（最小边距 ${it.detail}px，区域 x:${m.minX}..${m.maxX}, y:${m.minY}..${m.maxY}），建议外边距 >= 14px 防外壳遮挡`; break;
      }
      if (msg && !seen.has(msg)) { seen.add(msg); out.push(msg); }
    }
    return out;
  };
  const layoutErrors: string[] = [];
  const layoutHints: string[] = [];
  const mode = spec.js.refresh ?? 'fast';
  const refresh = refreshBudget(mode);
  let previousFrame: Uint8Array | undefined;
  const mergeLayout = (label: string, pixels = v.pixels(false)) => {
    const clear = v.takeClear();
    if (label === 'on_start' || label.startsWith('key:')) {
      const previous = previousFrame;
      refresh.present(clear, v.tickMs(), !previous || pixels.some((gray, i) => gray !== previous[i]));
      previousFrame = pixels;
    }
    const audit = auditEinkFrame(pixels, clear ? 'clear' : mode);
    for (const [target, notes] of [[layoutErrors, audit.error ? [audit.error] : []], [layoutHints, audit.hints]]) {
      for (const note of notes) {
        const msg = `[${label}] ${note}`;
        if (target.length < 8 && !target.includes(msg)) target.push(msg);
      }
    }
    const m = v.layout?.() ?? null;
    if (!m || m.maxX < 0 || !m.issues?.length) return;
    for (const it of m.issues) {
      const severe = [1, 3, 4, 5, 6, 7].includes(it.code);
      const msgs = formatIssues({...m, issues: [it]}, label);
      const msg = msgs[0];
      if (!msg) continue;
      const target = severe ? layoutErrors : layoutHints;
      if (target.length < 8 && !target.includes(msg)) target.push(msg);
    }
  };

  // 1. Offline + interactive check
  const offlineSrc = spec.js.conn_mode === 'relay' ? mockNetPreamble('relay') + jsSrc : jsSrc;
  activeSrc = offlineSrc;
  timed(() => v.start(offlineSrc, {}, mode, frames), 'on_start', true);
  if (!v.dirty()) throw Error('on_start must draw the first screen and call ui.present()');
  const firstPixels = v.pixels(false);
  mergeLayout('on_start', firstPixels);
  const first = sketch(firstPixels);
  const responses: string[] = [];
  for (const k of keys) {
    timed(() => v.key(k), `on_key('${k}')`);
    const redrew = v.dirty();
    responses.push(`${k}:${redrew ? 'redraw' : 'no redraw'}`);
    if (redrew) mergeLayout(`key:${k}`);
  }
  if (!responses.some(r => r.endsWith(':redraw'))) {
    throw Error('No key changes the screen; every app must respond to the three keys');
  }
  let dropped = 0;
  for (const q of v.netQueue.splice(0)) {
    timed(() => v.net(q.key, 0, ''), `on_net('${q.key}',0)`, true, NET_LIMIT_MS);
    if (v.dirty()) mergeLayout(`on_net('${q.key}',0)`);
    dropped++;
  }
  if (v.tickMs() > 0) {
    timed(() => v.tick(), 'on_tick');
    if (v.dirty()) mergeLayout('on_tick');
  }
  const store = v.store();
  const lastSketch = sketch(v.pixels(false));

  // 2. Optional sandboxed mock_net verification (zero real network!)
  let mockTested = 0;
  let mockSketch: string | undefined;
  if (mockNet && typeof mockNet === 'object' && Object.keys(mockNet).length > 0) {
    activeSrc = mockNetPreamble(spec.js.conn_mode) + jsSrc;
    timed(() => v.start(activeSrc, {}, mode, frames), 'on_start(mock_net)', true);
    if (v.dirty()) mergeLayout('on_start(mock_net)');
    const queued = v.netQueue.splice(0);
    for (const q of queued) {
      const entry = mockNet[q.key] ?? mockNet['*'];
      if (!entry) continue;
      const status = Number.isInteger(entry.status) ? Number(entry.status) : 200;
      const bodyStr = typeof entry.body === 'string' ? entry.body : JSON.stringify(entry.body ?? {});
      checkPublicResponse(checkPublicRequest(q, spec), status, bodyStr);
      const where = `on_net('${q.key}',${status}) [mock_net]`;
      timed(() => v.net(q.key, status, bodyStr.slice(0, 65536)), where, true, NET_LIMIT_MS);
      if (v.dirty()) mergeLayout(where);
      mockTested++;
    }
    if (mockTested > 0) {
      mockSketch = sketch(v.pixels(false));
    }
  }

  // 3. Declarative Voice Agent (agent.config) tool-probe & Finish Gate verification
  let agentToolsProbed = 0;
  let agentRole = '';
  activeSrc = offlineSrc;
  timed(() => v.start(offlineSrc, {}, mode, frames), 'on_start(agent_probe)', true);
  v.dirty();
  const agInfo = (v as any).agent?.() ?? {configured: false, toolCount: 0, role: '', tools: []};
  if (spec.js.voice && spec.js.voice.mode && spec.js.voice.mode !== 'off' && !agInfo.configured) {
    throw Error(
      'js.voice 已开启语音模式，但源码未在 on_start() 中调用 agent.config({ role, state, tools, on_event }) 注册端侧语音智能体！'
    );
  }
  if (agInfo.configured) {
    agentRole = agInfo.role;
    timed(() => ((v as any).agentState().ok ? 0 : -1), 'agent.state()');
    timed(() => (v as any).agentEmit('listening', '请说话…'), 'agent.on_event(listening)');
    if (v.dirty()) mergeLayout('agent:listening');
    for (let i = 0; i < agInfo.toolCount; i++) {
      const tname = agInfo.tools[i]?.function?.name ?? `tool_${i}`;
      timed(() => ((v as any).agentProbe(i).ok ? 0 : -1), `agent.tool('${tname}')`);
      agentToolsProbed++;
      if (v.dirty()) mergeLayout(`agent:${tname}`);
    }
    timed(() => (v as any).agentEmit('done', '已为你更新看板。'), 'agent.on_event(done)');
    if (v.dirty()) mergeLayout('agent:done');
  }

  const srcStr = String(spec.js.source ?? '');
  if (layoutErrors.length > 0 && /ui\.font\(['"](?:sans|serif|display|display_lg)['"]\)[\s\S]{0,160}ui\.text\([^;\n]+,\s*[234]\s*,/.test(srcStr)) {
    layoutErrors.push('排查提示：检测到在 AA 抗锯齿字体（sans/serif/display/display_lg）下给 ui.text 传了 scale>=2！AA 字体自带 20/24/36/48px 原生高度，传 scale=2/3 会变成 72–144px 巨字直接重叠并穿出卡片；请把所有 AA 字体的 ui.text(..., scale, ...) 全部改为 scale=1（要更大字直接切 display 或 display_lg，不要改 scale）！');
  } else if (layoutErrors.length > 0 && /ui\.font\(['"](?:display_lg|display|serif)['"]\)/.test(srcStr)) {
    layoutErrors.push('排查提示：ui.font() 是持久状态，画完 display_lg(48px)/display(36px)/serif(24px) 大字或标题后，务必立刻调用 ui.font(\'sans\') 切回 20px 正文，避免后续文字以超大字号重叠或溢出边框。');
  }

  const regressionCases: string[] = [];
  const refreshHints = new Set(refresh.summary().hints);
  const verifiedActions: string[] = [];
  const verifiedIcons = new Set<string>();
  const iconHints = new Set<string>();
  const layout = options?.appLayout;
  if (layout?.screens.some(screen => screen.actions)) {
    const root = layout.screens[0].id;
    const slots = new Map(layout.screens.flatMap(screen => {
      const component = screen.components.find(item => item.kind === 'key_hints' && item.icon);
      const slot = screen.actions?.find(action => action.primary)?.pictogram ??
        (component?.icon ? {icon: component.icon, x: component.x, y: component.y + 2} : undefined);
      return slot ? [[screen.id, slot] as const] : [];
    }));
    const masks = new Map<typeof APP_ICONS[number], Uint8Array>();
    for (const {icon} of slots.values()) {
      if (masks.has(icon)) continue;
      v.start(APP_UI_SOURCE + `\nfunction on_start(){ui.clear(15);n4Icon("${icon}",0,0,0);ui.present();}`, {}, 'clear');
      const pixels = v.pixels(false);
      masks.set(icon, Uint8Array.from({length: 256}, (_, i) => pixels[(i >> 4) * sdkScreen.width + (i & 15)] < 8 ? 1 : 0));
    }
    const inspectFrame = (pixels: Uint8Array, screen: unknown) => {
      if (typeof screen !== 'string') return;
      const slot = slots.get(screen);
      if (!slot || slot.x < 0 || slot.y < 0 || slot.x + 16 > sdkScreen.width || slot.y + 16 > sdkScreen.height) return;
      const {icon, x, y} = slot;
      const mask = masks.get(icon)!;
      let ink = 0, backdrop = 0, marks = 0;
      for (let i = 0; i < mask.length; i++) {
        const gray = pixels[(y + (i >> 4)) * sdkScreen.width + x + (i & 15)];
        if (mask[i]) { ink += gray; marks++; } else backdrop += gray;
      }
      const background = backdrop / (mask.length - marks);
      const foreground = ink / marks;
      const contrast = Math.abs(background - foreground);
      let matchingMarks = 0;
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        const gray = pixels[(y + (i >> 4)) * sdkScreen.width + x + (i & 15)];
        if (Math.sign(background - foreground) * (background - gray) >= 6) matchingMarks++;
      }
      if (contrast < 7 || matchingMarks < marks * 0.9) {
        iconHints.add(`Pictogram ${screen}: consider n4Icon("${icon}",${x},${y},0) instead of a repeated key hint.`);
        return;
      }
      verifiedIcons.add(screen);
    };
    for (const action of interactionCases(layout)) {
      const result = replay(v, spec, action.steps, mockNet, slots.size ? inspectFrame : undefined, true);
      for (const hint of result.einkSummary.waveformBudget.hints) refreshHints.add(hint);
      if (result.initial && result.initial.state?.screen !== root) {
        layoutErrors.push(`Interaction: on_start must render screen "${root}" and on_playtest_state() must return its actual ID as screen.`);
        break;
      }
      if (!result.ok) {
        const step = result.failed_step;
        const from = step > 1 ? action.steps[step - 2]?.expect?.state?.screen ?? root : root;
        const input = step ? action.steps[step - 1] : undefined;
        const target = input?.expect?.state?.screen;
        const actual = result.steps.at(-1)?.state?.screen;
        const where = input?.type === 'key' ? `key "${input.key}" on "${from}"` : input ? `input on "${from}"` : 'on_start';
        const fix = input?.type === 'key' && result.error.startsWith('Frozen Playtest frame')
          ? ` Update on_key("${input.key}") on "${from}" to render a visibly different frame for "${target}" immediately, without waiting for a tick or network response. Do not declare refresh-only or no-op keys as navigation.`
          : ' Match the declared action and target screen.';
        layoutErrors.push(`Interaction ${action.label}: replay step ${step} (${where}) failed: ${result.error}.${target ? ` Expected screen "${target}"; observed ${JSON.stringify(actual ?? null)}.` : ''}${fix}`);
        break;
      }
      const failedEdge = action.edgeSteps.find(steps => !replay(v, spec, steps, mockNet, undefined, true).ok);
      if (failedEdge) {
        const point = failedEdge.at(-1);
        if (point?.type === 'touch') layoutErrors.push(`Interaction ${action.label}: tap at (${point.x},${point.y}) did not verify. Implement the whole declared touch target, not just its center.`);
        break;
      }
      verifiedActions.push(action.label);
    }
  }
  let einkSummary: ReturnType<typeof summarizeEink> | undefined;
  for (const test of regressions) {
    const result = replay(v, spec, test.steps);
    if (!result.ok) throw finishError('Playtest regression ' + test.id + ' failed at step ' + result.failed_step + ': ' + result.error,
      ...(result.fix_hints ?? []));
    regressionCases.push(test.id);
    for (const hint of result.einkSummary.waveformBudget.hints) refreshHints.add(hint);
    if (!einkSummary || result.einkSummary.einkScore < einkSummary.einkScore) einkSummary = result.einkSummary;
  }

  return {
    engine: 'device-mquickjs-wasm',
    slowest_handler_ms_estimate: Math.round(slowest),
    keys: responses,
    net_requests_tested_offline: dropped,
    mock_net_tested: mockTested,
    ...(agInfo.configured ? {agent_configured: true, agent_role: agentRole, agent_tools_probed: agentToolsProbed} : {}),
    oob_pixels: 0,
    finish_gate_passed: layoutErrors.length === 0,
    ...(fixHints.length ? {fix_hints: fixHints} : {}),
    ...(regressionCases.length ? {regression_cases: regressionCases} : {}),
    ...(verifiedActions.length ? {verified_actions: verifiedActions} : {}),
    ...(verifiedIcons.size ? {verified_icons: [...verifiedIcons]} : {}),
    ...(einkSummary ? {einkSummary} : {}),
    ...(layoutErrors.length ? {layout_errors: layoutErrors} : {}),
    ...(layoutHints.length || iconHints.size || refreshHints.size ? {layout_hints: [...layoutHints, ...iconHints, ...refreshHints]} : {}),
    store_keys: Object.keys(store).length,
    store_bytes: Object.values(store).reduce((n, s) => n + new TextEncoder().encode(s).length, 0),
    first_screen_sketch: first,
    last_screen_sketch: lastSketch,
    ...(mockSketch ? {mock_screen_sketch: mockSketch} : {}),
    hardware: 'UNVERIFIED',
  };
}
