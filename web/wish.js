import {createLocalAgent, waterTracker} from './wish-agent.js';
import {CLIPBOARD_IMPORT, shareReference, watchShareClipboard} from './share-reference.js?v=2';
import {importDialog, shareDialog, sharePreview} from './wish-share.js?v=3';
import {lineageHtml} from './lineage.js?v=2';

const root = document.querySelector('#wish');
const storageKey = 'note-next-wish-official-v1';
const copiesKey = storageKey + ':copies';
const appKey = digest => digest ? storageKey + ':' + digest : storageKey;
const record = digest => JSON.parse(localStorage.getItem(appKey(digest)));
let copies = [];
try { copies = JSON.parse(localStorage.getItem(copiesKey)) ?? []; } catch {}
let selected = '', offered = null;
function appAgent(digest, seed) {
  return createLocalAgent({seed, offlineHistory: true, now: Date.now, store: {
    read: () => record(digest),
    write: value => localStorage.setItem(appKey(digest), JSON.stringify(value))
  }});
}
let agent = appAgent('', waterTracker);

const copyId = copy => copy.id ?? copy.digest;
function acceptShare({definition, digest, parentDigest, ancestors, lineageId, rootId, parentId, generation, ancestorIds, remix_receipt}) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('作品格式无效');
  const id = /^[a-f0-9]{64}$/.test(lineageId ?? '') ? lineageId : digest;
  let next;
  try { next = appAgent(id, definition); } catch { throw Error('此版本的创作台不支持该作品'); }
  try {
    if (!record(id)) localStorage.setItem(appKey(id), JSON.stringify({app: definition, data: null, previous: null}));
    const lineage = {kind: 'share', digest, lineageId, rootId, parentId, generation, ancestorIds,
      ...(parentDigest ? {parentDigest} : {}), ...(ancestors?.length ? {ancestors} : {})};
    const prior = copies.find(copy => copyId(copy) === id);
    const entries = [...copies.filter(copy => copyId(copy) !== id),
      {...prior, id, name: definition.name, digest, lineage, ...(typeof remix_receipt === 'string' ? {remix_receipt} : {})}];
    localStorage.setItem(copiesKey, JSON.stringify(entries));
    copies = entries;
  } catch { throw Error('无法保存作品，请检查浏览器存储空间'); }
  selected = id;
  agent = next;
  offered = null;
  pendingActions.clear();
  manual = false;
  send('WRITE');
}

function openImport(initial, submit = false) {
  importDialog(initial, acceptShare, submit);
}

function shareSaved() {
  try {
    const saved = record(selected);
    const copy = copies.find(copy => copyId(copy) === selected), lineage = copy?.lineage;
    const ancestors = [...(lineage?.ancestors ?? []), lineage?.parentDigest].filter(Boolean).slice(-5);
    if (saved) shareDialog(saved.app, copy?.digest, ancestors, copy?.remix_receipt);
  } catch {}
}

const paths = {
  say: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z M5 11v1a7 7 0 0 0 14 0v-1 M12 19v3 M9 22h6',
  write: 'M4 20l4-1L20 7a2.1 2.1 0 0 0-3-3L5 16z M15 6l3 3',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  import: 'M12 3v12m-4-4 4 4 4-4m-12 3v6h16v-6',
  share: 'M12 15V3m-4 4 4-4 4 4M8 10H4v10h16V10h-4'
};
const messages = {
  read: '无法读取原作，请重试。', voice: '没能识别语音。', wish: '请输入 1 至 18 个字。',
  edit: '修改无效，草稿未变。', proposal: '提案无效，草稿未变。', preview: '无法预览，原作未变。',
  write: '保存失败，原作未变。', undo: '撤销失败，原作未变。', conflict: '原作已在别处修改，请重新打开。',
  revision: '无法切换该版本。请先保存或取消当前修改。', suggestion: '这条建议已不适用。'
};
const componentNames = {header: '标题', metric: '杯数', progress: '进度', text: '说明', actionList: '按键'};
const pendingActions = new Map();
let recognition = null, manual = false;

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

function button(label, click, options = {}) {
  const el = node('button');
  el.type = 'button';
  if (options.icon) el.append(icon(options.icon));
  if (options.iconOnly) el.setAttribute('aria-label', label);
  else el.append(label);
  if (options.pressed !== undefined) el.setAttribute('aria-pressed', options.pressed);
  if (options.className) el.className = options.className;
  el.disabled = !!options.disabled;
  el.addEventListener('click', click);
  return el;
}

