const encoder = new TextEncoder();
const controlHeads = new Set(['if', 'while', 'for', 'with', 'switch', 'catch']);
const prefixWords = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'new', 'else', 'do']);
const hintHeader = '\n预检提示：\n';

function scan(source) {
  const tokens = [], stack = [];
  const word = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
  const number = /(?:\d[\w.]*|\.\d[\w.]*)/y;
  let i = 0, line = 1, expression = true, template = false, inAsync = false;
  const take = end => {
    for (; i < end; i++) {
      if (source[i] === '\r' || source[i] === '\u2028' || source[i] === '\u2029' ||
          (source[i] === '\n' && source[i - 1] !== '\r')) line++;
    }
  };
  const emit = (value, end) => {
    const token = {value, line};
    tokens.push(token);
    take(end);
    return token;
  };
  const read = re => {
    re.lastIndex = i;
    return re.exec(source)?.[0];
  };
  while (i < source.length) {
    const ch = source[i], next = source[i + 1];
    if (template) {
      if (ch === '\\') take(i + 2);
      else if (ch === '`') {
        emit('@literal', i + 1);
        template = expression = false;
      } else if (ch === '$' && next === '{') {
        stack.push({kind: 'template'});
        emit('@interpolation', i + 2);
        template = false;
        expression = true;
      } else take(i + 1);
      continue;
    }
    if (/\s/u.test(ch)) { take(i + 1); continue; }
    if (ch === '/' && next === '/') {
      let end = i + 2;
      while (end < source.length && !/[\r\n\u2028\u2029]/u.test(source[end])) end++;
      take(end);
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      take(end < 0 ? source.length : end + 2);
      continue;
    }
    if (ch === '"' || ch === "'") {
      let end = i + 1;
      while (end < source.length) {
        const c = source[end++];
        if (c === ch) break;
        if (c === '\\') end += source[end] === '\r' && source[end + 1] === '\n' ? 2 : 1;
      }
      emit('@literal', end);
      expression = false;
      continue;
    }
    if (ch === '`') { emit(ch, i + 1); template = true; continue; }
    const prev = tokens.at(-1), before = tokens.at(-2);
    if (ch === '/' && (expression || (line > prev?.line && ['break', 'continue', 'debugger'].includes(prev?.value)))) {
      let end = i + 1, inClass = false;
      while (end < source.length && !/[\r\n\u2028\u2029]/u.test(source[end])) {
        const c = source[end++];
        if (c === '\\') end++;
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          while (/[a-z]/i.test(source[end] ?? '')) end++;
          break;
        }
      }
      emit('@literal', end);
      expression = false;
      continue;
    }

    const statementStart = !prev || prev.blockEdge || prev.head === 'control' ||
      [';', 'else', 'do', 'try', 'finally'].includes(prev.value) ||
      (prev.value === ':' && before?.statementStart) ||
      (line > prev.line && ((!expression && prev.value !== '.' && prev.head !== 'function') || prev.value === 'return'));
    const ident = read(word);
    if (ident) {
      const token = emit(ident, i + ident.length);
      token.statementStart = statementStart;
      token.await = ident === 'await' && prev?.value !== '.' && (inAsync || (prev?.value === '=>' && prev.async));
      expression = prev?.value !== '.' && (token.await || prefixWords.has(ident));
      continue;
    }
    const numeric = read(number);
    if (numeric) {
      emit('@literal', i + numeric.length);
      expression = false;
      continue;
    }
    const pair = ch + next;
    const value = ['=>', '++', '--'].includes(pair) ? pair : ch;
    const token = emit(value, i + value.length);
    if (value === '(') {
      const fnIndex = prev?.value === 'function' ? tokens.length - 2 : before?.value === 'function' ? tokens.length - 3 : -1;
      const lead = tokens[fnIndex - 1];
      const asyncFn = fnIndex >= 0 && lead?.value === 'async' && lead.line === tokens[fnIndex].line;
      const fnStart = tokens[fnIndex - (asyncFn ? 1 : 0)];
      stack.push({kind: prev?.value && before?.value !== '.' && controlHeads.has(prev.value) ? 'control' :
        fnIndex >= 0 ? 'function' : 'paren', token,
        async: asyncFn || prev?.value === 'async' || before?.value === 'async',
        declaration: fnIndex >= 0 && (fnStart.statementStart || ['export', 'default'].includes(tokens[fnIndex - (asyncFn ? 2 : 1)]?.value))});
      expression = true;
    } else if (value === ')') {
      const head = stack.pop();
      token.head = head?.kind;
      token.declaration = head?.declaration;
      token.async = head?.async;
      if (head?.token) head.token.close = tokens.length - 1;
      expression = token.head === 'control';
    } else if (value === '{') {
      const block = statementStart || prev?.declaration;
      stack.push({kind: block ? 'block' : 'object', inAsync});
      if (prev?.head === 'function' || prev?.value === '=>') inAsync = !!prev.async;
      else if (prev?.value === ')' && prev.async) inAsync = true;
      token.blockEdge = block || prev?.head === 'function' || prev?.value === '=>';
      expression = true;
    } else if (value === '}') {
      const head = stack.pop(), kind = head?.kind;
      if (head?.inAsync !== undefined) inAsync = head.inAsync;
      template = kind === 'template';
      expression = kind === 'block';
      token.blockEdge = expression;
    } else {
      if (value === '=>') token.async = prev?.async || before?.value === 'async';
      expression = ![']', '.', '++', '--'].includes(value);
    }
  }
  return tokens;
}

