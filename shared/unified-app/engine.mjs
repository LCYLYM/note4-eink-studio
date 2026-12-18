export function createDailyCounter(app, host) {
  'use strict';
  var schema = app.stateSchema;
  var definitions = Object.keys(app.params);
  var rollover;
  var list;
  var data;
  var focusIndex = 0;
  var i;
  var actionNames = Object.keys(app.actions);
  for (i = 0; i < actionNames.length; i++) {
    if (app.actions[actionNames[i]].op === 'crossDayRollover') rollover = app.actions[actionNames[i]];
  }
  for (i = 0; i < app.components.length; i++) {
    if (app.components[i].type === 'actionList') list = app.components[i].items;
  }

  function integer(value, min, max) {
    return typeof value === 'number' && value >= min && value <= max && value === Math.floor(value);
  }

  function today() {
    var now = host.now();
    if (!integer(now, 1600000000000, 8640000000000000)) return null;
    return Math.floor((now + schema.utcOffsetMinutes * 60000) / 86400000);
  }

  function stateError() {
    throw new Error('Invalid or incompatible local app state');
  }

  function fresh() {
    var initialParams = {};
    for (var n = 0; n < definitions.length; n++) initialParams[definitions[n]] = app.params[definitions[n]].default;
    return { version: schema.version, appId: app.id, utcOffsetMinutes: schema.utcOffsetMinutes,
      count: 0, history: [], lastDate: null, undoStack: [], params: initialParams };
  }

  function decode(raw) {
    var value;
    try { value = JSON.parse(raw); } catch (error) { stateError(); }
    if (!value || value.version !== schema.version || value.appId !== app.id ||
        value.utcOffsetMinutes !== schema.utcOffsetMinutes || Object.keys(value).length !== 8 ||
        !integer(value.count, 0, 999) || !(value.lastDate === null || integer(value.lastDate, 0, 100000001)) ||
        !Array.isArray(value.history) || value.history.length > schema.historyLimit ||
        !Array.isArray(value.undoStack) || value.undoStack.length > 99 ||
        !value.params || Object.keys(value.params).length !== definitions.length) stateError();
    var n, key, item, previous = -1;
    for (n = 0; n < definitions.length; n++) {
      key = definitions[n];
      if (!integer(value.params[key], app.params[key].min, app.params[key].max)) stateError();
    }
    for (n = 0; n < value.history.length; n++) {
      item = value.history[n];
      if (!item || Object.keys(item).length !== 3 || !integer(item.date, previous + 1, value.lastDate - 1) ||
          !integer(item.count, 0, 999) || !integer(item.target, 1, 999)) stateError();
      previous = item.date;
    }
    for (n = 0; n < value.undoStack.length; n++) {
      if (value.undoStack[n] < 0 || value.undoStack[n] !== value.count - value.undoStack.length + n) stateError();
    }
    return value;
  }

  function apply(value, action) {
    switch (action.op) {
      case 'crossDayRollover':
        var date = today();
        if (date === null || (value.lastDate !== null && date <= value.lastDate)) return false;
        if (value.lastDate !== null) {
          value.history.push({ date: value.lastDate, count: value.count, target: value.params[schema.targetParam] });
          if (value.history.length > schema.historyLimit) value.history.shift();
          value.count = 0;
          value.undoStack = [];
        }
        value.lastDate = date;
        return true;
      case 'increment':
        if (value.count === 999) return false;
        value.undoStack.push(value.count++);
        if (value.undoStack.length > 99) value.undoStack.shift();
        return true;
      case 'undo':
        if (!value.undoStack.length) return false;
        value.count = value.undoStack.pop();
        return true;
      case 'setParam':
        var param = app.params[action.param];
        var next = Math.max(param.min, Math.min(param.max, value.params[action.param] + action.delta));
        if (value.params[action.param] === next) return false;
        value.params[action.param] = next;
        return true;
      case 'save':
        return true;
      default:
        throw new Error('Unsupported action');
    }
  }

  function commit(next) {
    host.save(JSON.stringify(next));
    data = next;
  }

  function startCounter() {
    var raw = host.load();
    var next = raw === null ? fresh() : decode(raw);
    if (apply(next, rollover) || raw === null) commit(next);
    else data = next;
    focusIndex = 0;
  }

  function advance(action) {
    var next = JSON.parse(JSON.stringify(data));
    var changed = apply(next, rollover);
    if (action) changed = apply(next, action) || changed;
    if (changed) commit(next);
    return changed;
  }

  function handleKey(input) {
    if (input === 'ok') return advance(app.actions[list[focusIndex].action]);
    if (input !== 'up' && input !== 'down') return false;
    advance();
    focusIndex = (focusIndex + list.length + (input === 'down' ? 1 : -1)) % list.length;
    return true;
  }

  function buildScreen() {
    var result = { focus: focusIndex, count: data.count, target: data.params[schema.targetParam], blocks: [] };
    for (var n = 0; n < app.components.length; n++) {
      var component = app.components[n];
      result.blocks.push({
        type: component.type,
        text: component.text || component.label || '',
        items: component.type === 'actionList' ? JSON.parse(JSON.stringify(list)) : null
      });
    }
    return result;
  }

  return { start: startCounter, key: handleKey, tick: function () { return advance(); }, screen: buildScreen };
}
