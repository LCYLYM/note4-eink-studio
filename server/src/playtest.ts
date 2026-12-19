import {z} from 'zod';
import sdk from '../../web/note4-sdk.json';

const expected = z.object({
  changed: z.boolean().optional(),
  state: z.record(z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).optional(),
}).strict();
const evidence = {expect: expected.optional(), sketch: z.boolean().optional()};
const x = z.number().int().min(0).max(399), y = z.number().int().min(0).max(299);
const mockStatus = z.number().int().refine(status =>
  (status >= 100 && status <= 599) || Object.values(sdk.adapterStatuses).includes(status),
  'Use an HTTP status (100–599) or a documented SDK adapter status.');
const step = z.discriminatedUnion('type', [
  z.object({type: z.literal('key'), key: z.enum(['up', 'down', 'ok', 'back', 'long_ok']), ...evidence}).strict(),
  z.object({type: z.literal('touch'), gesture: z.enum(['tap', 'drag']), x, y, end_x: x.optional(), end_y: y.optional(), ...evidence}).strict(),
  z.object({type: z.literal('tick'), ms: z.number().int().min(1).max(86400000), ...evidence}).strict(),
  z.object({type: z.literal('net_mock'), online: z.boolean(),
    responses: z.record(z.object({status: mockStatus, body: z.unknown().optional()}).strict()).optional(),
    ...evidence}).strict(),
]).superRefine((s, ctx) => {
  if (s.type === 'touch') {
    const end = s.end_x !== undefined && s.end_y !== undefined;
    if (s.gesture === 'drag' ? !end : s.end_x !== undefined || s.end_y !== undefined) {
      ctx.addIssue({code: 'custom', message: 'drag needs both end coordinates; tap takes neither'});
    }
  }
  if (s.type === 'net_mock' && s.responses && !s.online) {
    ctx.addIssue({code: 'custom', message: 'offline net_mock cannot supply responses'});
  }
});

export const playtestSteps = z.array(step).min(1).max(32);
export type PlaytestStep = z.infer<typeof step>;
export const playtestCaseId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const suite = z.object({cases: z.array(z.object({
  id: playtestCaseId,
  title: z.string().trim().min(1).max(120).optional(),
  regression: z.boolean().default(false),
  steps: playtestSteps,
  expect: expected.optional(),
}).strict()).max(8).default([])}).strict();

export function parsePlaytestSuite(source: string | undefined) {
  if (source === undefined) return [];
  try {
    if (new TextEncoder().encode(source).length > 16384) throw Error('suite exceeds 16 KiB');
    const {cases} = suite.parse(JSON.parse(source));
    if (new Set(cases.map(c => c.id)).size !== cases.length) throw Error('duplicate case id');
    if (cases.reduce((n, c) => n + c.steps.length, 0) > 64) throw Error('suite exceeds 64 steps');
    return cases.map(test => {
      if (!test.expect) return test;
      const last = test.steps.at(-1)!;
      const {changed, state} = test.expect;
      return {...test, steps: [...test.steps.slice(0, -1), {...last, expect: {
        ...last.expect, ...(changed === undefined ? {} : {changed}),
        ...(state ? {state: {...last.expect?.state, ...state}} : {}),
      }}]};
    });
  } catch (e) {
    throw Error('Invalid tests/playtest.json: ' + (e as Error).message.slice(0, 480));
  }
}

export function mergeRecordedPlaytest(source: string | undefined, steps: unknown) {
  const cases = parsePlaytestSuite(source);
  let suffix = 1;
  while (cases.some(test => test.id === 'recording-' + suffix)) suffix++;
  const parsed = playtestSteps.parse(steps);
  const {expect = {}, ...last} = parsed.at(-1)!;
  const recorded = {id: 'recording-' + suffix, title: '录制回放 ' + suffix, regression: true,
    steps: [...parsed.slice(0, -1), last], expect};
  const existing = source === undefined ? [] : JSON.parse(source).cases ?? [];
  const merged = JSON.stringify({cases: [...existing, recorded]}, null, 2) + '\n';
  parsePlaytestSuite(merged);
  return {source: merged, case_id: recorded.id};
}

function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function lockedRegressionCases(current: string | undefined, baseline: string | undefined) {
  const cases = parsePlaytestSuite(current).filter(c => c.regression);
  for (const locked of parsePlaytestSuite(baseline).filter(c => c.regression)) {
    const candidate = cases.find(c => c.id === locked.id);
    if (!candidate || canonical(candidate) !== canonical(locked)) {
      throw Error('Locked Playtest regression case cannot be removed or changed: ' + locked.id);
    }
  }
  return cases;
}
