import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import ts from '../server/node_modules/typescript/lib/typescript.js';
import { GALLERY } from '../server/src/gallery.ts';
import { JS_TEMPLATES, galleryIndex } from '../server/src/js-templates.ts';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const sorted = values => [...new Set(values)].sort();
const expected = 48;
const galleryPath = 'server/src/gallery.ts';
const registryPath = 'server/src/js-templates.ts';
const voicePath = 'server/src/voice-templates.ts';
const compilerPath = 'server/src/compiler.ts';
const sourceFiles = new Map([galleryPath, registryPath, voicePath, compilerPath].map(path =>
  [path, ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true)]));
const assetPath = path => {
  const stat = lstatSync(new URL(path, root), { throwIfNoEntry: false });
  return { path, bytes: stat?.isFile() ? stat.size : null };
};
const sha256 = source => createHash('sha256').update(source).digest('hex');
const text = node => node?.text;
const children = node => {
  const result = [];
  ts.forEachChild(node, child => { result.push(child); });
  return result;
};
const variables = file => file.statements.flatMap(node =>
  ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const declaration = (path, name) => variables(sourceFiles.get(path)).find(node => text(node.name) === name);
const property = (node, name) => node?.properties.find(p => text(p.name) === name)?.initializer;
function requireShape(test, label) {
  if (!test) throw new Error('模板定义结构无法识别：' + label);
}
function location(node, symbol) {
  const file = node.getSourceFile();
  return { path: file.fileName, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, symbol };
}

const kitNode = declaration(registryPath, 'KIT');
requireShape(ts.isNoSubstitutionTemplateLiteral(kitNode.initializer), 'KIT');
const kit = kitNode.initializer.text;
const galleryArray = declaration(galleryPath, 'GALLERY').initializer;
const index = galleryIndex();
requireShape(ts.isArrayLiteralExpression(galleryArray), 'GALLERY');
requireShape(galleryArray.elements.length === GALLERY.length &&
  index.length === GALLERY.length && index.every((t, i) => t.id === GALLERY[i].id), 'galleryIndex()');
const galleryEntries = galleryArray.elements.map((node, index) => {
  const template = GALLERY[index];
  requireShape(ts.isCallExpression(node) && text(node.expression) === 'g' &&
    ts.isStringLiteral(node.arguments[0]) && text(node.arguments[0]) === template.id, 'GALLERY[' + index + ']');
  const expression = node.arguments[5];
  const symbol = text(ts.isCallExpression(expression) ? expression.expression : expression);
  const code = declaration(galleryPath, symbol) ?? declaration(voicePath, symbol);
  requireShape(code && typeof template.code === 'string', template.id + ' 源码');
  const { code: body, ...meta } = template;
  return { id: template.id, meta, body, source: (meta.title ? 'var TITLE=' + JSON.stringify(meta.title) + ';\n' : '') + kit + body,
    entry: location(node, 'GALLERY'), code: location(code, symbol) };
});
const registry = declaration(registryPath, 'JS_TEMPLATES').initializer;
requireShape(ts.isObjectLiteralExpression(registry) &&
  registry.properties.filter(ts.isSpreadAssignment).length === 1, 'JS_TEMPLATES');
const helperEntries = registry.properties.filter(node => !ts.isSpreadAssignment(node)).map(node => {
  const id = text(node.name);
  const template = JS_TEMPLATES[id];
  const expr = property(node.initializer, 'source');
  const code = expr && declaration(registryPath, text(expr.right));
  requireShape(code && text(expr.left) === 'KIT' &&
    ts.isNoSubstitutionTemplateLiteral(code.initializer), id + ' 助手范例');
  const body = code.initializer.text;
  const meta = {
    title: text(property(node.initializer, 'title')),
    conn_mode: text(property(node.initializer, 'conn_mode')),
  };
  requireShape(template && meta.title, id + ' 助手注册');
  return { id, meta, body, source: kit + body, entry: location(node, 'JS_TEMPLATES'),
    code: location(code, text(code.name)) };
});

const platformGlobals = new Set(['ui', 'store', 'net', 'agent', 'N4_RELAY', 'SECRET', 'globalThis']);
const standardGlobals = new Set(('Array Boolean Date Error Infinity JSON Math NaN Number Object RegExp String ' +
  'decodeURI decodeURIComponent encodeURI encodeURIComponent isFinite isNaN parseFloat parseInt undefined').split(' '));
const hooks = new Set(['on_start', 'on_key', 'on_tick', 'on_net', 'on_touch']);
const buttonNames = new Set(['up', 'down', 'ok', 'wave']);
function dependencies({ body, id, source }) {
  const path = id + '.js';
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
  const bodyStart = source.length - body.length;
  requireShape(!file.parseDiagnostics.length, id + ' JS 解析');
  const kitBindings = new Set([
    ...file.statements.filter(ts.isFunctionDeclaration),
    ...variables(file),
  ].filter(decl => decl.getStart() >= bodyStart - kit.length && decl.getStart() < bodyStart));
  const program = ts.createProgram([path], { allowJs: true, noLib: true, noResolve: true }, {
    getSourceFile: name => name === path ? file : undefined,
    fileExists: name => name === path, readFile: () => file.text,
    getDefaultLibFileName: () => '', getCurrentDirectory: () => '', getDirectories: () => [],
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
  });
  const checker = program.getTypeChecker();
  const apis = new Set(), globals = new Set(), builtins = new Set(), kitHelpers = new Set();
  const callbacks = new Set(), inputEvents = new Set(), unresolved = new Set();
  const visited = new Set();
  function walk(node, inKey = false) {
    if (ts.isFunctionDeclaration(node) && file === node.parent && hooks.has(text(node.name))) {
      callbacks.add(node.name.text);
      inKey = node.name.text === 'on_key';
    }
    if (inKey && ts.isStringLiteral(node) && buttonNames.has(node.text)) inputEvents.add(node.text);
    if (ts.isIdentifier(node) && ts.isExpressionNode(node) &&
        node !== node.parent.name) {
      const symbol = checker.getSymbolAtLocation(node);
      const decl = symbol?.valueDeclaration;
      if (kitBindings.has(decl)) {
        if (!visited.has(decl)) {
          visited.add(decl);
          kitHelpers.add(node.text);
          walk(decl);
        }
      } else if (!decl) {
        if (platformGlobals.has(node.text)) {
          globals.add(node.text);
          const member = node.parent;
          if (ts.isPropertyAccessExpression(member) && member.expression === node) {
            apis.add(node.text + '.' + member.name.text);
          }
        } else if (standardGlobals.has(node.text)) {
          builtins.add(node.text);
        } else {
          unresolved.add(node.text);
        }
      }
    }
    for (const child of children(node)) walk(child, inKey);
  }
  file.statements.filter(node => node.getStart() >= bodyStart).forEach(node => walk(node));
  return { apis: sorted(apis), globals: sorted(globals), builtins: sorted(builtins),
    kit_helpers: sorted(kitHelpers), callbacks: sorted(callbacks), input_events: sorted(inputEvents),
    unresolved: sorted(unresolved) };
}

const assetMap = declaration(compilerPath, 'ASSETS').initializer;
requireShape(ts.isObjectLiteralExpression(assetMap), 'ASSETS');
const buildEntry = (entry, collection) => {
  const { id, meta, body, source, code } = entry;
  const deps = dependencies({ body, id, source });
  const uses = prefix => deps.apis.some(api => api.startsWith(prefix + '.'));
  const voice = meta.voice?.mode && meta.voice.mode !== 'off' ? meta.voice.mode : null;
  const gestures = deps.input_events.includes('wave');
  const asset = meta.asset && property(assetMap, meta.asset);
  requireShape(!meta.asset || asset, id + ' 帧资源');
  const capabilities = {
    display: uses('ui'), buttons: deps.callbacks.includes('on_key'), touch: deps.callbacks.includes('on_touch'),
    storage: uses('store'), clock: deps.builtins.includes('Date'), timer: deps.apis.includes('ui.tick'),
    network: (uses('net') && meta.conn_mode !== 'local') || Boolean(voice), voice: Boolean(voice) || uses('agent'),
    gestures, frames: deps.apis.includes('ui.frame'),
    hardware: [
      ...(gestures ? ['超声波手势传感器'] : []),
      ...(voice ? ['麦克风'] : []),
      ...(voice && meta.voice.tts && meta.voice.tts !== 'off' ? ['扬声器'] : []),
    ],
  };
  const assets = {
    thumbnail: collection === 'gallery' ? assetPath('web/thumbs/' + id + '.png') : null,
    bundled_frames: asset ? { ...assetPath(text(property(asset, 'file'))), frames: meta.frames, frame_bytes: meta.frame_bytes } : null,
    generated_photos: meta.photos ? { source: 'web/studio.js#randomPhotos', frame_bytes: 60000 } : null,
    icons: deps.kit_helpers.includes('hand') ? ['KIT.hand（绘图，非独立文件）'] : [],
  };
  const notes = ['旧机 ABI 3 / ES5 目标；新机需迁移至统一作品声明并回放，未验证。'];
  if (capabilities.display) notes.push('按 400×300 旧布局验证字形、灰阶与刷新模式。');
  if (capabilities.buttons || capabilities.gestures) notes.push('保留旧输入语义；新机触控映射待验。');
  if (capabilities.storage) notes.push('保留 KV 数据与离线行为。');
  if (capabilities.clock || capabilities.timer) notes.push('需要可回放的时钟或定时事件。');
  if (capabilities.network) notes.push('验证真实服务、离线降级与重传；扫描不访问服务。');
  else if (uses('net')) notes.push('源码保留共用联网分支；当前注册模式为本地。');
  if (capabilities.voice) notes.push('需验证音频捕获、语音工具回调及播报配置。');
  if (capabilities.frames) notes.push('需验证帧格式、解码和显示。');
  if (meta.photos) notes.push('照片由工作台联网获取并转为 16 灰帧，设备无需为此联网。');
  if (deps.unresolved.length) notes.push('静态扫描未解析：' + deps.unresolved.join('、') + '。');
  return { id, name: meta.title, category: meta.cat ?? 'Agent 源码范例', collection,
    entry: entry.entry, source: code, shared_source: location(kitNode, 'KIT'),
    script_bytes: Buffer.byteLength(source, 'utf8'), script_sha256: sha256(source),
    connection_mode: meta.conn_mode, refresh: meta.refresh ?? 'fast', voice_mode: voice,
    assets, dependencies: deps, capabilities, compatibility_notes: notes };
};

function duplicateGroups(entries, key) {
  const groups = new Map();
  for (const entry of entries) {
    const value = key(entry);
    groups.set(value, [...(groups.get(value) ?? []), entry]);
  }
  return [...groups].filter(([, members]) => members.length > 1);
}
const raw = [...galleryEntries, ...helperEntries];
const galleryIds = new Set(galleryEntries.map(({ id }) => id));
const registeredIds = Object.keys(JS_TEMPLATES);
const rawIds = new Set(raw.map(({ id }) => id));
const thumbIds = readdirSync(new URL('web/thumbs/', root), { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.png')).map(entry => basename(entry.name, '.png'));
const thumbs = new Set(thumbIds);
const templates = raw.map(entry => buildEntry(entry, galleryEntries.includes(entry) ? 'gallery' : 'agent_helper'));
const readmeClaims = read('README.md').split('\n').flatMap((line, index) =>
  [...line.matchAll(/(\d+)\s*款(?:内置|模板)|Templates-(\d+)%20Built--in/g)].map(match =>
    ({ line: index + 1, count: Number(match[1] ?? match[2]) })));
const missing = {
  gallery_entries_for_thumbnails: sorted(thumbIds.filter(id => !galleryIds.has(id))),
  thumbnails_for_gallery_entries: sorted([...galleryIds].filter(id => !thumbs.has(id))),
  runtime_entries: sorted([...rawIds].filter(id => !Object.hasOwn(JS_TEMPLATES, id))),
  bundled_assets: sorted(templates.filter(t => t.assets.bundled_frames?.bytes === null).map(t => t.id)),
};
const frameSizeMismatches = sorted(templates.filter(({ assets }) => {
  const asset = assets.bundled_frames;
  return asset?.bytes != null && asset.bytes !== asset.frames * asset.frame_bytes;
}).map(t => t.id));
const duplicates = {
  ids: duplicateGroups(raw, t => t.id).map(([id, entries]) => ({ id, entries: entries.map(t => t.entry) })),
  gallery_source_bodies: duplicateGroups(galleryEntries, t => t.body).map(([, entries]) => entries.map(t => t.id)),
};
const runtimeSourceMismatches = sorted(raw.filter(t => JS_TEMPLATES[t.id]?.source !== t.source).map(t => t.id));
const unclassifiedRuntimeEntries = sorted(registeredIds.filter(id => !rawIds.has(id)));
const summary = {
  total_raw_entries: raw.length, total_deduplicated_ids: rawIds.size, runtime_entries: registeredIds.length,
  gallery_raw_entries: galleryEntries.length, gallery_deduplicated_ids: galleryIds.size,
  expected_gallery_entries: expected, gallery_shortfall: Math.max(0, expected - galleryIds.size),
  agent_helpers: helperEntries.map(t => t.id), thumbnail_files: thumbIds.length, missing, duplicates,
  runtime_source_mismatches: runtimeSourceMismatches, unclassified_runtime_entries: unclassifiedRuntimeEntries,
  frame_size_mismatches: frameSizeMismatches,
  readme_comparison: { path: 'README.md', claims: readmeClaims,
    matches: readmeClaims.length > 0 && readmeClaims.every(c => c.count === galleryIds.size) },
};
const inventory = {
  summary,
  scope: {
    gallery: 'GET /api/templates → galleryIndex() → GALLERY；README 的 48 款指网站模板库。',
    agent_helpers: 'JS_TEMPLATES 中单列的四个源码范例可按 ID 读取，不属于网站模板库。',
    excluded: 'runner/cards/reader/quiz 是 ND4A 固定 ABI 类型，examples/ 是协议样例；托管服务模板不是设备作品。',
    dependency_method: '扫描模板体及引用到的 KIT 声明；静态分支可能不可达，未使用的 KIT 声明不算功能。联网能力按注册模式与 API 判定，语音模式依赖宿主联网与音频。',
    byte_scope: '实际注册的 UTF-8 源码，含 KIT 和适用的标题，不含编译期配置前导、帧或 ND4A 容器。',
    shared_fonts: ['firmware/main/js_font16.bin', 'firmware/main/js_fonts_aa.bin'],
  },
  templates,
};
const names = {
  display: '显示', buttons: '按键', touch: '触控', storage: '存储', clock: '时钟', timer: '定时',
  network: '联网', voice: '语音', gestures: '挥手', frames: '帧资源',
};
const cell = v => String(v ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ');
const list = values => values.join('、') || '无';
const loc = ({ path, line }) => '[' + path + ':' + line + '](../' + path + '#L' + line + ')';
const rows = templates.map(t => '| ' + [
  t.id, t.name, t.category, loc(t.entry) + ' / ' + loc(t.source), t.script_bytes,
  list([t.assets.thumbnail?.path, t.assets.bundled_frames?.path, t.assets.generated_photos && '运行时照片', ...t.assets.icons].filter(Boolean)),
  list(Object.entries(names).filter(([key]) => t.capabilities[key]).map(([, name]) => name).concat(t.capabilities.hardware)),
  list(t.dependencies.apis),
].map(cell).join(' | ') + ' |');
const audit = [
  '# 旧机 48 款模板清单', '',
  '由 `node tools/scan-templates.mjs` 生成；完整依赖、兼容性和资产细节见 [JSON 清单](template-inventory-48.json)。', '',
  '## 缺失与重复审计', '',
  '- 网站模板库：原始 ' + summary.gallery_raw_entries + '，ID 去重 ' + galleryIds.size + ' / 预期 ' + expected + '；README 声明' + (summary.readme_comparison.matches ? '一致。' : '不一致或缺失。'),
  '- 全部设备 JS 注册：原始 ' + raw.length + '，ID 去重 ' + rawIds.size + '，运行时 ' + registeredIds.length + '；其中额外来源为 Agent 范例：' + list(summary.agent_helpers) + '。',
  '- 缩略图 ' + thumbIds.length + ' 张；有图无库入口：' + list(missing.gallery_entries_for_thumbnails) + '；有入口无图：' + list(missing.thumbnails_for_gallery_entries) + '。',
  '- 预期数量缺口：' + summary.gallery_shortfall + '；README 不提供逐款 ID，缺失 ID 由入口和缩略图相互核对。',
  '- 缺少运行时入口：' + list(missing.runtime_entries) + '；无法归类的运行时入口：' + list(unclassifiedRuntimeEntries) +
    '；注册源码不一致：' + list(runtimeSourceMismatches) + '；缺少帧资产：' + list(missing.bundled_assets) +
    '；帧资产大小不匹配：' + list(frameSizeMismatches) + '。',
  '- 重复 ID：' + list(duplicates.ids.map(t => t.id)) + '；网站模板体逐字节重复（不计 KIT 及前置标题）：' + list(duplicates.gallery_source_bodies.map(group => group.join(' / '))) + '。',
  '- ' + inventory.scope.excluded, '- ' + inventory.scope.dependency_method, '- ' + inventory.scope.byte_scope,
  '- 共享字库：' + list(inventory.scope.shared_fonts) + '。',
  '', '## 逐款明细（末尾四项为 Agent 源码范例）', '',
  '| ID | 名称 | 分类 | 注册 / 源码 | 脚本字节 | 资产 | 设备能力 | API |',
  '| --- | --- | --- | --- | ---: | --- | --- | --- |', ...rows, '',
].join('\n');

const args = process.argv.slice(2);
requireShape(!args.length || args.length === 1 && args[0] === '--check', '只支持 --check');
const check = args.includes('--check');
for (const [path, contents] of [
  ['docs/template-inventory-48.json', JSON.stringify(inventory, null, 2) + '\n'],
  ['docs/template-inventory-48.md', audit],
]) {
  if (check) {
    if (assetPath(path).bytes === null || read(path) !== contents) {
      console.error(path + ' 过期：请重新运行扫描。');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(new URL(path, root), contents);
  }
}
console.log('网站模板：原始 %d，去重 %d，预期 %d；README %s',
  galleryEntries.length, galleryIds.size, expected, summary.readme_comparison.matches ? '一致' : '不一致');
console.log('全部注册：原始 %d，去重 %d，运行时 %d；Agent 范例 %d；缩略图 %d',
  raw.length, rawIds.size, registeredIds.length, helperEntries.length, thumbIds.length);
console.log('缺失：%s；重复：%s', JSON.stringify(missing), JSON.stringify(duplicates));
if (galleryIds.size !== expected || !summary.readme_comparison.matches ||
    [...Object.values(missing), ...Object.values(duplicates), runtimeSourceMismatches, unclassifiedRuntimeEntries,
      frameSizeMismatches].some(values => values.length)) {
  console.error('模板清单审计不通过。');
  process.exitCode = 1;
}
