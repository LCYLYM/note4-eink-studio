import schema from './schema.json' with { type: 'json' };

const own = Object.hasOwn;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = path => { throw new TypeError('Invalid unified app: ' + path); };

function conforms(value, rule) {
  if (rule.$ref) return conforms(value, schema.$defs[rule.$ref.slice('#/$defs/'.length)]);
  if (rule.oneOf) return rule.oneOf.filter(option => conforms(value, option)).length === 1;
  if (own(rule, 'const') && value !== rule.const || rule.enum && !rule.enum.includes(value)) return false;
  switch (rule.type) {
    case 'object': {
      if (!object(value) || rule.required?.some(key => !own(value, key))) return false;
      const keys = Object.keys(value);
      return !(keys.length > rule.maxProperties) && keys.every(key => {
        if (rule.propertyNames && !conforms(key, rule.propertyNames)) return false;
        if (rule.properties && own(rule.properties, key)) return conforms(value[key], rule.properties[key]);
        return rule.additionalProperties !== false && (!rule.additionalProperties || conforms(value[key], rule.additionalProperties));
      });
    }
    case 'array':
      return Array.isArray(value) && !(value.length < rule.minItems || value.length > rule.maxItems) &&
        (!rule.uniqueItems || new Set(value).size === value.length) && Array.from(value).every(item => conforms(item, rule.items));
    case 'string':
      return typeof value === 'string' && !(Array.from(value).length < rule.minLength || Array.from(value).length > rule.maxLength) &&
        (!rule.pattern || new RegExp(rule.pattern, 'u').test(value));
    case 'integer':
      return Number.isInteger(value) && !(value < rule.minimum || value > rule.maximum);
    default:
      return true;
  }
}

export function validateApp(app) {
  if (!conforms(app, schema)) {
    const field = object(app) && Object.keys(schema.properties).find(key => !conforms(app[key], schema.properties[key]));
    invalid(field || 'schema.json');
  }
  if (Object.keys(app.minRuntime).length !== app.targets.length ||
      app.targets.some(target => !own(app.minRuntime, target))) invalid('minRuntime must match targets');
  for (const cap of ['display', 'storage', 'clock']) {
    if (!app.capabilities.includes(cap)) invalid('required capability: ' + cap);
  }
  if (app.targets.includes('note4-legacy') && !app.capabilities.includes('buttons')) invalid('legacy requires buttons');
  for (const [key, param] of Object.entries(app.params)) {
    if (Object.hasOwn(Object.prototype, key) || param.default < param.min || param.default > param.max) invalid('params.' + key);
  }
  if (!own(app.params, app.stateSchema.targetParam)) invalid('stateSchema.targetParam');
  for (const type of ['header', 'metric', 'progress', 'actionList', 'text']) {
    const count = app.components.filter(component => component.type === type).length;
    if (type === 'text' ? count > 1 : count !== 1) invalid('components.' + type);
  }
  for (const [key, action] of Object.entries(app.actions)) {
    if (Object.hasOwn(Object.prototype, key)) invalid('actions.' + key);
    if (action.op === 'setParam' && (!own(app.params, action.param) || action.delta === 0)) invalid('actions.' + key);
  }
  for (const { action } of app.components.find(c => c.type === 'actionList').items) {
    if (!own(app.actions, action) || app.actions[action].op === 'crossDayRollover') invalid('component action: ' + action);
  }
  for (const op of ['save', 'crossDayRollover']) {
    if (!Object.values(app.actions).some(action => action.op === op)) invalid('required operation: ' + op);
  }
  return app;
}

export function validateRuntime(app, target, runtimeVersion) {
  if (!app.targets.includes(target)) invalid('unsupported target: ' + target);
  if (!conforms(runtimeVersion, schema.$defs.version)) invalid('runtime version');
  const actual = runtimeVersion.split('.').map(Number);
  const minimum = app.minRuntime[target].split('.').map(Number);
  const difference = actual.findIndex((part, i) => part !== minimum[i]);
  if (difference !== -1 && actual[difference] < minimum[difference]) invalid('minimum runtime: ' + app.minRuntime[target]);
}