function send(type, fields = {}) {
  const state = agent.dispatch({type, ...fields});
  if (type === 'ACTION' && !state.error) pendingActions.delete(fields.index);
  if (type === 'SWITCH_REV' && !state.error) pendingActions.clear();
  if (state.phase === 'blank' || state.phase === 'saved') pendingActions.clear();
  if (state.phase !== 'voice') stopVoice();
  render(state);
  return state;
}

function stopVoice() {
  const previous = recognition;
  recognition = null;
  previous?.abort();
}

function speak(type) {
  stopVoice();
  const state = send(type);
  if (state.phase !== 'voice' || state.error) return;
  const SpeechRecognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  const id = state.voiceId;
  if (!SpeechRecognition || !navigator.onLine) {
    send('VOICE_ERROR', {id});
    return;
  }
  try {
    const current = recognition = new SpeechRecognition();
    current.lang = 'zh-CN';
    current.onresult = event => {
      if (recognition !== current) return;
      recognition = null;
      send('VOICE_RESULT', {id, text: event.results[0][0].transcript});
    };
    current.onerror = current.onend = () => {
      if (recognition !== current) return;
      recognition = null;
      send('VOICE_ERROR', {id});
    };
    current.start();
  } catch {
    recognition = null;
    send('VOICE_ERROR', {id});
  }
}

function actions(...buttons) {
  const bar = node('div');
  bar.className = 'bar';
  bar.append(...buttons);
  return bar;
}

function command(label, type, options, fields) {
  return button(label, () => send(type, fields), options);
}

function field(label, control) {
  const element = node('label', label);
  element.append(control);
  return element;
}

function input(value, type = 'text') {
  const element = node('input');
  element.type = type;
  element.value = value;
  element.required = true;
  if (type === 'text') element.maxLength = 18;
  return element;
}

function form(fields, caption, submit) {
  const element = node('form');
  const save = node('button', caption);
  element.append(...fields, save);
  element.addEventListener('submit', event => {
    event.preventDefault();
    submit();
  });
  return element;
}

function renderManual(panel, {draft, selection}) {
  const list = node('div');
  list.className = 'choice';
  draft.components.forEach((component, index) => {
    list.append(command(componentNames[component.type], 'SELECT', {pressed: selection === index}, {index}));
  });
  panel.append(list);
  const component = draft.components[selection];
  if (component) {
    panel.append(actions(
      command('上移组件', 'MOVE', {icon: 'up', iconOnly: true, className: 'icon', disabled: selection === 0}, {delta: -1}),
      command('下移组件', 'MOVE', {icon: 'down', iconOnly: true, className: 'icon', disabled: selection === draft.components.length - 1}, {delta: 1})
    ));
    if (component.type === 'actionList') {
      const labels = {increment: '加一', undo: '撤销', setParam: '调整', save: '保存'};
      component.items.forEach((item, index) => {
        const pending = pendingActions.get(index);
        const title = input(pending?.label ?? item.label), action = node('select');
        for (const [key, value] of Object.entries(draft.actions)) {
          if (value.op === 'crossDayRollover') continue;
          const text = value.op === 'setParam' ? '调整 ' + (value.delta > 0 ? '+' : '') + value.delta : labels[value.op];
          const option = node('option', text);
          option.value = key;
          action.append(option);
        }
        action.value = pending?.action ?? item.action;
        const remember = () => pendingActions.set(index, {label: title.value, action: action.value});
        title.addEventListener('input', remember);
        action.addEventListener('input', remember);
        panel.append(form([field('按键 ' + (index + 1), title), field('动作', action)], '应用',
          () => send('ACTION', {index, label: title.value, action: action.value})));
      });
    } else {
      const title = input(component.text ?? component.label);
      panel.append(form([field(componentNames[component.type], title)], '应用', () => send('LABEL', {text: title.value})));
      if (component.type === 'text') panel.append(command('移除说明', 'REMOVE_TEXT'));
    }
  }
  const key = draft.stateSchema.targetParam, param = draft.params[key], target = input(param.default, 'number');
  target.min = param.min;
  target.max = param.max;
  target.step = 1;
  panel.append(form([field('默认目标', target)], '应用', () => send('PARAM', {key, value: target.valueAsNumber})));
  if (!draft.components.some(c => c.type === 'text')) panel.append(actions(command('添加说明', 'ADD_TEXT')));
}

