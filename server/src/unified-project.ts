import {z} from 'zod';
import {declarationFrameSource} from '../../shared/unified-app/eink-frame.mjs';
import {validateApp, validateRuntime} from '../../shared/unified-app/validate.mjs';
import waterTracker from '../../shared/unified-app/water-tracker-v1.json';
import {studioError} from './studio-confirm';

export const UnifiedProject = z.object({
  version: z.literal(1),
  profile: z.enum(['daily-counter/v1', 'game/v1', 'cockpit/v1']),
  definition: z.record(z.unknown()),
}).strict();

export const dualTargetStarter = {
  id: 'water-tracker-dual', title: waterTracker.name,
  unified_project: {version: 1, profile: 'daily-counter/v1', definition: waterTracker},
} as const;

export function projectSpec(spec: any, previous?: any) {
  if (spec?.unified_project === undefined) return spec;
  if (spec.unified_project?.version === 1 && typeof spec.unified_project.profile === 'string' &&
      spec.unified_project.profile !== 'daily-counter/v1') {
    studioError(422, 'UNSUPPORTED_PROFILE', 'No registered dual-target generators for this profile');
  }
  const project = UnifiedProject.parse(spec.unified_project);
  if (spec.kind !== 'js' || !spec.js) studioError(400, 'INVALID_REQUEST', 'A unified project requires a JS work');
  const app = project.definition;
  let source: string;
  try {
    validateApp(app);
    validateRuntime(app, 'note4-legacy', '2.0.0');
    validateRuntime(app, 'note-next', '2.0.0');
    if ((app.capabilities as string[]).some(cap => !['display', 'buttons', 'storage', 'clock'].includes(cap))) {
      studioError(422, 'UNSUPPORTED_PROFILE', 'Capability is not available on both targets');
    }
    source = declarationFrameSource(app);
  } catch (error) {
    if ((error as any).status) throw error;
    studioError(400, 'INVALID_REQUEST', (error as Error).message);
  }
  const js = spec.js;
  const old = previous?.js;
  if (previous?.unified_project && previous.unified_project.definition.id !== app.id) {
    studioError(400, 'INVALID_REQUEST', 'A unified project update cannot change its app identity');
  }
  if ((js.source && js.source !== source && js.source !== old?.source && previous?.unified_project) ||
      (js.files && previous?.unified_project)) {
    studioError(400, 'INVALID_REQUEST', 'Edit the unified model, not its generated source');
  }
  return {...spec, unified_project: project, js: {
    app_id: old?.app_id ?? js.app_id, sdk_abi: old?.sdk_abi ?? js.sdk_abi, refresh: 'fast', wave: false, source
  }};
}
