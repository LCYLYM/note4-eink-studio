import { createHash } from 'node:crypto';
import { parse } from '../../server/node_modules/acorn/dist/acorn.mjs';
import { declarationFrameSource } from './eink-frame.mjs';
import { validateApp, validateRuntime } from './validate.mjs';

export { STATE_KEY } from './eink-frame.mjs';

export function checkLegacySource(source) {
  if (Buffer.byteLength(source, 'utf8') > 64 * 1024) throw new RangeError('Legacy source exceeds 64 KiB');
  parse(source, { ecmaVersion: 5 });
}

export function generateLegacyShim(app, runtimeVersion = '2.0.0') {
  validateApp(app);
  validateRuntime(app, 'note4-legacy', runtimeVersion);
  const source = declarationFrameSource(app);
  checkLegacySource(source);
  return { source, refresh: 'fast', appId: createHash('sha256').update(app.id).digest('hex').slice(0, 8) };
}