function renderSuggestions(panel, suggestions) {
  if (!suggestions.length) return;
  const group = node('div');
  group.className = 'suggestions';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '微调建议');
  group.append(...suggestions.map(text => command(text, 'SUGGESTION', {}, {text})));
  panel.append(group);
}

function renderHistory(panel, state, wish) {
  if (!state.green_revisions.length) return;
  const group = node('div');
  group.className = 'history';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '本机版本');
  const note = node('p', '请先采用或清除未提交的修改。');
  note.hidden = true;
  group.append(note);
  const controls = [];
  for (const {rev} of state.green_revisions) {
    const row = node('div');
    row.className = 'history-row';
    row.append(node('span', '版本 ' + rev));
    const compare = command('对比', 'COMPARE_REV', {}, {rev});
    controls.push({button: compare, blocked: false});
    compare.setAttribute('aria-label', '对比版本 ' + rev);
    if (rev === state.last_green_rev) row.append(node('span', '当前'), compare);
    else {
      const restore = command('切换', 'SWITCH_REV', {disabled: !state.canSwitchRevision}, {rev});
      controls.push({button: restore, blocked: !state.canSwitchRevision});
      restore.setAttribute('aria-label', '切换到版本 ' + rev);
      row.append(compare, restore);
    }
    group.append(row);
  }
  const update = () => {
    const dirty = !!wish && wish.value !== wish.defaultValue;
    for (const {button, blocked} of controls) button.disabled = blocked || dirty;
    note.hidden = !dirty;
  };
  wish?.addEventListener('input', update);
  update();
  panel.append(group);
}

function renderPreview(panel, state) {
  panel.append(actions(
    command('改前', 'SIDE', {pressed: state.side === 'before'}, {side: 'before'}),
    command(state.compared_rev ? '版本 ' + state.compared_rev : '改后', 'SIDE', {pressed: state.side === 'after'}, {side: 'after'})
  ));
  const screen = node('div');
  screen.className = 'device';
  screen.setAttribute('aria-live', 'polite');
  if (state.day !== null) screen.append(node('time', new Date(state.day * 86400000).toISOString().slice(0, 10)));
  for (const block of state.screen.blocks) {
    switch (block.type) {
      case 'header': screen.append(node('h2', block.text)); break;
      case 'metric': {
        const row = node('p', block.text + ' ');
        row.append(node('strong', state.screen.count + ' / ' + state.screen.target));
        screen.append(row);
        break;
      }
      case 'progress': {
        const progress = node('progress');
        progress.max = state.screen.target;
        progress.value = state.screen.count;
        screen.append(field(block.text, progress));
        break;
      }
      case 'text': screen.append(node('p', block.text)); break;
      case 'actionList': {
        const list = node('ol');
        block.items.forEach((item, index) => {
          const li = node('li', item.label);
          if (state.screen.focus === index) li.setAttribute('aria-current', 'true');
          list.append(li);
        });
        screen.append(list);
        break;
      }
    }
  }
  panel.append(screen, actions(
    command('预览上一项', 'TRY', {icon: 'up', iconOnly: true, className: 'icon'}, {key: 'up'}),
    command('预览下一项', 'TRY', {icon: 'down', iconOnly: true, className: 'icon'}, {key: 'down'}),
    command('试按', 'TRY', {}, {key: 'ok'})
  ), actions(command('返回编辑', 'BACK'), command('取消', 'CANCEL'),
    ...(!state.compared_rev ? [command('确认保存', 'CONFIRM', {className: 'primary'})] : [])));
}

