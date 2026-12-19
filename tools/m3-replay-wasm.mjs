import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

async function replay(snapshot, checkGoalRange) {
  const {readZxa} = await import('/sdk/zxa.js');
  const {matchesCounterText} = await import('/counter-glyphs.mjs');
  const {hasWhiteGaps, hasWhiteMargins, matchNumberLine, matchesCupGauge} = await import('/counter-presentation.mjs');
  const font = new Uint8Array(await (await fetch('/counter-font')).arrayBuffer());
  const abi = await import('/sdk/app-abi.js');
  const {ids, startTime, scenario, expected} = snapshot
    ? {startTime: Date.UTC(2026, 11, 17, 15, 59)}
    : await (await fetch('/fixture')).json();
  const {CALL_OFFSETS: off, RESOURCE_OPS, ABI_VERSION, CALL_SIZE, RX_BYTES, TX_BYTES, PIXEL_BYTES, PIXEL_BLOCKS} = abi;
  const events = {start: 0, close: 3, tick: 4, reply: 5, key: 7};
  const keys = {up: 1, down: 2, ok: 3};
  const ops = {read: 0x102, write: 0x103, clock: 0x400, asset: RESOURCE_OPS.ASSET_READ};
  const width = 480, height = 800, stride = width / 4;
  const decoder = new TextDecoder();
  const files = new Map();
  const frames = [];
  const report = [];
  let now;
  const pixel = (frame, x, y) => (frame[y * stride + (x >> 2)] >> (6 - (x & 3) * 2)) & 3;
  const expect = (frame, str, x, y, scale, fg = 0, bg = 3) => !!frame && matchesCounterText(font,
    (px, py) => pixel(frame, px, py), str, x, y, scale, fg, bg);
  const countText = (frame, count, target) => !!frame && matchNumberLine(
    (x, y) => pixel(frame, x, y), count + ' / ' + target, 32, 178, 3, true);
  const cups = (frame, count, target) => !!frame && matchesCupGauge(
    (x, y) => pixel(frame, x, y), count, target, 32, 290, 416, 60, 3);
  const readable = (frame, labels, actions, count, target, focus) =>
    !!frame && hasWhiteMargins((x, y) => pixel(frame, x, y), width, height, 32, 40, 756, 3) &&
    hasWhiteGaps((x, y) => pixel(frame, x, y), 32, 416, 3,
      [[88, 106], [108, 134], [166, 178], [242, 250], [282, 290], [350, 359], [391, 404], [406, 424]]) &&
    expect(frame, labels[0], 32, 40, 3) && expect(frame, labels[1], 32, 134, 2) &&
    countText(frame, count, target) &&
    expect(frame, labels[2], 32, 250, 2) && (!labels[3] || expect(frame, labels[3], 32, 359, 2)) &&
    actions.length > 0 &&
    actions.every((label, i) => {
      const y = 424 + i * 68, selected = i === focus;
      return pixel(frame, 32, y) === (selected ? 0 : 3) &&
        pixel(frame, 447, y + 59) === (selected ? 0 : 1) &&
        hasWhiteGaps((x, y) => pixel(frame, x, y), 32, 416, 3, [[y + 60, y + 68]]) &&
        expect(frame, label, 78, y + 14, 2, selected ? 3 : 0, selected ? 0 : 3);
    });

  function check(value, message) {
    if (!value) throw new Error(message);
  }
  const equal = (actual, want, message) => check(JSON.stringify(actual) === JSON.stringify(want),
    message + ': ' + JSON.stringify({actual, want}));
  const hash = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  const pack = pixels => {
    let binary = '';
    for (let i = 0; i < pixels.length; i += 8192) binary += String.fromCharCode(...pixels.subarray(i, i + 8192));
    return btoa(binary);
  };

  function state(bytes) {
    check(bytes?.length === 696 && decoder.decode(bytes.subarray(0, 4)) === 'WTR1', 'Invalid state file');
    const file = new DataView(bytes.buffer, bytes.byteOffset);
    const u16 = offset => file.getUint16(offset, true);
    const u32 = offset => file.getUint32(offset, true);
    return {version: 1, utcOffsetMinutes: u16(4) - 720, count: u16(10),
      history: Array.from({length: bytes[14]}, (_, i) => {
        const offset = 16 + i * 8;
        return {date: u32(offset), count: u16(offset + 4), target: u16(offset + 6)};
      }), lastDate: u32(6), undoStack: Array.from({length: bytes[15]}, (_, i) => u16(496 + i * 2)),
      params: {dailyTarget: u16(12)}};
  }

  function session(instance, pkg) {
    const {memory, note_app_buffer: buffer, note_app_run: run} = instance.exports;
    const id = pkg.info.id;
    let requestBase = 1, frameId = 0, pixels;
    const callback = (event, key = 0, reply) => {
      const ptr = buffer();
      const call = new Uint8Array(memory.buffer, ptr, CALL_SIZE);
      const view = new DataView(memory.buffer, ptr, CALL_SIZE);
      call.fill(0);
      const put = (index, value) => view.setUint32(index, value, true);
      const get = index => view.getUint32(index, true);
      for (const [name, value] of Object.entries({version: ABI_VERSION, size: CALL_SIZE, event, width,
        height, screen_width: width, screen_height: height, layout_generation: 1, pixel_format: 2,
        input_key: key, request_base: requestBase, request_limit: 4, heap_limit: pkg.info.heap_bytes})) put(off[name], value);
      if (reply) {
        const s = off.service_result;
        put(s, reply.op);
        put(s + 4, reply.id);
        put(s + 12, reply.status);
        put(s + 16, reply.flags ?? 0);
        put(s + 20, reply.arg0 ?? 0);
        put(s + 36, reply.bytes.length);
        check(reply.bytes.length <= RX_BYTES, 'SDK reply exceeds RX budget');
        call.set(reply.bytes, off.rx);
      }
      check(run() === 0, 'SDK callback failed: ' + event);
      check(get(off.log_count) === 0, 'SDK callback logged an error: ' + event);
      const blocks = get(off.block_count);
      const flags = get(off.frame_flags);
      if (flags) {
        check(flags === 3 && get(off.frame_id) > frameId && blocks > 0 && blocks <= PIXEL_BLOCKS,
          'Expected one committed frame');
        frameId = get(off.frame_id);
        pixels = new Uint8Array(stride * height);
        let nextY = 0;
        for (let i = 0; i < blocks; i++) {
          const b = off.blocks + i * 24;
          const x = get(b), y = get(b + 4), w = get(b + 8), h = get(b + 12), s = get(b + 16), offset = get(b + 20);
          check(x === 0 && y === nextY && w === width && h > 0 && y + h <= height && s === stride &&
            offset + h * s <= PIXEL_BYTES, 'Invalid frame band');
          pixels.set(call.subarray(off.pixels + offset, off.pixels + offset + h * s), y * stride);
          nextY += h;
        }
        check(nextY === height, 'Incomplete frame');
      } else check(blocks === 0, 'Frame band without commit');
      const requests = get(off.request_count);
      check(requests <= 1, 'Expected serial SDK services');
      if (!requests) return null;
      const r = off.requests, offset = get(r + 32), length = get(r + 36);
      check(offset + length <= TX_BYTES && get(r + 4) === requestBase, 'Invalid request bounds or request ID');
      return {op: get(r), id: requestBase++, flags: get(r + 16), arg0: get(r + 20), arg1: get(r + 24),
        arg2: get(r + 28), bytes: call.slice(off.tx + offset, off.tx + offset + length)};
    };
    return {
      pixels: () => pixels,
      drive(event) {
        const prior = frameId;
        let request = callback(events[event] ?? events.key, keys[event]);
        let services = 0;
        while (request) {
          check(++services <= 4, 'Unexpected SDK service loop');
          const {op, id: sequence, bytes} = request;
          const reply = {op, id: sequence, status: 0, bytes: new Uint8Array()};
          switch (op) {
            case ops.asset: {
              const path = decoder.decode(bytes);
              const content = pkg.assets.find(asset => asset.path === path)?.content;
              check(content && request.arg0 === 0 && content.length <= request.arg1 && request.arg1 <= RX_BYTES,
                'Invalid asset request');
              reply.bytes = content;
              break;
            }
            case ops.read:
              check(request.flags === 1 && request.arg0 === 0 && request.arg1 === 0 &&
                request.arg2 === 697 && decoder.decode(bytes) === 'water-state.bin', 'Invalid file read');
              if (files.has(id)) reply.bytes = files.get(id).bytes;
              else reply.status = 4;
              break;
            case ops.write: {
              const length = bytes[0] | bytes[1] << 8;
              check(request.flags === 1 && request.arg0 === 0 && request.arg1 === 0 &&
                decoder.decode(bytes.subarray(2, 2 + length)) === 'water-state.bin' && bytes.length - 2 - length === 696,
              'Invalid file write');
              files.set(id, {bytes: bytes.slice(2 + length), writes: (files.get(id)?.writes ?? 0) + 1});
              break;
            }
            case ops.clock: {
              reply.flags = 4;
              reply.arg0 = 480;
              reply.bytes = new Uint8Array(16);
              const clock = new DataView(reply.bytes.buffer);
              clock.setBigInt64(0, BigInt(now / 1000), true);
              clock.setBigUint64(8, BigInt(now - startTime), true);
              break;
            }
            default: throw new Error('Unexpected SDK service: ' + op);
          }
          request = callback(events.reply, 0, reply);
        }
        if (event !== 'close') check(frameId > prior && pixels, 'Missing frame after ' + event);
        return pixels;
      }
    };
  }

  if (snapshot) {
    const response = await fetch('/packages/snapshot');
    check(response.ok, 'Package not found');
    const bytes = await response.arrayBuffer();
    const pkg = await readZxa(new File([bytes], 'snapshot.zxa'));
    now = startTime;
    const player = session(await WebAssembly.instantiate(pkg.module), pkg);
    const pixels = player.drive('start');
    const checks = [];
    const goalFrames = {};
    const asset = pkg.assets.find(item => item.path === 'water-tracker.ink')?.content;
    if (asset) {
      const operations = [];
      const labels = [], actions = [];
      let offset = 14;
      const label = () => {
        const length = asset[offset++];
        const result = decoder.decode(asset.subarray(offset, offset + length));
        offset += length;
        return result;
      };
      for (let i = 0; i < 4; i++) labels.push(label());
      for (let i = 0; i < asset[13]; i++) {
        operations.push(asset[offset]);
        offset += 3;
        actions.push(label());
      }
      const observe = () => state(files.get(pkg.info.id)?.bytes);
      const header = new DataView(asset.buffer, asset.byteOffset);
      const target = header.getUint16(4, true);
      const coldState = checkGoalRange && files.get(pkg.info.id).bytes.slice();
      const record = (id, test) => {
        try { checks.push({id, status: test() ? 'pass' : 'fail'}); }
        catch { checks.push({id, status: 'fail'}); }
      };
      record('daily-counter.cold-start', () => observe().count === 0 && observe().params.dailyTarget === target);
      let focus = 0;
      const tap = index => {
        for (let steps = 0; focus !== index && steps < operations.length; steps++) {
          player.drive('down');
          focus = (focus + 1) % operations.length;
        }
        player.drive('ok');
      };
      const increment = operations.indexOf(1), undo = operations.indexOf(2);
      let incrementPixels, undoPixels;
      if (increment !== -1) record('daily-counter.increment', () => {
        tap(increment);
        incrementPixels = player.pixels();
        return observe().count === 1 && observe().undoStack[0] === 0;
      });
      if (increment !== -1 && undo !== -1) record('daily-counter.undo', () => {
        tap(undo);
        undoPixels = player.pixels();
        return observe().count === 0 && observe().undoStack.length === 0;
      });
      record('daily-counter.readable-content', () => readable(pixels, labels, actions, 0, target, 0) &&
        (increment === -1 || readable(incrementPixels, labels, actions, 1, target, increment)) &&
        (undo === -1 || increment === -1 || readable(undoPixels, labels, actions, 0, target, undo)));
      if (increment !== -1 && undo !== -1) record('daily-counter.visible-count-change', () =>
        countText(pixels, 0, target) && countText(incrementPixels, 1, target) && countText(undoPixels, 0, target) &&
        cups(pixels, 0, target) && cups(incrementPixels, 1, target) && cups(undoPixels, 0, target));
      if (checkGoalRange) {
        const min = header.getUint16(6, true), max = header.getUint16(8, true);
        const capture = async (n, target, save) => {
          const bytes = coldState.slice(), state = new DataView(bytes.buffer);
          state.setUint16(10, n, true);
          state.setUint16(12, target, true);
          files.set(pkg.info.id, {bytes, writes: 0});
          const app = session(await WebAssembly.instantiate(pkg.module), pkg);
          app.drive('start');
          const focus = actions.length - 1;
          for (let i = 0; i < focus; i++) app.drive('down');
          const frame = app.pixels();
          check(readable(frame, labels, actions, n, target, focus) && cups(frame, n, target),
            'Next goal-range frame failed: ' + n + ' / ' + target);
          if (save) goalFrames[n + '-of-' + target] = pack(frame);
        };
        for (let goal = min; goal <= max; goal++) await capture(0, goal, [min, 8, 9, max].includes(goal));
        await capture(max, max, true);
        if (max < 999) await capture(999, max, true);
      }
    }
    const target = pkg.info.targets.find(item => item.series === 'note' && item.model === 'zectrix-note');
    return {digest: await hash(bytes), wasm_sha256: pkg.info.sha256[target.simulator], packed_frame: pack(pixels), checks,
      ...(checkGoalRange ? {goalFrames} : {})};
  }

  for (const [variant, id] of Object.entries(ids)) {
    const packages = {};
    for (const version of [1, 2]) {
      const name = variant + '-v' + version;
      const bytes = await (await fetch('/packages/' + name)).arrayBuffer();
      const pkg = await readZxa(new File([bytes], name + '.zxa'));
      check(pkg.info.id === id && pkg.info.version_code === version && pkg.info.heap_bytes === 262144, 'Wrong package ' + name);
      equal(pkg.assets.map(asset => asset.path).sort(), variant === 'A' ?
        ['INTER-OFL.txt', 'water-tracker.ink'] : ['INTER-OFL.txt'], 'Package assets');
      packages[version] = pkg;
      report.push('load ' + name + ': ' + pkg.sha256 + ' (' + bytes.byteLength + ' B)');
    }
    let version = 1, player, index = 0;
    now = startTime;
    for (const {name, steps, advance = 0, version: incoming = version} of scenario) {
      now += advance;
      for (const event of steps) {
        if (event === 'start') {
          const pkg = packages[incoming];
          player = session(await WebAssembly.instantiate(pkg.module), pkg);
        }
        const pixels = player.drive(event);
        if (event === 'close') continue;
        const snapshot = expected[index];
        const record = files.get(id);
        const {appId, ...logicalState} = snapshot.state;
        check(appId === 'water-tracker', 'Unexpected M2 fixture app ID');
        equal(state(record.bytes), logicalState, variant + ' ' + name + ' state');
        equal(record.writes, snapshot.writes, variant + ' ' + name + ' writes');
        const {focus, count, target, labels} = snapshot.display;
        check(readable(pixels, labels.slice(0, 4), labels.slice(4), count, target, focus), 'Missing displayed text');
        for (let action = 0; action < 5; action++) {
          equal(pixel(pixels, 240, 444 + action * 68), action === focus ? 0 : 3, 'Focus pixel');
        }
        check(cups(pixels, count, target), 'Wrong cup outlines or fill');
        const digest = await hash(pixels);
        if (variant === 'A') frames[index] = digest;
        else equal(digest, frames[index], variant + ' ' + name + ' packed frame');
        index++;
      }
      version = incoming;
      const {display} = expected[index - 1];
      report.push('ok ' + variant + ' ' + name + ': ' + display.count + ' / ' + display.target + ', focus ' + display.focus);
    }
    equal(index, expected.length, 'Checkpoint count');
    report.push(variant + ': ' + index + ' state/frame checkpoints');
  }
  equal(files.size, 3, 'Storage namespace count');
  report.push('BROWSER WASM PASS: 8 scenarios × 3 variants; 18 checkpoints each; SDK parser and real Wasm callbacks.');
  return report;
}

