import {z} from 'zod';

const region = z.enum(['header', 'main', 'footer']);
const kind = z.enum(['title', 'metric', 'list', 'board', 'action', 'icon']);
const font = z.enum(['pixel', 'sans', 'serif', 'display', 'display_lg']);
const rect = {x: z.number().int(), y: z.number().int(), w: z.number().int().positive(), h: z.number().int().positive()};
const component = z.object({
  region, kind, ...rect,
  purpose: z.string().trim().min(1).max(48),
  text: z.object({font, chars: z.number().int().min(1).max(40), lines: z.number().int().min(1).max(6)}).strict().optional(),
}).strict();
const schema = z.object({
  screens: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,19}$/),
    components: z.array(component).min(1).max(6),
  }).strict()).min(1).max(5),
}).strict();

export const APP_LAYOUT_TOOL = {
  name: 'layout_spec',
  description: 'Stage the layout before writing code for a new JS app. First screen is on_start. Use one focus per screen, minimal copy, and primitive icons for familiar status. Header y=16..48, main y=48..252, optional footer y=252..284; x=16..384. Bounds are exclusive right/bottom; even coordinates and sizes. Up to six non-overlapping components. Text budgets are maximum characters per line and visible lines. Reuse the accepted bounds/fonts with the ES5 layout helpers.',
  parameters: {
    type: 'object', required: ['screens'], additionalProperties: false,
    properties: {
      screens: {type: 'array', minItems: 1, maxItems: 5, items: {
        type: 'object', required: ['id', 'components'], additionalProperties: false,
        properties: {
          id: {type: 'string', pattern: '^[a-z][a-z0-9_]{0,19}$'},
          components: {type: 'array', minItems: 1, maxItems: 6, items: {
            type: 'object', required: ['region', 'kind', 'x', 'y', 'w', 'h', 'purpose'], additionalProperties: false,
            properties: {
              region: {type: 'string', enum: region.options}, kind: {type: 'string', enum: kind.options}, purpose: {type: 'string', maxLength: 48},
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

export type AppLayout = z.infer<typeof schema>;

export function validateAppLayout(value: unknown): AppLayout {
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
      if (!item.text) continue;
      const {chars, lines, font: face} = item.text;
      const [advance, glyph, stride] = fonts[face];
      if (item.region !== 'main' && lines !== 1) throw Error(`${here}: use one concise line outside the main region`);
      if (advance * chars > item.w || glyph + stride * (lines - 1) > item.h) {
        throw Error(`${here}: ${face} budget of ${chars} chars × ${lines} lines does not fit ${item.w}×${item.h}; reduce the budget or enlarge the component`);
      }
    }
  }
  return parsed.data;
}
