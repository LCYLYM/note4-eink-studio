import {boundedBody} from './note-next-voice';
import {digest} from './ota';
import {studioError} from './studio-confirm';
import {canonical, dailyCounterChecks, nextPins, nextUnavailable, targetScreen, type Check, type TargetCapability, type TargetKey} from './target-state';

export const MAX_ZXA_BYTES = 900_000;
export const sha256 = /^[0-9a-f]{64}$/;
export type NextBinding = {fetch(request: Request): Promise<Response>};

// The service binding is private deployment infrastructure, never a URL from a project or request.
export class NextTarget {
  constructor(private binding?: NextBinding) {}

  private async request(path: string, init?: RequestInit) {
    if (!this.binding) return null;
    try {
      return await this.binding.fetch(new Request('https://next-target.internal' + path, {
        ...init, redirect: 'error', signal: AbortSignal.timeout(path === '/build' ? 240_000 : path === '/replay' ? 55_000 : 30_000)
      }));
    } catch {
      return null;
    }
  }

  private async report() {
    const response = await this.request('/capabilities');
    if (!response?.ok) return null;
    const raw = await boundedBody(response, 4096, 'decoded');
    if (!raw) return null;
    try {
      return JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return null;
    }
  }

  async capabilities(): Promise<TargetCapability> {
    const info = await this.report();
    if (!info) return nextUnavailable;
    if (info.sdk_version !== nextUnavailable.sdk_version || canonical(info.toolchain) !== canonical(nextPins) ||
        (info.supported === true && (typeof info.generator_revision !== 'string' || !sha256.test(info.generator_revision)))) {
      return {...nextUnavailable, reason: 'TOOLCHAIN_MISMATCH'};
    }
    return info.supported === true ?
      {...nextUnavailable, supported: true, reason: undefined, generator_revision: info.generator_revision} : nextUnavailable;
  }

  async build(key: TargetKey, definition: unknown, source_digest: string, generator_revision: string) {
    const response = await this.request('/build', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({...key, source_digest, generator_revision, ...nextPins, sdk_version: nextUnavailable.sdk_version, definition}),
    });
    if (!response?.ok) studioError(422, 'UNSUPPORTED', 'Pinned NOTE Next builder unavailable');
    if (response.headers.get('x-generator-revision') !== generator_revision) {
      studioError(409, 'BUILD_STALE', 'Builder generator changed');
    }
    const bytes = await boundedBody(response, MAX_ZXA_BYTES, 'decoded');
    if (!bytes?.length || response.headers.get('x-source-sha256') !== source_digest) {
      studioError(422, 'UNSUPPORTED', 'Builder did not return a package for the requested source');
    }
    return {bytes, ...await this.verify(bytes)};
  }

  async verify(bytes: Uint8Array<ArrayBuffer>) {
    const info = await this.report();
    if (info?.sdk_version !== nextUnavailable.sdk_version || (info.supported !== true && info.verifier !== true)) {
      studioError(422, 'UNSUPPORTED', 'Pinned NOTE Next verifier unavailable');
    }
    const expected = await digest(bytes);
    const response = await this.request('/verify', {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: bytes
    });
    if (!response || response.status >= 500) studioError(422, 'UNSUPPORTED', 'Pinned NOTE Next verifier unavailable');
    if (!response.ok) studioError(400, 'INVALID_REQUEST', 'The NOTE Next verifier rejected this package');
    const raw = await boundedBody(response, 4096, 'decoded');
    let verified;
    try { verified = JSON.parse(new TextDecoder().decode(raw ?? undefined)); } catch {}
    if (verified?.digest !== expected || verified?.package_abi !== 'note-app-4' ||
        ![verified.elf_sha256, verified.wasm_sha256].every(hash => typeof hash === 'string' && sha256.test(hash))) {
      studioError(400, 'INVALID_REQUEST', 'ZXA package verification did not bind both payloads');
    }
    return {digest: expected, package_abi: 'note-app-4' as const,
      payloads: {elf_sha256: verified.elf_sha256 as string, wasm_sha256: verified.wasm_sha256 as string}};
  }

  async replay(bytes: ArrayBuffer, expected: string, wasm: string) {
    const response = await this.request('/replay', {
      method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: bytes
    });
    if (!response || response.status >= 500) return {reason: 'PREVIEW_RUNTIME_UNAVAILABLE' as const};
    const {width, height, stride_bytes} = targetScreen('next-zxa');
    const length = height * stride_bytes;
    const packed = response.ok ? await boundedBody(response, length, 'decoded') : null;
    if (!packed || packed.length !== length || response.headers.get('x-package-sha256') !== expected ||
        response.headers.get('x-wasm-sha256') !== wasm) return {reason: 'REPLAY_FAILED' as const};
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) pixels[i] = ((packed[i >> 2] >> (6 - 2 * (i & 3))) & 3) * 85;
    const header = response.headers.get('x-replay-checks') ?? '[]';
    let checks: Check[];
    try {
      if (header.length > 512) throw Error('Unbounded replay checks');
      const result = JSON.parse(header);
      if (!Array.isArray(result) || result.length > dailyCounterChecks.length ||
          result.some(c => !dailyCounterChecks.some(id => c?.id === id) || !['pass', 'fail'].includes(c.status)) ||
          new Set(result.map(c => c.id)).size !== result.length) throw Error('Invalid replay checks');
      checks = result.map(({id, status}) => ({id, status}));
    } catch { return {reason: 'REPLAY_FAILED' as const}; }
    return {pixels, checks};
  }
}
