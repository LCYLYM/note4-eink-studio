import {parentPort} from 'node:worker_threads';
import {runCheckDirect, type VmCheckOptions} from './vm-check';

parentPort?.on('message', async (msg: {id: number; spec: any; mockNet?: any; options?: VmCheckOptions}) => {
  try {
    const value = await runCheckDirect(msg.spec, msg.mockNet, msg.options);
    parentPort?.postMessage({id: msg.id, ok: true, value});
  } catch (e: any) {
    parentPort?.postMessage({id: msg.id, ok: false, error: String(e?.message ?? e), fix_hints: e?.fix_hints});
  }
});
