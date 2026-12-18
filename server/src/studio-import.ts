import {compile, defaults, Spec} from './compiler';
import {digest} from './ota';
import {checkJs} from './vm-check';
import sdk from '../../web/note4-sdk.json';
import {sdkAliasPreamble, sdkPreamble} from '../../web/sdk-compat.js';

export type ImportLineage = {kind: 'nd4a' | 'source'; digest: string; artifactId?: string};
const MAX_SOURCE = 65536, MAX_MANIFEST = 8192;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false});
const bad = (message: string): never => { throw Object.assign(Error(message), {status: 400}); };

export async function validateStudioImport(input: Record<string, unknown>) {
  const kind = Object.hasOwn(input, 'nd4a') ? 'nd4a' : 'source';
  if (Object.keys(input).some(key => ![kind, 'title'].includes(key)) || typeof input[kind] !== 'string') bad('需要单个 ND4A 文件或 JS 源码');
  const value = input[kind] as string;
  let bytes: Uint8Array<ArrayBuffer>, source: string, refresh: unknown = 'fast', wave = false, artifactId: string | undefined;
  let abi = sdk.abi;
  if (kind === 'nd4a') {
    if (value.length > Math.ceil((MAX_SOURCE + MAX_MANIFEST + 12) / 3) * 4) bad('ND4A 文件过大或包含资源');
    try { bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0)); }
    catch { return bad('无效的 ND4A 文件编码'); }
    if (bytes.length < 12 || bytes[0] !== 78 || bytes[1] !== 68 || bytes[2] !== 52 || bytes[3] !== 65) bad('无效的 ND4A 文件头');
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const manifestSize = header.getUint32(4, true), payloadSize = header.getUint32(8, true);
    if (!manifestSize || manifestSize > MAX_MANIFEST || !payloadSize || payloadSize > MAX_SOURCE ||
        12 + manifestSize + payloadSize !== bytes.length) bad('ND4A 文件长度不正确或包含资源');
    let manifest;
    try {
      manifest = JSON.parse(decoder.decode(bytes.subarray(12, 12 + manifestSize)));
      source = decoder.decode(bytes.subarray(12 + manifestSize));
    } catch { return bad('ND4A 清单或源码不是有效的 UTF-8'); }
    if (!manifest || manifest.template !== 'js' || manifest.abi !== 3 ||
        !sdk.compatibleAbis.includes(manifest.sdk_abi ?? sdk.legacyAbi)) {
      bad('仅支持与当前 SDK 兼容的可编辑 JS ND4A');
    }
    if (manifest.frames || manifest.asset_bytes || manifest.pages || manifest.voice) bad('请导入不含资源和设备配置的 JS ND4A');
    refresh = manifest.refresh ?? refresh;
    abi = manifest.sdk_abi ?? sdk.legacyAbi;
    const shim = sdkPreamble(abi);
    if (source.startsWith(shim)) source = source.slice(shim.length);
    else {
      const aliases = sdkAliasPreamble(abi);
      if (source.startsWith(aliases)) source = source.slice(aliases.length);
    }
    wave = Array.isArray(manifest.inputs?.jump) && manifest.inputs.jump.includes('gesture.wave');
    if (typeof manifest.app_id === 'string' && /^[a-z0-9]{8}$/.test(manifest.app_id)) artifactId = manifest.app_id;
  } else {
    source = value;
    bytes = encoder.encode(source);
  }
  if (!source.trim() || encoder.encode(source).length > MAX_SOURCE) bad('JS 源码必须在 64 KiB 内');
  if (/\bvar\s+(?:SECRET|N4_RELAY)\s*=/.test(source)) bad('请先去掉文件内的连接凭证，再导入源码');
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 100) : '导入的应用';
  const base = defaults('js');
  const spec = Spec.parse({...base, title, js: {...base.js, source, sdk_abi: abi, refresh, wave, conn_mode: 'local'}});
  try {
    compile(spec, 'check');
    const report = await checkJs(spec);
    if (!report.finish_gate_passed) bad((report.layout_errors ?? []).slice(0, 2).join('；') || '画面未通过 Finish Gate');
  } catch (error) { return bad('应用未通过校验：' + (error as Error).message); }
  return {spec, lineage: {kind, digest: await digest(bytes), ...(artifactId ? {artifactId} : {})} satisfies ImportLineage};
}
