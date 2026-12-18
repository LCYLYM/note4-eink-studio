import {z} from 'zod';
import {APP_COMPONENTS, APP_ICONS} from './app-ui';
import type {PlaytestStep} from './playtest';

const region = z.enum(['header', 'main', 'footer']);
const kind = z.enum(['title', 'metric', 'board', 'action', 'icon', ...APP_COMPONENTS]);
const font = z.enum(['pixel', 'sans', 'serif', 'display', 'display_lg']);
const id = z.string().regex(/^[a-z][a-z0-9_]{0,19}$/);
const input = z.enum(['up', 'down', 'ok', 'tap']);
const icon = z.enum(APP_ICONS);
const rect = {x: z.number().int(), y: z.number().int(), w: z.number().int().positive(), h: z.number().int().positive()};
const component = z.object({
  region, kind, ...rect,
  purpose: z.string().trim().min(1).max(48),
  icon: icon.optional(),
  text: z.object({font, chars: z.number().int().min(1).max(40), lines: z.number().int().min(1).max(6)}).strict().optional(),
}).strict();
const action = z.object({
  input, target: id, primary: z.boolean().optional(),
  pictogram: z.object({icon, x: z.number().int(), y: z.number().int()}).strict().optional(),
  x: z.number().int().min(0).max(399).optional(), y: z.number().int().min(0).max(299).optional(),
}).strict();
const schema = z.object({
  screens: z.array(z.object({
    id,
    components: z.array(component).min(1).max(6),
    actions: z.array(action).min(1).max(6).optional(),
  }).strict()).min(1).max(5),
}).strict();

export const APP_LAYOUT_TOOL = {
  name: 'layout_spec',
  description: 'Stage a new JS app before writing code. First screen is on_start. Use one focus per screen and short labels. Header y=16..48, main y=48..252, footer y=252..284; x=16..384. Even positions and sizes, max six non-overlapping components. Declare exactly one primary up/down/ok per screen with a 16×16 SDK pictogram inside an action, icon or key_hints component. Example: actions:[{input:"ok",target:"main",primary:true,pictogram:{icon:"plus",x:16,y:262}}]. Same target ID means a visible local change. Link every screen to and from the first with physical keys. Optional tap includes x/y.',
  parameters: {
    type: 'object', required: ['screens'], additionalProperties: false,
    properties: {
      screens: {type: 'array', minItems: 1, maxItems: 5, items: {
        type: 'object', required: ['id', 'components', 'actions'], additionalProperties: false,
        properties: {
          id: {type: 'string', pattern: '^[a-z][a-z0-9_]{0,19}$'},
          actions: {type: 'array', minItems: 1, maxItems: 6, items: {
            type: 'object', required: ['input', 'target'], additionalProperties: false,
            properties: {
              input: {type: 'string', enum: input.options}, target: {type: 'string'},
              primary: {type: 'boolean'}, x: {type: 'integer', minimum: 0, maximum: 399},
              y: {type: 'integer', minimum: 0, maximum: 299},
              pictogram: {type: 'object', required: ['icon', 'x', 'y'], additionalProperties: false,
                properties: {icon: {type: 'string', enum: icon.options}, x: {type: 'integer'}, y: {type: 'integer'}}},
            },
          }},
          components: {type: 'array', minItems: 1, maxItems: 6, items: {
            type: 'object', required: ['region', 'kind', 'x', 'y', 'w', 'h', 'purpose'], additionalProperties: false,
            properties: {
              region: {type: 'string', enum: region.options}, kind: {type: 'string', enum: kind.options}, purpose: {type: 'string', maxLength: 48},
              icon: {type: 'string', enum: icon.options},
              x: {type: 'integer'}, y: {type: 'integer'}, w: {type: 'integer'}, h: {type: 'integer'},
              text: {type: 'object', required: ['font', 'chars', 'lines'], additionalProperties: false, properties: {
                font: {type: 'string', enum: font.options}, chars: {type: 'integer', minimum: 1, maximum: 40}, lines: {type: 'integer', minimum: 1, maximum: 6},
              }},
            },
          }},
        },
      }},
    },
  },
};

const bands = {header: [16, 48], main: [48, 252], footer: [252, 284]};
const fonts = {pixel: [16, 16, 22], sans: [20, 20, 26], serif: [24, 24, 31], display: [26, 36, 40], display_lg: [34, 48, 52]};
const kitMin: Partial<Record<z.infer<typeof kind>, [number, number]>> = {
  icon: [16, 16], header: [24, 24], list: [26, 40], tabs: [20, 26],
  stat_card: [56, 60], dialog: [56, 78], key_hints: [24, 20],
};

export type AppLayout = z.infer<typeof schema>;