const es5 = {
  let: 'let 声明不受 ES5 支持；请改用 var 并检查作用域。',
  const: 'const 声明不受 ES5 支持；请改用 var。',
  '=>': '箭头函数不受 ES5 支持；请改用 function。',
  '`': '模板字符串不受 ES5 支持；请改用字符串拼接。',
  class: 'class 不受 ES5 支持；请使用构造函数和 prototype。',
  async: 'async 不受 ES5 支持；请改用回调或分步状态。',
  await: 'await 不受 ES5 支持；请改用回调或分步状态。',
};
const identifier = /^[$_\p{ID_Start}]/u;

export function preflightVirtualProject(files) {
  const diagnostics = [];
  const add = (file, line, code, message) => diagnostics.push({file, line, code, message});
  const paths = Object.keys(files).sort();
  for (const file of paths) {
    if (!file.endsWith('.js')) continue;
    const tokens = scan(files[file]);
    const values = tokens.map(token => token.value);
    const matches = (at, ...sequence) => sequence.every((value, offset) => values[at + offset] === value);
    const canExit = tokens.some(({value}, index) => ['break', 'return'].includes(value) &&
      values[index - 1] !== '.' && values[index + 1] !== ':');
    const asyncAt = index => {
      const next = tokens[index + 1], after = tokens[index + 2];
      return next?.line === tokens[index].line && values[index - 1] !== '.' &&
        (next.value === 'function' || (next.value === '(' && values[next.close + 1] === '=>') ||
         (identifier.test(next.value) && (after?.value === '=>' || (after?.value === '(' && values[after.close + 1] === '{'))));
    };
    const hasAsync = tokens.some(({value}, index) => value === 'async' && asyncAt(index));
    tokens.forEach(({value, line, await: awaitKeyword}, index) => {
      const prev = values[index - 1], next = values[index + 1];
      let construct = value === '=>' || value === '`';
      if (prev !== '.') {
        if (value === 'let' || value === 'const') construct = identifier.test(next ?? '') || ['[', '{'].includes(next);
        if (value === 'class') construct = identifier.test(next ?? '') || next === '{';
        if (value === 'async') construct = asyncAt(index);
        if (value === 'await') construct = (identifier.test(next ?? '') && !['in', 'instanceof'].includes(next)) ||
          ['@literal', '`'].includes(next) || (hasAsync && next === '(') || (awaitKeyword && next !== ':');
      }
      if (construct) {
        add(file, line, value === '=>' ? 'es5-arrow' : value === '`' ? 'es5-template' : 'es5-' + value, es5[value]);
      }
      if (!canExit && prev !== '.' && (matches(index, 'while', '(', 'true', ')') || matches(index, 'for', '(', ';', ';', ')'))) {
        add(file, line, 'unguarded-loop', '循环未发现 break 或 return；请加明确的退出条件，避免阻塞墨水屏刷新。');
      }
    });
  }
  for (const file of ['manifest.json', 'project.md']) {
    if (!Object.hasOwn(files, file)) add(file, 1, 'missing-file', '建议补充 ' + file + '，方便移植和迭代。');
  }
  const bytes = paths.reduce((sum, file) => sum + encoder.encode(files[file]).length, 0);
  if (bytes >= 112 * 1024) {
    const exceeded = bytes > 128 * 1024;
    add('project.md', 1, exceeded ? 'size-limit' : 'size-near-limit',
      '工程已有 ' + bytes + ' UTF-8 字节，' + (exceeded ? '超过' : '接近') + ' 128 KiB 上限；请精简源码或数据。');
  }
  return diagnostics;
}

export function appendPreflightHints(error, files) {
  if (!files || error.includes(hintHeader) || Object.values(files).some(text => typeof text !== 'string')) return error;
  const hints = preflightVirtualProject(files).slice(0, 6);
  return hints.length ? error + hintHeader + hints.map(({file, line, message}) => file + ':' + line + ' ' + message).join('\n') : error;
}
