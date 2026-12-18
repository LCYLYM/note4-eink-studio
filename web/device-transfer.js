const maxPackage = 4 * 1024 * 1024;

export function canonicalSyncState(value, depth = 0) {
  if (depth > 16) throw Error('State is nested too deeply');
  if (Array.isArray(value)) return '[' + value.map(v => canonicalSyncState(v, depth + 1)).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => {
    if (/^(?:__proto__|constructor|prototype)$|credential|secret|password|token|authorization|api.?key/i.test(key))
      throw Error('Reserved fields are not app sync data');
    return JSON.stringify(key) + ':' + canonicalSyncState(value[key], depth + 1);
  }).join(',') + '}';
  return JSON.stringify(value);
}

async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte =>
    byte.toString(16).padStart(2, '0')).join('');
}

const sameHead = (a, b) => a === b || !!a && !!b && a.rev === b.rev &&
  a.artifact_sha256 === b.artifact_sha256 && a.state_sha256 === b.state_sha256;

export async function verifyPublishArtifact(manifest, bytes) {
  if (manifest?.format !== 'note4.publish/1' || !(bytes instanceof Uint8Array) || bytes.length < 14 ||
      bytes.length > maxPackage || bytes.length !== manifest.byte_length ||
      !/^[a-f0-9]{64}$/.test(manifest.sha256)) throw Error('Invalid publish manifest or package size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = view.getUint32(4, true), payload = view.getUint32(8, true);
  if (view.getUint32(0, false) !== 0x4e443441 || header < 2 || header > 65536 || 12 + header + payload !== bytes.length)
    throw Error('Invalid ND4A frame');
  const embedded = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(12, 12 + header)));
  if (embedded?.build_id !== manifest.build_id || embedded?.abi !== manifest.package_abi ||
      embedded?.sdk_abi !== manifest.sdk_abi) throw Error('ND4A identity or ABI mismatch');
  if (await sha256(bytes) !== manifest.sha256) throw Error('ND4A digest mismatch');
}

// Local reference target: the caller provides an atomic durable replace for the journal record.
export class LocalPublishTarget {
  constructor(read, replace) {
    this.read = read;
    this.replace = replace;
  }

  begin(commandId, manifest, resumable) {
    const journal = this.read();
    if (journal.active?.commandId === commandId || journal.previous?.commandId === commandId) {
      const installed = journal.active?.commandId === commandId ? journal.active : journal.previous;
      if (installed.manifest.sha256 !== manifest.sha256) throw Error('Conflicting publish replay');
      return {offset: installed.bytes.length, installed: true};
    }
    if (!Number.isSafeInteger(manifest.byte_length) || manifest.byte_length < 14 || manifest.byte_length > maxPackage)
      throw Error('Invalid package size');
    const stage = journal.stage;
    if (stage?.commandId === commandId && JSON.stringify(stage.manifest) !== JSON.stringify(manifest))
      throw Error('Conflicting publish replay');
    if (resumable && stage?.commandId === commandId) return {offset: stage.bytes.length, installed: false};
    this.replace({...journal, stage: {commandId, manifest, bytes: new Uint8Array()}});
    return {offset: 0, installed: false};
  }

  chunk(commandId, offset, bytes) {
    const journal = this.read(), stage = journal.stage;
    if (stage?.commandId !== commandId || !Number.isSafeInteger(offset) || offset < 0 ||
        !bytes.length || offset + bytes.length > stage.manifest.byte_length) throw Error('Invalid transfer chunk');
    if (offset < stage.bytes.length && offset + bytes.length <= stage.bytes.length &&
        bytes.every((b, i) => stage.bytes[offset + i] === b)) return stage.bytes.length;
    if (offset !== stage.bytes.length) throw Error('Transfer offset mismatch');
    const data = new Uint8Array(offset + bytes.length);
    data.set(stage.bytes);
    data.set(bytes, offset);
    this.replace({...journal, stage: {...stage, bytes: data}});
    return data.length;
  }

  async verify(commandId) {
    const stage = this.read().stage;
    if (stage?.commandId !== commandId) throw Error('No matching stage');
    await verifyPublishArtifact(stage.manifest, stage.bytes);
    return stage;
  }

  async commit(commandId) {
    const active = this.read().active;
    if (active?.commandId === commandId) return active;
    const verified = await this.verify(commandId);
    const journal = this.read();
    if (journal.active?.commandId === commandId) return journal.active;
    if (JSON.stringify(journal.stage?.manifest) !== JSON.stringify(verified.manifest) ||
        journal.stage.commandId !== commandId || journal.stage.bytes.length !== verified.bytes.length ||
        !journal.stage.bytes.every((b, i) => b === verified.bytes[i])) throw Error('Staging changed during verification');
    const sameApp = journal.active?.manifest.work_id === verified.manifest.work_id;
    this.replace({active: verified, previous: journal.active ?? null, stage: null,
      ...(sameApp && journal.sync ? {sync: journal.sync} : {})});
    return verified;
  }

  async applySync(pending, bytes) {
    const observed = this.read();
    if (observed.sync?.requestId === pending.request_id && sameHead(observed.sync.head, pending.head))
      return observed.sync.state;
    if (!sameHead(observed.sync?.head ?? null, pending.expected) ||
        observed.sync?.state.schema !== pending.state.schema) throw Error('Local sync head changed');
    const canonical = new TextEncoder().encode(canonicalSyncState(pending.state));
    if (canonical.length > 65536 || await sha256(canonical) !== pending.head.state_sha256)
      throw Error('App state digest mismatch');
    await verifyPublishArtifact(pending.manifest, bytes);
    if (pending.manifest.sha256 !== pending.head.artifact_sha256 || pending.manifest.rev !== pending.head.rev)
      throw Error('Sync artifact head mismatch');
    const journal = this.read();
    if (journal.sync?.requestId === pending.request_id && sameHead(journal.sync.head, pending.head)) return journal.sync.state;
    if (!sameHead(journal.sync?.head ?? null, pending.expected) ||
        journal.active?.commandId !== observed.active?.commandId || journal.stage) throw Error('Local sync head changed');
    const sync = {requestId: pending.request_id, head: pending.head, state: pending.state};
    const active = journal.active?.manifest.sha256 === pending.manifest.sha256 ? journal.active :
      {commandId: 'sync:' + pending.request_id, manifest: pending.manifest, bytes};
    this.replace({...journal, active, previous: active === journal.active ? journal.previous : journal.active, sync});
    return sync.state;
  }
}
