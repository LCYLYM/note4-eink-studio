import {parse} from '../../server/node_modules/acorn/dist/acorn.mjs';
import {GAME_RUNTIME_SOURCE} from './game-runtime.mjs';
import {appendPreflightHints} from './eink-preflight.mjs';

const encoder = new TextEncoder();
const bytes = text => encoder.encode(text).length;
const dataNames = {'data.json': 'data', 'levels.json': 'levels'};
const order = ['data.json', 'levels.json', 'data.js', 'game-runtime.js', 'state.js', 'logic.js', 'ui.js', 'render.js'];
const validPath = path => typeof path === 'string' && path.length <= 100 &&
  path.split('/').every(part => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part) && !['constructor', 'prototype'].includes(part));
const quote = text => JSON.stringify(text).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const lines = text => text.split(/\r\n|[\r\n\u2028\u2029]/u);
const physicalLines = text => text.split(/\r\n|[\r\n]/);

function diffLines(before, after) {
  const split = text => text ? text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) : [];
  const a = split(before), b = split(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const width = endB - start + 1;
  const cells = (endA - start + 1) * width;
  const lengths = cells <= 1_000_000 ? new Uint32Array(cells) : null;
  const at = (i, j) => (i - start) * width + (j - start);
  if (lengths) for (let i = endA - 1; i >= start; i--) for (let j = endB - 1; j >= start; j--) {
    lengths[at(i, j)] = a[i] === b[j] ? 1 + lengths[at(i + 1, j + 1)]
      : Math.max(lengths[at(i + 1, j)], lengths[at(i, j + 1)]);
  }
  let linesAdded = 0, linesRemoved = 0;
  const previewLines = [];
  const preview = (sign, line) => {
    if (previewLines.length < 12) previewLines.push(sign + line.replace(/[\r\n]+$/, '').slice(0, 160));
  };
  let i = start, j = start;
  while (i < endA || j < endB) {
    if (i < endA && j < endB && a[i] === b[j]) { i++; j++; }
    else if (i < endA && (j === endB || !lengths || lengths[at(i + 1, j)] >= lengths[at(i, j + 1)])) {
      linesRemoved++; preview('- ', a[i++]);
    } else {
      linesAdded++; preview('+ ', b[j++]);
    }
  }
  return {linesAdded, linesRemoved, previewLines};
}

export function diffVirtualProject(prevFiles, nextFiles) {
  const summary = {added: 0, removed: 0, modified: 0, linesAdded: 0, linesRemoved: 0};
  const files = [...new Set([...Object.keys(prevFiles), ...Object.keys(nextFiles)])].sort().map(path => {
    const before = Object.hasOwn(prevFiles, path) ? prevFiles[path] : undefined;
    const after = Object.hasOwn(nextFiles, path) ? nextFiles[path] : undefined;
    const status = before === undefined ? 'added' : after === undefined ? 'removed' : before === after ? 'unchanged' : 'modified';
    const delta = status === 'unchanged' ? {linesAdded: 0, linesRemoved: 0, previewLines: []} : diffLines(before ?? '', after ?? '');
    if (status !== 'unchanged') summary[status]++;
    summary.linesAdded += delta.linesAdded;
    summary.linesRemoved += delta.linesRemoved;
    return {path, status, bytesDelta: bytes(after ?? '') - bytes(before ?? ''), ...delta};
  });
  return {changed: !!(summary.added + summary.removed + summary.modified), summary, files};
}

export function projectTree(files) {
  if (!files || typeof files !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(files))) {
    throw new Error('Expected a files map');
  }
  const paths = Object.keys(files).sort();
  if (!paths.length || paths.length > 12) throw new Error('Expected 1–12 virtual files');
  let total = 0;
  const tree = paths.map(path => {
    const text = files[path];
    if (!validPath(path) || !/\.(?:js|json|md)$/.test(path) || typeof text !== 'string') throw new Error('Invalid virtual file: ' + path);
    const length = bytes(text);
    if (path === 'project.md' && length > 4096) throw new Error('project.md exceeds 4 KiB');
    total += length;
    return {path, bytes: length};
  });
  if (total > 131072) throw new Error('Virtual project exceeds 128 KiB');
  return {files: tree, total_bytes: total};
}

const projectBundleFormat = 'note4-virtual-project/v1';

function bundleMetadata({title, exported_at, sdk_abi}) {
  if (title !== undefined && (typeof title !== 'string' || !title.length || title.length > 100)) {
    throw new Error('工程标题须为 1–100 字符');
  }
  if (exported_at !== undefined && typeof exported_at !== 'string') {
    throw new Error('无效的工程导出时间');
  }
  if (sdk_abi !== undefined && (!Number.isSafeInteger(sdk_abi) || sdk_abi < 1)) {
    throw new Error('无效的 SDK ABI');
  }
  return {...(title === undefined ? {} : {title}), ...(exported_at === undefined ? {} : {exported_at}),
    ...(sdk_abi === undefined ? {} : {sdk_abi})};
}

function portableFiles(files) {
  try {
    return Object.fromEntries(projectTree(files).files.map(({path}) => [path, files[path]]));
  } catch (error) {
    throw new Error('工程文件无效：需有 1–12 个安全相对路径的文本文件，总大小不超过 128 KB，project.md 不超过 4 KB。' + error.message);
  }
}

export function exportVirtualProjectBundle(files, meta = {}) {
  return JSON.stringify({format: projectBundleFormat, ...bundleMetadata(meta), files: portableFiles(files)}, null, 2) + '\n';
}