export function validateAppLayout(value: unknown, requirePictogram = false): AppLayout {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw Error(`Layout spec ${issue.path.join('.') || 'root'}: ${issue.message}`);
  }
  const ids = new Set<string>();
  for (const screen of parsed.data.screens) {
    if (ids.has(screen.id)) throw Error('Layout spec: duplicate screen id ' + screen.id);
    ids.add(screen.id);
    if (!screen.components.some(item => item.region === 'main')) throw Error(`Layout ${screen.id}: add a primary component in the main region`);
    for (const [index, item] of screen.components.entries()) {
      const here = `Layout ${screen.id} component ${index + 1} (${item.kind})`;
      const [top, bottom] = bands[item.region];
      if (item.x < 16 || item.y < top || item.x + item.w > 384 || item.y + item.h > bottom) {
        throw Error(`${here}: fit x=16..384 and y=${top}..${bottom} inside the ${item.region} region`);
      }
      if ([item.x, item.y, item.w, item.h].some(v => v % 2)) throw Error(`${here}: snap x, y, w and h to the 2px grid`);
      if (screen.components.slice(0, index).some(prev =>
        item.x < prev.x + prev.w && prev.x < item.x + item.w && item.y < prev.y + prev.h && prev.y < item.y + item.h
      )) throw Error(`${here}: overlaps an earlier component; split the available region`);
      if (item.kind === 'icon' && item.text) throw Error(`${here}: use a primitive icon or declare a separate short text label`);
      if (['title', 'metric', 'list', 'action'].includes(item.kind) && !item.text) throw Error(`${here}: supply font, chars and lines text budgets`);
      const min = kitMin[item.kind];
      if (min && (item.w < min[0] || item.h < min[1])) throw Error(`${here}: allow at least ${min[0]}×${min[1]} px for the SDK component`);
      if (!item.text) continue;
      const {chars, lines, font: face} = item.text;
      const [advance, glyph, stride] = fonts[face];
      const w = item.w - (item.icon && ['header', 'key_hints'].includes(item.kind) ? 24 : 0);
      if (item.region !== 'main' && lines !== 1) throw Error(`${here}: use one concise line outside the main region`);
      if (advance * chars > w || glyph + stride * (lines - 1) > item.h) {
        throw Error(`${here}: ${face} budget of ${chars} chars × ${lines} lines does not fit ${w}×${item.h}; reduce the budget or enlarge the component`);
      }
    }
    for (const action of screen.actions ?? []) {
      const slot = action.pictogram;
      if (requirePictogram && action.primary && !slot) {
        throw Error(`Layout ${screen.id}: declare a primary action pictogram with icon, x and y inside a 16×16 or larger action, icon or key_hints component.`);
      }
      if (slot && (!action.primary || slot.x % 2 || slot.y % 2 || !screen.components.some(item =>
        ['action', 'icon', 'key_hints'].includes(item.kind) && slot.x >= item.x && slot.y >= item.y &&
        slot.x + 16 <= item.x + item.w && slot.y + 16 <= item.y + item.h
      ))) throw Error(`Layout ${screen.id}: place the pictogram of the primary action fully inside an action, icon or key_hints component on the 2px grid.`);
    }
  }
  interactionCases(parsed.data);
  return parsed.data;
}

export function interactionCases(layout: AppLayout) {
  const {screens} = layout;
  const root = screens[0].id;
  const byId = new Map(screens.map(screen => [screen.id, screen]));
  for (const screen of screens) {
    const actions = screen.actions;
    const primary = actions?.filter(a => a.primary);
    if (!actions || primary?.length !== 1 || primary[0].input === 'tap') {
      throw Error(`Layout ${screen.id}: declare exactly one primary action on up, down or ok`);
    }
    const seen = new Set<string>();
    for (const a of actions) {
      if (!byId.has(a.target)) throw Error(`Layout ${screen.id}: action targets unknown screen ${a.target}`);
      const tap = a.input === 'tap';
      if (tap ? a.x === undefined || a.y === undefined : a.x !== undefined || a.y !== undefined) {
        throw Error(`Layout ${screen.id}: only tap actions take x and y coordinates`);
      }
      const key = tap ? `tap(${a.x},${a.y})` : a.input;
      if (seen.has(key)) throw Error(`Layout ${screen.id}: duplicate input ${key}`);
      seen.add(key);
    }
  }
  const stepFor = (a: z.infer<typeof action>): PlaytestStep => {
    const expect = {changed: true, state: {screen: a.target}};
    return a.input === 'tap' ? {type: 'touch', gesture: 'tap', x: a.x!, y: a.y!, expect}
      : {type: 'key', key: a.input, expect};
  };
  const pathsFrom = (start: string) => {
    const paths = new Map<string, PlaytestStep[]>([[start, []]]);
    for (const [current, prefix] of paths) {
      for (const a of byId.get(current)!.actions!) {
        if (a.input !== 'tap' && !paths.has(a.target)) paths.set(a.target, [...prefix, stepFor(a)]);
      }
    }
    return paths;
  };
  const routes = pathsFrom(root);
  return screens.flatMap(screen => {
    const prefix = routes.get(screen.id);
    if (!prefix) throw Error(`Layout ${screen.id}: no device-key route from ${root}`);
    if (!pathsFrom(screen.id).has(root)) throw Error(`Layout ${screen.id}: no device-key route back to ${root}`);
    return screen.actions!.map(a => ({
      label: `${screen.id} ${a.input}${a.input === 'tap' ? `(${a.x},${a.y})` : ''} → ${a.target}`,
      steps: [...prefix, stepFor(a)],
    }));
  });
}
