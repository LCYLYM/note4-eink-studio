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
  if (params && data !== null) data = JSON.stringify({...JSON.parse(data), params});
  const sandbox = {data, clock};
  sandbox.runtime = createUnifiedRuntime(app, {
    now: () => clock,
    load: () => sandbox.data,
    save: (_id, value) => { sandbox.data = value; }
  });
  return sandbox;
}

const defaults = app => Object.fromEntries(Object.entries(app.params).map(([key, param]) => [key, param.default]));

function localSuggestions(app) {
  const target = app.params[app.stateSchema.targetParam];
  return [
    ...(target.default < target.max ? ['目标加一杯'] : []),
    ...(target.default > target.min ? ['目标减一杯'] : []),
    app.components.some(c => c.type === 'text') ? '移除说明' : '添加说明',
  ];
}

function validSuggestions(items) {
  return Array.isArray(items) && items.length <= 3 && new Set(items).size === items.length &&
    items.every(s => typeof s === 'string' && s.trim() === s && s.length > 0 && [...s].length <= 14);
}

export function createLocalAgent({seed, store, now, offlineHistory = false}) {
  const base = compatible(clone(seed), seed);
  let phase = 'blank', error = null, original, draft, preview, side, voiceId = 0, selection = null, trial = false;
  let lastSaved, previewParams, compared, undoRevision;

  function read() {
    const record = clone(store.read());
    if (record === null) return null;
    if (!record || (record.data !== null && typeof record.data !== 'string') || !Object.hasOwn(record, 'previous')) {
      throw new Error('Invalid official record');
    }
    compatible(record.app, base);
    if (record.previous !== null) compatible(record.previous, base);
    if (offlineHistory && (Object.hasOwn(record, 'green_revisions') || Object.hasOwn(record, 'last_green_rev'))) {
      const list = record.green_revisions;
      if (!Array.isArray(list) || list.length < 1 || list.length > 3) throw new Error('Invalid local green history');
      let greatest = 0;
      for (const revision of list) {
        if (!revision || !Number.isSafeInteger(revision.rev) || revision.rev <= greatest ||
            !validSuggestions(revision.next_suggestions)) throw new Error('Invalid local green revision');
        greatest = revision.rev;
        compatible(revision.app, base);
      }
      if (!same(list.find(r => r.rev === record.last_green_rev)?.app, record.app)) throw new Error('Invalid local green pointer');
    }
    return record;
  }

  const before = () => original?.app ?? base;
  const history = record => record === null ? [] : record.green_revisions ??
    (record.previous ? [record.previous, record.app] : [record.app])
      .map((app, index) => ({rev: index + 1, app, next_suggestions: localSuggestions(app)}));
  const activeRev = record => record === null ? null : record.last_green_rev ?? (record.previous ? 2 : 1);
  const after = () => compared?.app ?? draft;

  function suggestions() {
    if (!offlineHistory || phase !== 'draft') return [];
    const available = localSuggestions(draft);
    const saved = history(original).find(r => r.rev === activeRev(original))?.next_suggestions ?? localSuggestions(before());
    return saved.filter(text => available.includes(text));
  }

  function completeSuggestion(text) {
    if (typeof text !== 'string') return null;
    const prefix = text.trim(), items = suggestions();
    if (items.includes(prefix)) return null;
    return items.find(item => item.startsWith(prefix)) ?? null;
  }

  function leave() {
    phase = 'blank';
    original = draft = preview = side = lastSaved = previewParams = compared = undoRevision = undefined;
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
    if (typeof text === 'string' && suggestions().includes(text.trim())) return applySuggestion(text.trim());
    return edit(app => {
      app.components.find(c => c.type === 'header').text = text.trim();
      return app;
    }, 'wish');
  }

  function applySuggestion(text) {
    if (!suggestions().includes(text)) {
      error = 'suggestion';
      return false;
    }
    const applied = edit(app => {
      if (text === '添加说明') app.components.push({type: 'text', text: '说明'});
      else if (text === '移除说明') {
        const index = app.components.findIndex(c => c.type === 'text');
        app.components.splice(index, 1);
      } else app.params[app.stateSchema.targetParam].default += text === '目标加一杯' ? 1 : -1;
      return app;
    });
    if (applied) selection = null;
    return applied;
  }

  function attachRevision(next, current, existing) {
    const list = history(current);
    if (existing && list.some(r => r.rev === existing.rev)) {
      return {...next, last_green_rev: existing.rev, green_revisions: list};
    }
    const rev = (list.at(-1)?.rev ?? 0) + 1;
    if (!Number.isSafeInteger(rev)) throw new Error('Local revision limit');
    const node = {rev, app: next.app, next_suggestions: existing?.next_suggestions ?? localSuggestions(next.app)};
    return {...next, last_green_rev: rev, green_revisions: [...list, node].slice(-3)};
  }

  function commit(undo) {
    try {
      const current = read();
      if (!same(current, undo ? lastSaved : original)) {
        error = 'conflict';
        return;
      }
      let next = undo
        ? {app: offlineHistory ? undoRevision.app : current.previous, data: current.data, previous: null}
        : {app: draft, data: current?.data ?? null, previous: offlineHistory ? null : before()};
      if (offlineHistory) {
        if (!undo) undoRevision = history(current).find(r => r.rev === activeRev(current)) ?? {app: before()};
        next = attachRevision(next, current, undo || same(draft, before()) ? undoRevision : undefined);
      }
      store.write(clone(next));
      lastSaved = next;
      phase = undo ? 'restored' : 'saved';
      original = draft = preview = side = previewParams = compared = undefined;
      trial = false;
      selection = error = null;
    } catch {
      error = undo ? 'undo' : 'write';
    }
  }

  function chooseRevision(rev, switchOfficial) {
    const revision = history(original).find(item => item.rev === rev);
    if (!revision || (switchOfficial && (rev === activeRev(original) || !same(draft, before())))) {
      error = 'revision';
      return;
    }
    if (!switchOfficial) {
      startPreview(revision);
      return;
    }
    try {
      const current = read();
      if (!same(current, original)) {
        error = 'conflict';
        return;
      }
      const next = {...current, app: revision.app, previous: null, last_green_rev: rev, green_revisions: history(current)};
      store.write(clone(next));
      original = next;
      draft = clone(revision.app);
      selection = error = null;
    } catch {
      error = 'write';
    }
  }

  function startPreview(revision) {
    try {
      const app = revision?.app ?? draft, data = original?.data ?? null, clock = now();
      if (offlineHistory && data !== null) openPreview(before(), data, clock);
      preview = openPreview(app, data, clock, offlineHistory ? defaults(app) : undefined);
      previewParams = offlineHistory || original?.data == null ? {} : undefined;
      compared = revision;
      trial = false;
      side = 'after';
      error = null;
      phase = 'preview';
    } catch {
      error = 'preview';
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
        } else if (type === 'PREVIEW') startPreview();
        else if (offlineHistory && type === 'SUGGESTION') applySuggestion(event.text);
        else if (offlineHistory && (type === 'COMPARE_REV' || type === 'SWITCH_REV')) chooseRevision(event.rev, type === 'SWITCH_REV');
        break;
      case 'preview':
        if (type === 'BACK') {
          preview = side = previewParams = compared = undefined;
          error = null;
          phase = 'draft';
        } else if (type === 'SIDE' && (event.side === 'before' || event.side === 'after') && event.side !== side) {
          try {
            const app = event.side === 'before' ? before() : after();
            let params = offlineHistory ? defaults(app) : undefined;
            if (trial && previewParams) {
              previewParams[side] = JSON.parse(preview.data).params;
              params = previewParams[event.side] ?? defaults(app);
            }
            preview = openPreview(app, trial ? preview.data : original?.data ?? null, preview.clock, params);
            side = event.side;
            error = null;
          } catch {
            error = 'preview';
          }
        } else if (type === 'TRY' && ['up', 'down', 'ok'].includes(event.key)) {
          if (preview.runtime.key(event.key) && event.key === 'ok') trial = true;
        } else if (type === 'CONFIRM' && !compared) {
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
    if (phase === 'draft' && offlineHistory) Object.assign(result, {
      last_green_rev: activeRev(original),
      green_revisions: history(original).map(({rev}) => ({rev})).reverse(),
      next_suggestions: suggestions(),
      canSwitchRevision: same(draft, before())
    });
    if (phase === 'preview') Object.assign(result, {
      side, screen: preview.runtime.screen(), day: JSON.parse(preview.data).lastDate, trial
    });
    if (phase === 'preview' && compared) result.compared_rev = compared.rev;
    return result;
  }

  return {dispatch, view, completeSuggestion};
}