export function importVirtualProjectBundle(raw) {
  let bundle;
  try { bundle = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch { return {ok: false, error: '工程文件不是有效的 JSON'}; }
  try {
    if (!bundle || typeof bundle !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(bundle)) ||
        !Object.hasOwn(bundle, 'format') || bundle.format !== projectBundleFormat || !Object.hasOwn(bundle, 'files') ||
        Object.keys(bundle).some(key => !['format', 'title', 'exported_at', 'sdk_abi', 'files'].includes(key))) {
      throw new Error('不支持的工程文件格式');
    }
    const {title, sdk_abi} = bundleMetadata(bundle);
    return {ok: true, title, files: portableFiles(bundle.files), ...(sdk_abi === undefined ? {} : {sdk_abi})};
  } catch (error) {
    return {ok: false, error: error.message};
  }
}

export function bundleProject(js) {
  if (js.files === undefined) {
    if (typeof js.source !== 'string' || !js.source.length) throw new Error('Expected legacy js.source or js.files');
    return {source: js.source, spans: [{path: 'source', start: 1, end: lines(js.source).length}]};
  }
  const {files} = js;
  const {files: tree} = projectTree(files);
  let runtime = false;
  try { runtime = JSON.parse(files['manifest.json'] ?? '{}')?.runtime === 'game@1'; } catch {}
  const paths = tree.map(file => file.path).filter(path => path.endsWith('.js') || Object.hasOwn(dataNames, path));
  if (!paths.some(path => path.endsWith('.js') && files[path].trim())) throw new Error('Virtual project needs executable JavaScript');
  if (runtime) {
    if (Object.hasOwn(files, 'game-runtime.js')) throw new Error('game-runtime.js is reserved by game@1');
    paths.push('game-runtime.js');
  }
  const rank = path => {
    const index = order.indexOf(path);
    return index < 0 || (!runtime && path === 'game-runtime.js') ? order.indexOf('state.js') : index;
  };
  paths.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  const output = [], spans = [];
  for (const path of paths) {
    const text = runtime && path === 'game-runtime.js' ? GAME_RUNTIME_SOURCE : files[path];
    const isData = Object.hasOwn(dataNames, path);
    const raw = isData ? physicalLines(text) : lines(text);
    output.push('// @virtual-file ' + path + ':1');
    const start = output.length + 1;
    if (isData) {
      try { JSON.parse(text); }
      catch { throw new Error(path + ': invalid JSON'); }
      output.push(...raw.map((line, index) =>
        (index === 0 ? 'var ' + dataNames[path] + ' = JSON.parse(' : '') +
        quote(line + (index + 1 < raw.length ? '\n' : '')) + (index + 1 < raw.length ? ' +' : ');')));
    } else {
      try { parse(text, {ecmaVersion: 5, locations: true}); }
      catch (error) { throw new Error(appendPreflightHints(path + ':' + (error.loc?.line ?? 1) + ': ' + error.message, files)); }
      output.push(...raw);
    }
    spans.push({path, start, end: output.length});
    output.push(';');
  }
  const bundled = {source: output.join('\n') + '\n', spans};
  try { parse(bundled.source, {ecmaVersion: 5, locations: true}); }
  catch (error) {
    const location = resolveBundleLine(bundled, error.loc?.line);
    throw new Error(appendPreflightHints((location ? location.path + ':' + location.line : 'Bundle') + ': ' + error.message, files));
  }
  return bundled;
}

export function resolveBundleLine(bundled, line) {
  if (!Number.isInteger(line)) return null;
  const span = bundled.spans.find(file => line >= file.start && line <= file.end);
  return span ? {path: span.path, line: line - span.start + 1} : null;
}

export function readProjectFile(files, path, start = 1, end) {
  projectTree(files);
  if (!validPath(path) || !Object.hasOwn(files, path)) throw new Error('Unknown virtual file');
  const content = files[path].replace(/\r\n?/g, '\n').split(path.endsWith('.js') ? /([\n\u2028\u2029])/u : /(\n)/);
  const totalLines = (content.length + 1) / 2;
  end ??= Math.min(totalLines, start + 199);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start ||
    start > totalLines || end - start >= 200) throw new Error('Invalid file line range (max 200 lines)');
  end = Math.min(end, totalLines);
  const text = content.slice(2 * (start - 1), 2 * end - 1).join('');
  if (bytes(text) > 16384) throw new Error('File read exceeds 16 KiB; request fewer lines');
  return {path, start, end, total_lines: totalLines, text};
}

export function editProjectFile(files, path, oldText, newText) {
  projectTree(files);
  if (!validPath(path) || !Object.hasOwn(files, path)) throw new Error('Unknown virtual file');
  if (typeof oldText !== 'string' || !oldText || typeof newText !== 'string' ||
    bytes(oldText) > 16384 || bytes(newText) > 16384 || oldText === newText) throw new Error('Expected a targeted edit of at most 16 KiB');
  const text = files[path], crlf = [];
  const normalized = text.replace(/\r\n?/g, (ending, index) => {
    if (ending === '\r\n') crlf.push(index - crlf.length);
    return '\n';
  });
  const needle = physicalLines(oldText).join('\n'), at = normalized.indexOf(needle);
  if (at < 0 || normalized.indexOf(needle, at + 1) !== -1) throw new Error('Edit text must match exactly once');
  const rawOffset = offset => offset + crlf.filter(index => index < offset).length;
  const start = rawOffset(at), end = rawOffset(at + needle.length);
  const lineEnding = value => value.match(/\r\n|[\r\n]/)?.[0];
  const eol = lineEnding(text.slice(start, end)) ?? lineEnding(text) ?? '\n';
  const edited = {...files, [path]: text.slice(0, start) + physicalLines(newText).join(eol) + text.slice(end)};
  projectTree(edited);
  return edited;
}
