import assert from 'node:assert/strict';
import {createLocalAgent} from '../shared/unified-app/local-agent.mjs';
import {createUnifiedRuntime} from '../shared/unified-app/runtime.mjs';
import seed from '../shared/unified-app/water-tracker-v1.json' with {type: 'json'};

const clock = Date.parse('2026-12-17T14:00:00Z');
const key = 'dailyTarget', clone = structuredClone;
let data = null;
const runtime = createUnifiedRuntime(seed, {now: () => clock, load: () => data, save: (_, value) => { data = value; }});
runtime.key('ok');
runtime.key('ok');
const original = {app: seed, data, previous: null};
const target = state => state.draft.params[key].default;
const appTarget = record => record.app.params[key].default;
const visible = state => ({day: state.day, count: state.screen.count, target: state.screen.target});

function fixture(initial = original) {
  let record = clone(initial), stamp = clock, writes = 0, failed = false, agent;
  const store = {
    read: () => record,
    write(next) {
      if (failed) throw Error('offline disk full');
      record = next;
      writes++;
    },
  };
  const reopen = () => { agent = createLocalAgent({seed, store, offlineHistory: true, now: () => stamp}); };
  reopen();
  return {
    reopen, send: (type, values) => agent.dispatch({type, ...values}), complete: text => agent.completeSuggestion(text),
    record: () => clone(record), writes: () => writes, tomorrow: () => { stamp += 86400000; },
    failWrites: state => { failed = state; },
    externalWrite: () => { record.previous = clone(seed); },
  };
}

