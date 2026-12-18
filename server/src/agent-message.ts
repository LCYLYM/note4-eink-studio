import {textBytes} from './context';

type Schema = {type?: string; properties?: Record<string, Schema>; required?: string[]; enum?: unknown[];
  items?: Schema; minItems?: number; maxItems?: number; maxLength?: number};
type Tool = {function: {name: string; parameters: Schema}};
const key = (name: string) => name.replace(/[_-]/g, '').toLowerCase();
const aliases: Record<string, string[]> = {
  work_id: ['work', 'workId'], base_rev: ['rev', 'revision', 'baseRevision'], path: ['file', 'file_path', 'filename'],
  old: ['old_text', 'find'], new: ['new_text', 'replace', 'replacement', 'content'],
  old_text: ['old', 'find'], new_text: ['new', 'replace', 'replacement'],
  changes: ['edits', 'operations'], action: ['op', 'operation'],
};

function parseJson(raw: string, label: string) {
  const text = raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n?\s*```$/i, '$1');
  // Match whole string tokens first so commas inside source text are never changed.
  const clean = text.replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token);
  try { return JSON.parse(clean); }
  catch { throw Error(label + ' contains invalid or incomplete JSON. Resend the complete JSON object.'); }
}

function conform(input: any, schema: Schema, at: string, depth = 0): any {
  if (depth > 12) throw Error(at + ' exceeds nesting limit.');
  let value = input;
  if (schema.type === 'integer' && typeof value === 'string' && /^-?\d+$/.test(value.trim())) value = Number(value);
  if (schema.type === 'boolean' && (value === 'true' || value === 'false')) value = value === 'true';
  if (schema.type === 'array' && schema.items?.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) value = [value];
  const valid = schema.type === 'integer' ? Number.isSafeInteger(value)
    : schema.type === 'array' ? Array.isArray(value)
    : schema.type === 'object' ? value && typeof value === 'object' && !Array.isArray(value)
    : !schema.type || typeof value === schema.type;
  if (!valid) throw Error(at + ' must be ' + schema.type + '.');
  if (schema.enum && !schema.enum.includes(value)) throw Error(at + ' must be one of ' + schema.enum.join(', ') + '.');
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) throw Error(at + ' is too long.');
  if (schema.type === 'array') {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) throw Error(at + ' has an invalid item count.');
    return schema.items ? value.map((item: unknown, i: number) => conform(item, schema.items!, at + '[' + i + ']', depth + 1)) : value;
  }
  if (schema.type !== 'object' || !schema.properties) return value;
  const entries: [string, unknown][] = [];
  for (const field of Object.keys(value)) {
    const name = Object.hasOwn(schema.properties, field) ? field : Object.keys(schema.properties).find(prop =>
      key(prop) === key(field) || (aliases[prop] ?? []).some(alias => key(alias) === key(field)));
    if (!name) {
      entries.push([field, value[field]]);
      continue;
    }
    if (entries.some(([other]) => other === name)) throw Error(at + '.' + name + ' was supplied twice.');
    entries.push([name, conform(value[field], schema.properties[name], at + '.' + name, depth + 1)]);
  }
  for (const required of schema.required ?? []) {
    if (!entries.some(([name]) => name === required)) throw Error(at + '.' + required + ' is required.');
  }
  return Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export function normalizeModelMessage(raw: any, tools: Tool[], maxCalls: number) {
  if (!raw || (raw.role && raw.role !== 'assistant')) throw Error('Expected an assistant message.');
  if (raw.content != null && typeof raw.content !== 'string') throw Error('Assistant content must be text.');
  if (textBytes(raw) > 524288) throw Error('Response exceeds the size limit; use smaller edits.');
  let calls = raw.tool_calls ?? (raw.function_call ? [raw.function_call] : []);
  if (calls && typeof calls === 'object' && !Array.isArray(calls)) calls = [calls];
  if (!Array.isArray(calls)) throw Error('tool_calls must contain function calls.');
  if (calls.length > maxCalls) throw Error('Send at most ' + maxCalls + ' tool call(s) in the next response.');
  if (!calls.length && !raw.content?.trim()) throw Error('The response contains no text or complete tool call.');
  const ids = new Set<string>();
  const tool_calls = calls.map((call: any, i: number) => {
    const fn = call?.function ?? call;
    const name = typeof fn?.name === 'string' ? key(fn.name.trim()) : '';
    const tool = tools.find(tool => key(tool.function.name) === name)?.function;
    if (!tool) throw Error('Tool call ' + (i + 1) + ' must name a tool from the current tool list.');
    let id = call.id;
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || ids.has(id)) {
      id = 'normalized_' + i;
      while (ids.has(id)) id += '_';
    }
    ids.add(id);
    const args = fn.arguments ?? fn.args ?? {};
    const normalized = conform(typeof args === 'string' && args.trim() ? parseJson(args, tool.name) : args === '' ? {} : args,
      tool.parameters, tool.name);
    return {id, type: 'function', function: {name: tool.name, arguments: JSON.stringify(normalized)}};
  });
  return {role: 'assistant', content: raw.content ?? '', ...(tool_calls.length ? {tool_calls} : {}),
    ...(typeof raw.reasoning_content === 'string' ? {reasoning_content: raw.reasoning_content} : {})};
}