function render(state) {
  const panel = node('section');
  root.replaceChildren(panel);
  if (state.phase === 'blank') {
    const entries = node('div');
    entries.className = 'entries';
    entries.append(button('说', () => { manual = false; speak('SAY'); }, {icon: 'say'}),
      button('写', () => { manual = false; send('WRITE'); }, {icon: 'write'}));
    panel.className = 'entries-panel';
    panel.append(entries);
    const controls = actions(
      button('导入作品', () => openImport(null), {icon: 'import', iconOnly: true, className: 'icon'}),
      ...(offered ? [button('导入剪贴板作品', () => openImport(offered, true))] : [])
    );
    controls.className += ' share-controls';
    try {
      if (record(selected)) controls.append(button('分享作品', shareSaved, {icon: 'share', iconOnly: true, className: 'icon'}));
    } catch {}
    if (copies.length) {
      const select = node('select');
      select.setAttribute('aria-label', '本地作品');
      for (const copy of [{name: '原来的作品', digest: ''}, ...copies]) {
        const {name} = copy;
        const option = node('option', name);
        option.value = copyId(copy);
        select.append(option);
      }
      select.value = selected;
      select.onchange = () => {
        try {
          agent = appAgent(select.value, select.value ? record(select.value).app : waterTracker);
          selected = select.value;
          render(agent.view());
        } catch { select.value = selected; }
      };
      controls.append(select);
    }
    panel.append(controls);
  } else {
    const title = {voice: '说', draft: manual ? '编辑' : '写', preview: '试试看', saved: '已保存', restored: '已撤销'};
    panel.append(node('h1', title[state.phase]));
  }
  if (selected) panel.insertAdjacentHTML('beforeend', lineageHtml(copies.find(copy => copyId(copy) === selected)?.lineage ?? {digest: selected}));
  if (state.error) {
    const error = node('p', messages[state.error]);
    error.className = 'error';
    error.setAttribute('role', 'alert');
    panel.append(error);
  }
  if (state.phase === 'voice') {
    if (!state.error) {
      const status = node('p', '正在听…');
      status.setAttribute('role', 'status');
      panel.append(status);
    }
    panel.append(actions(...(state.error ? [button('重试', () => speak('RETRY_VOICE'))] : []),
      command('改用写', 'SWITCH_TO_WRITE'), command('取消', 'CANCEL')));
  } else if (state.phase === 'draft') {
    let applyWish = () => true;
    let wish;
    if (manual) renderManual(panel, state);
    else {
      const title = state.draft.components.find(c => c.type === 'header').text;
      wish = input(title);
      wish.defaultValue = title;
      wish.addEventListener('keydown', event => {
        if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
        const completion = agent.completeSuggestion(wish.value === title ? '' : wish.value);
        if (completion === null || completion === wish.value) return;
        event.preventDefault();
        wish.value = completion;
        wish.dispatchEvent(new Event('input'));
      });
      applyWish = () => wish.value === title ||
        !send('WISH', {text: wish.value}).error;
      panel.append(form([field('想写什么', wish)], '采用', applyWish));
    }
    renderSuggestions(panel, state.next_suggestions);
    panel.append(actions(button(manual ? '写' : '手动编辑', () => {
      if (applyWish()) { manual = !manual; render(agent.view()); }
    }), command('取消', 'CANCEL'), button('预览', () => {
      if (applyWish()) send('PREVIEW');
    }, {className: 'primary'})));
    renderHistory(panel, state, wish);
  } else if (state.phase === 'preview') {
    renderPreview(panel, state);
  } else if (state.phase === 'saved' || state.phase === 'restored') {
    panel.append(actions(...(state.phase === 'saved' ? [command('撤销保存', 'UNDO')] : []),
      button('分享作品', shareSaved, {icon: 'share', iconOnly: true, className: 'icon'}), command('完成', 'CLOSE')));
  }
}

render(agent.view());
function openShareLink() {
  if (location.hash === '#import') {
    history.replaceState(null, '', location.pathname);
    openImport(null);
    return;
  }
  const fromStudio = location.hash.startsWith('#paste=');
  const ref = shareReference(fromStudio ? new URLSearchParams(location.hash.slice(1)).get('paste') : location.href, location.origin);
  if (!ref) return;
  let confirmed = false;
  if (fromStudio) {
    try {
      const elapsed = Date.now() - Number(sessionStorage.getItem(CLIPBOARD_IMPORT));
      sessionStorage.removeItem(CLIPBOARD_IMPORT);
      confirmed = elapsed >= 0 && elapsed < 10000;
    } catch {}
  }
  history.replaceState(null, '', location.pathname);
  if (fromStudio) openImport(ref, confirmed);
  else sharePreview(ref, acceptShare);
}
if (typeof window !== 'undefined') {
  openShareLink();
  window.addEventListener('hashchange', openShareLink);
  watchShareClipboard(ref => {
    offered = ref;
    if (agent.view().phase === 'blank' && !document.querySelector('dialog[open]')) render(agent.view());
  });
}
