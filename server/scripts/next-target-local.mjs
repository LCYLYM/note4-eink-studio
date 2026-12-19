import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, relative, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {nextGeneratorRevision, prepareSdkProject} from '../../tools/m3-run-host.mjs';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const replay = fileURLToPath(new URL('../../tools/m3-replay-wasm.mjs', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const maxPackage = 900_000;

export async function createNextTargetBinding({sdkRoot, chrome} = {}) {
  if (!sdkRoot) return undefined;
  const root = await realpath(sdkRoot);
  const within = relative(await realpath(repo), root);
  if (within === '' || within !== '..' && !within.startsWith('..' + sep)) throw Error('Configure an SDK outside the repository');
  const tools = join(root, 'tools/note_app_sdk');
  const sdk = join(tools, 'sdk.py');
  const lock = JSON.parse(await readFile(join(tools, 'sdk-lock.json'), 'utf8'));
  const load = await readFile(join(tools, 'third_party/elf_loader/idf_component.yml'), 'utf8');
  const elf_loader = load.match(/^version:\s*['"]?([\d.]+)/m)?.[1];
  const {readZxa} = await import(pathToFileURL(join(root, 'docs/note/simulator/zxa.js')));
  const {sdk: sdk_version, abi, esp_idf, xtensa_gcc: xtensa_gnu, emsdk: emscripten} = lock;
  const toolchain = {esp_idf, xtensa_gnu, elf_loader, emscripten};
  const verifier = sdk_version === '0.5.1' && abi === 'note-app-4';
  const run = (command, args, cwd, signal, timeout = 15_000) =>
    exec(command, args, {cwd, signal, timeout, maxBuffer: 4 * 1024 * 1024});
  const toolsReady = async () => {
    try {
      const [idf, gcc, emcc] = await Promise.all([
        run('idf.py', ['--version']), run('xtensa-esp-elf-gcc', ['--version']), run('emcc', ['--version'])
      ]);
      return verifier && elf_loader === lock.elf_loader && idf.stdout.includes('v' + esp_idf) &&
        gcc.stdout.includes(xtensa_gnu) && new RegExp('\\b' + emscripten.replaceAll('.', '\\.') + '\\b').test(emcc.stdout.split('\n')[0]);
    } catch { return false; }
  };
  const supported = await toolsReady();
  const generator_revision = nextGeneratorRevision();
  const canReplay = !!chrome && await access(chrome).then(() => true, () => false);
  let busy = false;
  const pending = new Map();

  async function verify(bytes) {
    const app = await readZxa(new File([bytes], 'app.zxa'));
    const target = app.info.targets.find(item => item.series === 'note' && item.model === 'zectrix-note');
    return {
      digest: app.sha256, package_abi: app.info.preview_abi,
      elf_sha256: app.info.sha256[target.native], wasm_sha256: app.info.sha256[target.simulator]
    };
  }

  async function build({rev, work_id, source_digest, definition}, signal) {
    const dir = await mkdtemp(join(tmpdir(), 'note4-next-build-'));
    try {
      const project = join(dir, 'project');
      prepareSdkProject('A', definition, project);
      const python = process.env.IDF_PYTHON_ENV_PATH ? join(process.env.IDF_PYTHON_ENV_PATH, 'bin/python') : 'python3';
      await run(python, ['-B', sdk, 'build', project, '--target', 'both'], dir, signal, 220_000);
      const pkg = join(dir, 'app.zxa');
      await run(python, ['-B', sdk, 'pack', project, '--id', 'dev.note4.studio.w' + sha256(work_id).slice(0, 20),
        '--name=' + definition.name, '--version', definition.version, '--version-code', String(rev), '--locale', 'zh-CN',
        '--gray-levels', '4', '--orientation', 'portrait', '--output', pkg], dir, signal);
      const bytes = await readFile(pkg);
      if (bytes.length > maxPackage) return new Response(null, {status: 413});
      return new Response(bytes, {headers: {'x-source-sha256': source_digest, 'x-generator-revision': generator_revision}});
    } catch (error) {
      console.error('NOTE Next build failed:', String(error.stderr || error.message).slice(-3000));
      return new Response(null, {status: 503});
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }

  return {async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/capabilities') return Response.json({supported, verifier, sdk_version, toolchain, generator_revision});
    if (path === '/build') {
      if (!supported) return new Response(null, {status: 503});
      const input = await request.json();
      if (input.target !== 'next-zxa' || !Number.isSafeInteger(input.rev) || input.rev < 1 ||
          typeof input.work_id !== 'string' || !/^[a-f0-9]{64}$/.test(input.source_digest) ||
          input.sdk_version !== sdk_version || input.generator_revision !== generator_revision ||
          Object.entries(toolchain).some(([key, value]) => input[key] !== value)) {
        return new Response(null, {status: 400});
      }
      const key = JSON.stringify([input.work_id, input.rev, input.source_digest, generator_revision]);
      if (pending.has(key)) return (await pending.get(key)).clone();
      if (busy) return new Response(null, {status: 503});
      busy = true;
      const job = build(input, request.signal);
      pending.set(key, job);
      try { return (await job).clone(); }
      finally { pending.delete(key); busy = false; }
    }
    if (!verifier || !['/verify', '/replay'].includes(path)) return new Response(null, {status: 503});
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > maxPackage) return new Response(null, {status: 413});
    let metadata;
    try { metadata = await verify(bytes); }
    catch { return new Response(null, {status: 400}); }
    if (path === '/verify') return Response.json(metadata);
    if (!canReplay || busy) return new Response(null, {status: 503});
    busy = true;
    const dir = await mkdtemp(join(tmpdir(), 'note4-next-replay-'));
    try {
      const pkg = join(dir, 'app.zxa');
      await writeFile(pkg, new Uint8Array(bytes), {mode: 0o600});
      const {stdout} = await run(process.execPath, [replay, root, dir, chrome, pkg], dir, request.signal, 45_000);
      const result = JSON.parse(stdout);
      if (result.digest !== metadata.digest || result.wasm_sha256 !== metadata.wasm_sha256) return new Response(null, {status: 400});
      return new Response(Buffer.from(result.packed_frame, 'base64'), {headers: {
        'x-package-sha256': result.digest, 'x-wasm-sha256': result.wasm_sha256, 'x-replay-checks': JSON.stringify(result.checks)
      }});
    } catch (error) {
      console.error('NOTE Next replay failed:', String(error.stderr || error.message).slice(-2000));
      return new Response(null, {status: 503});
    } finally {
      busy = false;
      await rm(dir, {recursive: true, force: true});
    }
  }};
}
