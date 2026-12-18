import {createUnifiedRuntime} from './runtime.mjs';
import {validateApp, validateRuntime} from './validate.mjs';

const clone = structuredClone;
const same = (a, b) => a === b || (a && b && typeof a === 'object' && typeof b === 'object' &&
  Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(key => Object.hasOwn(b, key) && same(a[key], b[key])));

function compatible(app, original) {
  validateRuntime(validateApp(app), 'note-next', '1.0.0');
  for (const key of ['id', 'targets', 'stateSchema', 'capabilities']) {
    if (!same(app[key], original[key])) throw new Error('Incompatible local proposal');
  }
  const bounds = value => Object.fromEntries(Object.entries(value.params).map(([key, {type, min, max}]) => [key, {type, min, max}]));
  if (!same(bounds(app), bounds(original))) throw new Error('Incompatible local parameters');
  return app;
}

function openPreview(app, data, clock, params) {
  if (params) data = JSON.stringify({...JSON.parse(data), params});
  const sandbox = {data, clock};
  sandbox.runtime = createUnifiedRuntime(app, {
    now: () => clock,
    load: () => sandbox.data,
    save: (_id, value) => { sandbox.data = value; }
  });
  return sandbox;
}

export function createLocalAgent({seed, store, now}) {
  const base = compatible(clone(seed), seed);
  let phase = 'blank', error = null, original, draft, preview, side, voiceId = 0, selection = null, trial = false;
  let lastSaved, previewParams;

  function read() {
    const record = clone(store.read());
    if (record === null) return null;
    if (!record || (record.data !== null && typeof record.data !== 'string') || !Object.hasOwn(record, 'previous')) {
      throw new Error('Invalid official record');
    }
    compatible(record.app, base);
    if (record.previous !== null) compatible(record.previous, base);
    return record;
  }

  const before = () => original?.app ?? base;
  function leave() {
    phase = 'blank';
    original = draft = preview = side = lastSaved = previewParams = undefined;
    trial = false;
    selection = error = null;
  }

  function open(mode) {
    try {
      original = read();
      draft = clone(before());
      error = null;
      phase = mode;
      if (mode === 'voice') voiceId++;
    } catch {
      error = 'read';
    }
  }

  function edit(change, failure = 'edit') {
    const candidate = clone(draft);
    try {
      const next = change(candidate);
      draft = compatible(next, before());
      error = null;
      return true;
    } catch {
      error = failure;
      return false;
    }
  }

  function wish(text) {
    return edit(app => {
      app.components.find(c => c.type === 'header').text = text.trim();
      return app;
    }, 'wish');
  }

  function commit(undo) {
    try {
      const current = read();
      if (!same(current, undo ? lastSaved : original)) {
        error = 'conflict';
        return;
      }
      const next = undo
        ? {app: current.previous, data: current.data, previous: null}
        : {app: draft, data: current?.data ?? null, previous: before()};
      store.write(clone(next));
      lastSaved = next;
      phase = undo ? 'restored' : 'saved';
      original = draft = preview = side = previewParams = undefined;
      trial = false;
      selection = error = null;
    } catch {
      error = undo ? 'undo' : 'write';
    }
  }

  function dispatch(event) {
    const {type} = event;
    if (type === 'CANCEL' || type === 'CLOSE') {
      leave();
      return view();
    }
    switch (phase) {
      case 'blank':
        if (type === 'SAY' || type === 'WRITE') open(type === 'SAY' ? 'voice' : 'draft');
        break;
      case 'voice':
        if (type === 'SWITCH_TO_WRITE') {
          error = null;
          phase = 'draft';
        } else if (type === 'RETRY_VOICE' && error) {
          voiceId++;
          error = null;
        } else if (event.id === voiceId && !error && type === 'VOICE_ERROR') {
          error = 'voice';
        } else if (event.id === voiceId && !error && type === 'VOICE_RESULT' && wish(event.text)) {
          phase = 'draft';
        }
        break;
      case 'draft':
        if (type === 'SELECT' && Number.isInteger(event.index) && draft.components[event.index]) {
          selection = event.index;
          error = null;
        } else if (type === 'MOVE' && selection !== null && (event.delta === -1 || event.delta === 1)) {
          const to = selection + event.delta;
          if (draft.components[to] && edit(app => {
            [app.components[selection], app.components[to]] = [app.components[to], app.components[selection]];
            return app;
          })) selection = to;
        } else if (type === 'ADD_TEXT' && !draft.components.some(c => c.type === 'text')) {
          if (edit(app => {
            app.components.push({type: 'text', text: '说明'});
            return app;
          })) selection = draft.components.length - 1;
        } else if (type === 'REMOVE_TEXT' && draft.components[selection]?.type === 'text') {
          if (edit(app => { app.components.splice(selection, 1); return app; })) selection = null;
        } else if (type === 'LABEL' && selection !== null) {
          edit(app => {
            const c = app.components[selection];
            c[Object.hasOwn(c, 'text') ? 'text' : 'label'] = event.text;
            return app;
          });
        } else if (type === 'PARAM' && Object.hasOwn(draft.params, event.key)) {
          edit(app => {
            app.params[event.key].default = event.value;
            return app;
          });
        } else if (type === 'ACTION' && Number.isInteger(event.index)) {
          edit(app => {
            const item = app.components.find(c => c.type === 'actionList').items[event.index];
            item.label = event.label;
            item.action = event.action;
            return app;
          });
        } else if (type === 'WISH') {
          wish(event.text);
        } else if (type === 'PROPOSAL') {
          if (edit(() => clone(event.app), 'proposal')) selection = null;
        } else if (type === 'PREVIEW') {
          try {
            preview = openPreview(draft, original?.data ?? null, now());
            previewParams = original?.data == null ? {} : undefined;
            trial = false;
            side = 'after';
            error = null;
            phase = 'preview';
          } catch {
            error = 'preview';
          }
        }
        break;
      case 'preview':
        if (type === 'BACK') {
          preview = side = previewParams = undefined;
          error = null;
          phase = 'draft';
        } else if (type === 'SIDE' && (event.side === 'before' || event.side === 'after') && event.side !== side) {
          try {
            const app = event.side === 'before' ? before() : draft;
            let params;
            if (trial && previewParams) {
              previewParams[side] = JSON.parse(preview.data).params;
              params = previewParams[event.side] ??
                Object.fromEntries(Object.entries(app.params).map(([key, param]) => [key, param.default]));
            }
            preview = openPreview(app, trial ? preview.data : original?.data ?? null, preview.clock, params);
            side = event.side;
            error = null;
          } catch {
            error = 'preview';
          }
        } else if (type === 'TRY' && ['up', 'down', 'ok'].includes(event.key)) {
          if (preview.runtime.key(event.key) && event.key === 'ok') trial = true;
        } else if (type === 'CONFIRM') {
          commit(false);
        }
        break;
      case 'saved':
        if (type === 'UNDO') commit(true);
        break;
    }
    return view();
  }

  function view() {
    const result = {phase, error};
    if (phase === 'voice') result.voiceId = voiceId;
    if (phase === 'draft') Object.assign(result, {draft: clone(draft), selection});
    if (phase === 'preview') Object.assign(result, {
      side, screen: preview.runtime.screen(), day: JSON.parse(preview.data).lastDate, trial
    });
    return result;
  }

  return {dispatch, view};
}
