import { createDailyCounter } from './engine.mjs';
import { validateApp, validateRuntime } from './validate.mjs';

export function createUnifiedRuntime(app, host, runtimeVersion = '1.0.0') {
  const declaration = structuredClone(validateApp(app));
  validateRuntime(declaration, 'note-next', runtimeVersion);
  const engine = createDailyCounter(declaration, {
    now: () => host.now(),
    load: () => host.load(declaration.id),
    save: value => host.save(declaration.id, value),
  });
  engine.start();
  return { key: engine.key, tick: engine.tick, screen: engine.screen };
}