const [sdk, artifacts, chrome, snapshot, mode] = process.argv.slice(2);
if (!sdk || !artifacts || !chrome) throw new Error('Usage: node tools/m3-replay-wasm.mjs SDK_ROOT ARTIFACT_ROOT CHROME_BIN [SNAPSHOT_ZXA]');
const fixture = snapshot ? null : execFileSync(process.execPath, [fileURLToPath(new URL('./m3-run-host.mjs', import.meta.url)),
  '--wasm-fixture']);
const paths = new Map(['zxa.js', 'app-abi.js', 'app-preview-wasm.js'].map(name =>
  ['/sdk/' + name, [join(sdk, 'docs/note/simulator', name), 'text/javascript']]));
for (const variant of ['A', 'B', 'C']) for (const version of [1, 2]) {
  const dir = variant + '-v' + version;
  paths.set('/packages/' + dir, [join(artifacts, dir, 'build/note_app.zxa'), 'application/octet-stream']);
}
if (snapshot) paths.set('/packages/snapshot', [snapshot, 'application/octet-stream']);
paths.set('/counter-glyphs.mjs', [fileURLToPath(new URL('./m3-counter-glyphs.mjs', import.meta.url)), 'text/javascript']);
for (const name of ['counter-presentation.mjs', 'counter-display.mjs']) {
  paths.set('/' + name, [fileURLToPath(new URL('../shared/unified-app/' + name, import.meta.url)), 'text/javascript']);
}
paths.set('/counter-font', [fileURLToPath(new URL('../firmware/main/js_font16.bin', import.meta.url)), 'application/octet-stream']);
const server = createServer(async (request, response) => {
  if (request.url === '/') return response.writeHead(200, {'Content-Type': 'text/html'}).end('<meta charset="utf-8">');
  if (request.url === '/fixture' && fixture) return response.writeHead(200, {'Content-Type': 'application/json'}).end(fixture);
  if (!paths.has(request.url)) return response.writeHead(404).end();
  const [path, type] = paths.get(request.url);
  try {
    const bytes = await readFile(path);
    response.writeHead(200, {'Content-Type': type}).end(bytes);
  }
  catch { response.writeHead(404).end(); }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const profile = await mkdtemp(join(tmpdir(), 'note-m3-chrome-'));
const child = spawn(chrome, ['--headless', '--disable-background-networking', '--no-first-run',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
const exited = once(child, 'exit').catch(() => {});
let socket;
try {
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
    let stderr = '';
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-4096);
      const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    });
  });
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(10000)})).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page' && tab.url === 'about:blank').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let seq = 0, onLoad;
  const pending = new Map();
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Page.loadEventFired') onLoad?.();
    pending.get(message.id)?.(message);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, 30000);
    pending.set(id, message => {
      clearTimeout(timeout);
      pending.delete(id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    socket.send(JSON.stringify({id, method, params}));
  });
  await send('Page.enable');
  const loaded = Promise.withResolvers();
  onLoad = loaded.resolve;
  await send('Page.navigate', {url: 'http://127.0.0.1:' + server.address().port});
  await loaded.promise;
  const result = await send('Runtime.evaluate', {expression: '(' + replay + ')(' + Boolean(snapshot) + ',' +
    (mode === '--goal-range') + ')', awaitPromise: true, returnByValue: true});
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
  console.log(snapshot ? JSON.stringify(result.result.value) : result.result.value.join('\n'));
} finally {
  socket?.close();
  server.close();
  if (child.kill()) await exited;
  await rm(profile, {recursive: true, force: true, maxRetries: 4});
}