const fetchBefore = globalThis.fetch;
let requests = 0;
globalThis.fetch = () => { requests++; throw Error('Unexpected network request'); };
try {
  const empty = fixture(null);
  assert.deepEqual(empty.send('WRITE').green_revisions, []);
  assert.equal(empty.send('COMPARE_REV', {rev: 1}).error, 'revision');
  assert.equal(empty.writes(), 0);
  empty.send('PREVIEW');
  empty.send('CONFIRM');
  assert.deepEqual(empty.record().green_revisions.map(node => node.rev), [1]);
  assert.equal(empty.record().last_green_rev, 1);
  assert.equal(empty.send('UNDO').phase, 'restored');

  const device = fixture();
  function saveDefault(value) {
    device.send('WRITE');
    assert.equal(target(device.send('PARAM', {key, value})), value);
    assert.equal(device.send('PREVIEW').screen.target, value);
    assert.equal(device.send('CONFIRM').phase, 'saved');
    device.send('CLOSE');
  }
  for (const value of [9, 10, 11, 12]) saveDefault(value);
  const latest = device.record();
  assert.deepEqual(latest.green_revisions.map(node => node.rev), [3, 4, 5]);
  assert.deepEqual(latest.green_revisions.map(node => appTarget(node)), [10, 11, 12]);
  assert.equal(latest.last_green_rev, 5);
  assert.equal(latest.previous, null);
  assert.equal(latest.data, data);
  assert.ok(latest.green_revisions.every(node => node.next_suggestions.length <= 3 &&
    node.next_suggestions.every(text => [...text].length <= 14)));
  device.reopen();
  assert.deepEqual(device.send('WRITE').green_revisions, [{rev: 5}, {rev: 4}, {rev: 3}]);
  assert.equal(device.send('SWITCH_REV', {rev: 2}).error, 'revision');
  assert.deepEqual(device.record(), latest);
  device.failWrites(true);
  assert.equal(device.send('SWITCH_REV', {rev: 3}).error, 'write');
  assert.deepEqual(device.record(), latest);
  device.failWrites(false);
  assert.equal(target(device.send('SWITCH_REV', {rev: 3})), 10);
  assert.equal(device.record().last_green_rev, 3);
  assert.equal(target(device.send('SWITCH_REV', {rev: 5})), 12);
  assert.equal(target(device.send('SWITCH_REV', {rev: 4})), 11);
  assert.deepEqual(device.record().green_revisions, latest.green_revisions);
  assert.equal(device.record().data, data);
  const current = device.record(), writes = device.writes();
  console.log('ok history: three validated snapshots, reload, offline switching and rollback, pruned/missing revisions and failed writes');

  device.send('PARAM', {key, value: 15});
  assert.equal(device.send('SWITCH_REV', {rev: 5}).error, 'revision');
  const historical = device.send('COMPARE_REV', {rev: 3});
  assert.equal(historical.compared_rev, 3);
  assert.deepEqual(visible(historical), {day: historical.day, count: 2, target: 10});
  assert.equal(device.send('TRY', {key: 'ok'}).screen.count, 3);
  assert.deepEqual(visible(device.send('SIDE', {side: 'before'})), {day: historical.day, count: 3, target: 11});
  assert.equal(device.send('CONFIRM').phase, 'preview', 'history comparison must never save');
  assert.equal(target(device.send('BACK')), 15, 'history comparison must not replace the draft');
  const draft = device.send('PREVIEW');
  assert.deepEqual(visible(draft), {day: historical.day, count: 2, target: 15});
  device.tomorrow();
  assert.deepEqual(visible(device.send('SIDE', {side: 'before'})), {day: draft.day, count: 2, target: 11});
  device.send('CANCEL');
  assert.deepEqual(device.record(), current);
  assert.equal(device.writes(), writes);
  console.log('ok trials: archived and draft previews keep one clock/count, show distinct targets and never write official data');

  const migrate = fixture({...original, previous: {...seed, params: {...seed.params, [key]: {...seed.params[key], default: 6}}}});
  assert.deepEqual(migrate.send('WRITE').green_revisions, [{rev: 2}, {rev: 1}]);
  assert.equal(target(migrate.send('SWITCH_REV', {rev: 1})), 6);
  for (const invalid of [
    {...latest, last_green_rev: 99},
    {...latest, green_revisions: [...latest.green_revisions, latest.green_revisions.at(-1)]},
    {...latest, green_revisions: latest.green_revisions.map(node => ({...node, next_suggestions: ['字'.repeat(15)]}))},
    {...latest, green_revisions: latest.green_revisions.map(node => ({...node, next_suggestions: ['一','二','三','四']}))},
  ]) {
    const broken = fixture(invalid);
    assert.equal(broken.send('WRITE').error, 'read');
    assert.equal(broken.writes(), 0);
  }
  const conflict = fixture(latest);
  conflict.send('WRITE');
  conflict.externalWrite();
  assert.equal(conflict.send('SWITCH_REV', {rev: 3}).error, 'conflict');
  assert.equal(conflict.writes(), 0);
  const undo = fixture(latest);
  undo.send('WRITE');
  undo.send('SWITCH_REV', {rev: 3});
  undo.send('PARAM', {key, value: 18});
  undo.send('PREVIEW');
  undo.send('CONFIRM');
  assert.deepEqual(undo.record().green_revisions.map(node => node.rev), [4, 5, 6]);
  assert.equal(undo.send('UNDO').phase, 'restored');
  assert.deepEqual(undo.record().green_revisions.map(node => node.rev), [5, 6, 7]);
  assert.equal(appTarget(undo.record()), 10);
  assert.equal(undo.record().data, data);
  console.log('ok recovery: legacy migration, corrupt history and conflicting writes; undo keeps the three-revision cap');

  const manual = fixture(latest);
  assert.equal(manual.complete(''), null);
  assert.deepEqual(manual.send('WRITE').next_suggestions, ['目标加一杯', '目标减一杯', '移除说明']);
  assert.equal(manual.complete('目标减'), '目标减一杯');
  assert.equal(manual.complete('目标减一杯'), null);
  assert.equal(manual.complete('无关'), null);
  assert.equal(target(manual.send('SUGGESTION', {text: '目标加一杯'})), 13);
  assert.equal(target(manual.send('WISH', {text: manual.complete('目标减')})), 12);
  assert.equal(manual.send('SUGGESTION', {text: '不存在'}).error, 'suggestion');
  assert.equal(target(manual.send('PARAM', {key, value: 24})), 24);
  assert.equal(manual.complete('目标加'), null);
  assert.equal(manual.send('PARAM', {key, value: 25}).error, 'edit');
  assert.equal(manual.send('SUGGESTION', {text: '移除说明'}).draft.components.some(c => c.type === 'text'), false);
  assert.equal(manual.record().app.components.some(c => c.type === 'text'), true);
  assert.equal(manual.writes(), 0);
  manual.send('PREVIEW');
  manual.send('CONFIRM');
  assert.equal(appTarget(manual.record()), 24);
  assert.equal(manual.record().data, data);

  class Element extends EventTarget {
    constructor(tag) { super(); this.tag = tag; }
    children = [];
    attrs = new Map();
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attrs.set(key, value); }
    get valueAsNumber() { return Number(this.value); }
  }
  const page = new Element('main');
  const find = (tag, root = page) => [...(root.tag === tag ? [root] : []),
    ...root.children.flatMap(child => child instanceof Element ? find(tag, child) : [])];
  const versionControl = label => find('button').find(el => el.attrs.get('aria-label') === label);
  const click = (text, attribute) => {
    const el = find('button').find(button => attribute ? button.attrs.get(attribute) === text : button.children.includes(text));
    assert.ok(el && !el.disabled, text);
    el.dispatchEvent(new Event('click'));
  };
  const tab = (input, modifiers) => {
    const event = Object.assign(new Event('keydown', {cancelable: true}), {key: 'Tab', ...modifiers});
    input.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const savedDocument = globalThis.document;
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let officialText = JSON.stringify(latest), saved = 0;
  globalThis.document = {querySelector: () => page, createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag)};
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: key => key === 'note-next-wish-official-v1' ? officialText : null,
    setItem: (_, value) => { officialText = value; saved++; },
  }});
  try {
    await import('../web/wish.js');
    const entries = find('div').find(element => element.className === 'entries');
    assert.deepEqual(find('button', entries).map(button => button.children.at(-1)), ['说', '写']);
    assert.ok(versionControl('导入作品'));
    assert.ok(versionControl('分享作品'));
    click('写');
    let input = find('input')[0];
    const compare = '对比版本 3', restore = '切换到版本 3';
    const editWish = value => { input.value = value; input.dispatchEvent(new Event('input')); };
    editWish('尚未提交的愿望');
    assert.equal(versionControl(compare).disabled, true);
    assert.equal(versionControl(restore).disabled, true);
    assert.equal(input.value, '尚未提交的愿望');
    assert.equal(saved, 0);
    editWish(input.defaultValue);
    assert.equal(versionControl(compare).disabled, false);
    assert.equal(versionControl(restore).disabled, false);
    assert.equal(tab(input, {shiftKey: true}), false);
    assert.equal(tab(input), true);
    assert.equal(input.value, '目标加一杯');
    assert.equal(versionControl(compare).disabled, true);
    assert.equal(tab(input), false);
    find('form')[0].dispatchEvent(new Event('submit', {cancelable: true}));
    click('目标减一杯');
    click('对比版本 3', 'aria-label');
    assert.equal(find('button').some(button => button.children.includes('确认保存')), false);
    click('试按');
    click('改前');
    assert.equal(saved, 0);
    click('返回编辑');
    click('切换到版本 3', 'aria-label');
    assert.equal(JSON.parse(officialText).last_green_rev, 3);
    click('手动编辑');
    input = find('input').find(el => el.type === 'number');
    input.value = '16';
    find('form').find(form => find('input', form).includes(input)).dispatchEvent(new Event('submit', {cancelable: true}));
    click('预览');
    click('确认保存');
    assert.equal(appTarget(JSON.parse(officialText)), 16);
    assert.equal(JSON.parse(officialText).data, data);
    assert.equal(saved, 2);
  } finally {
    if (savedDocument === undefined) delete globalThis.document;
    else globalThis.document = savedDocument;
    if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage);
    else delete globalThis.localStorage;
  }
  assert.equal(requests, 0);
  console.log('ok wish page: capsules, Tab and normal focus traversal, one-click version switch, manual target and explicit save; 0 network calls');
  console.log('V2.2 M7 PASS: offline green history, isolated trial and deterministic tweaks.');
} finally {
  globalThis.fetch = fetchBefore;
}
