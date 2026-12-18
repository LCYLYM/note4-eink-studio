import {compile, defaults, Spec} from './compiler';
import {digest} from './ota';
import {checkJs} from './vm-check';
import sdk from '../../web/note4-sdk.json';
import {sdkAliasPreamble, sdkPreamble} from '../../web/sdk-compat.js';
import {unsupportedSdk} from './sdk-check';
import {studioError} from './studio-confirm';
import {strFromU8,Unzip,UnzipInflate} from 'fflate';
import {projectSpec} from './unified-project';

export type ImportLineage = {
  kind: 'nd4a' | 'source' | 'project'; digest: string; artifactId?: string; source_abi?: number;
  lineageId: string; rootId: string; generation: number; parentId?: string; ancestorIds?: string[];
  parentDigest?: string; ancestors?: string[];
};
export function importRoot(kind: ImportLineage['kind'], digest: string, source_abi?: number, artifactId?: string): ImportLineage {
  const lineageId = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
  return {kind, digest, lineageId, rootId: lineageId, generation: 0,
    ...(source_abi === undefined ? {} : {source_abi}), ...(artifactId ? {artifactId} : {})};
}
const MAX_SOURCE = 65536, MAX_MANIFEST = 8192;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false});
const bad = (message: string): never => { throw Object.assign(Error(message), {status: 400}); };

export function assertPortableSource(sources: unknown[]) {
  if(sources.some(source=>typeof source==='string'&&/\bvar\s+(?:SECRET|N4_RELAY)\s*=/.test(source))){
    bad('请先去掉文件内的连接凭证，再导出或导入');
  }
}

export function portableSpec(input: any): any {
  const spec=structuredClone(input);
  for(const page of spec.pages??[])delete page.image_data_url;
  if(spec.js){
    assertPortableSource([spec.js.source,...Object.values(spec.js.files??{})]);
    delete spec.js.secret;
    delete spec.js.relay_url;
    delete spec.js.photos;
    if(spec.js.conn_mode==='relay')spec.js.conn_mode='local';
  }
  return spec;
}

export async function validateBackup(bytes: Uint8Array): Promise<[any, ImportLineage]> {
  let total = 0;
  const seen = new Set<string>(), files = new Map<string, Uint8Array>();
  let manifest, rawWork;
  try {
    const zip = new Unzip(file => {
      if (seen.has(file.name)) bad('Duplicate ZIP entry');
      seen.add(file.name);
      if (!['manifest.json', 'work.json', 'artifact.nd4a'].includes(file.name)) bad('Unsafe ZIP file');
      if ((file.originalSize ?? 0) > 1000000) bad('ZIP entry too large');
      let size = 0;
      const chunks: Uint8Array[] = [];
      file.ondata = (error, data, final) => {
        if (error) throw error;
        total += data.length;
        if (total > 1500000) bad('ZIP expands too large');
        chunks.push(data);
        size += data.length;
        if (!final) return;
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        files.set(file.name, bytes);
      };
      file.start();
    });
    zip.register(UnzipInflate);
    zip.push(bytes, true);
    manifest = JSON.parse(strFromU8(files.get('manifest.json') ?? bad('Missing package files')));
    rawWork = JSON.parse(strFromU8(files.get('work.json') ?? bad('Missing package files')));
  } catch (error) {
    if (error instanceof Error && 'status' in error) throw error;
    return bad('Invalid ZIP package');
  }
  if (manifest?.format !== 'note4.work/1') studioError(422, 'UNSUPPORTED', 'Unsupported package');
  if (rawWork?.kind === 'js' && rawWork.js?.sdk_abi !== undefined &&
      !sdk.compatibleAbis.includes(rawWork.js.sdk_abi)) throw unsupportedSdk(rawWork.js.sdk_abi);
  const spec = Spec.parse(projectSpec(rawWork));
  const artifact = files.get('artifact.nd4a');
  const matches = (compiled: Uint8Array) => artifact && compiled.length === artifact.length && compiled.every((v, i) => v === artifact[i]);
  const legacy = spec.kind === 'js' && !Object.hasOwn(rawWork.js, 'sdk_abi');
  if (!(legacy && matches(compile(spec, 'portable', 'pre-sdk').bytes)) &&
      !(spec.kind === 'js' && matches(compile(spec, 'portable', 'alias-only').bytes)) &&
      !matches(compile(spec, 'portable').bytes)) bad('Compiled artifact differs from definition');
  const safe=portableSpec(spec);
  return [safe,importRoot('project',await digest(bytes),safe.js?.sdk_abi)];
}

export async function validateStudioImport(input: Record<string, unknown>) {
  const kind = Object.hasOwn(input, 'nd4a') ? 'nd4a' : 'source';
  if (Object.keys(input).some(key => ![kind, 'title', ...(kind === 'source' ? ['sdk_abi'] : [])].includes(key)) ||
      typeof input[kind] !== 'string') bad('需要单个 ND4A 文件或 JS 源码');
  const value = input[kind] as string;
  let bytes: Uint8Array<ArrayBuffer>, source: string, refresh: unknown = 'fast', wave = false, artifactId: string | undefined;
  let abi = sdk.legacyAbi;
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
    if (!manifest || manifest.template !== 'js' || manifest.abi !== 3) studioError(422, 'UNSUPPORTED', '仅支持可编辑 JS ND4A');
    if (manifest.frames || manifest.asset_bytes || manifest.pages || manifest.voice) bad('请导入不含资源和设备配置的 JS ND4A');
    refresh = manifest.refresh ?? refresh;
    abi = manifest.sdk_abi ?? sdk.legacyAbi;
    if (!sdk.compatibleAbis.includes(abi)) throw unsupportedSdk(abi);
    const shim = sdkPreamble(abi);
    if (source.startsWith(shim)) source = source.slice(shim.length);
    else {
      const aliases = sdkAliasPreamble(abi);
      if (source.startsWith(aliases)) source = source.slice(aliases.length);
    }
    wave = Array.isArray(manifest.inputs?.jump) && manifest.inputs.jump.includes('gesture.wave');
    if (typeof manifest.app_id === 'string' && /^[a-z0-9]{8}$/.test(manifest.app_id)) artifactId = manifest.app_id;
  } else {
    if (Object.hasOwn(input, 'sdk_abi')) {
      if (typeof input.sdk_abi !== 'number' || !Number.isSafeInteger(input.sdk_abi)) bad('Invalid sdk_abi');
      abi = input.sdk_abi as number;
      if (!sdk.compatibleAbis.includes(abi)) throw unsupportedSdk(abi);
    }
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
  return {spec, lineage: importRoot(kind, await digest(bytes), abi, artifactId)};
}
