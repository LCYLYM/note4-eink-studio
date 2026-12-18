export const GAME_RUNTIME_SOURCE = String.raw`function createGameRuntime(options) {
  var host = options.ui, storage = options.store, now = options.now || Date.now;
  var step = options.step_ms === undefined ? 100 : options.step_ms, previous = now(), carry = 0;
  if (typeof step !== 'number' || !isFinite(step) || step < 1 || step > 1000 || step % 1) throw Error('Invalid game step duration');
  var pending = null, scenes = [], trialSlots = Object.create(null);
  function slot(key) {
    if (typeof key !== 'string' || !/^[a-z0-9_]{1,16}$/.test(key)) throw Error('Invalid save slot');
    return key;
  }
  return {
    advance: function(dt, update) {
      var time = now(), count = 0;
      if (dt === undefined) dt = Math.max(0, time - previous);
      if (typeof dt !== 'number' || !isFinite(dt) || dt < 0 || dt % 1) throw Error('Invalid elapsed game time');
      previous = time;
      carry += Math.min(dt, step * 8);
      while (carry >= step) { carry -= step; update(step); count++; }
      return count;
    },
    ui: {
      dirty: function(x, y, w, h) {
        function integer(n) { return typeof n === 'number' && isFinite(n) && n % 1 === 0; }
        if (!integer(x) || !integer(y) || !integer(w) || !integer(h) ||
            x < 0 || y < 0 || w < 1 || h < 1 || x + w > 400 || y + h > 300) throw Error('Invalid dirty rectangle');
        if (!pending) pending = [x, y, x + w, y + h];
        else pending = [Math.min(x, pending[0]), Math.min(y, pending[1]), Math.max(x + w, pending[2]), Math.max(y + h, pending[3])];
      },
      flush: function() {
        if (!pending) return null;
        var rect = [pending[0], pending[1], pending[2] - pending[0], pending[3] - pending[1]];
        if (typeof host.dirty === 'function') host.dirty(rect[0], rect[1], rect[2], rect[3]);
        else host.present();
        pending = null;
        return rect;
      }
    },
    scene: {
      current: function() { return scenes.length ? scenes[scenes.length - 1] : null; },
      push: function(value) { if (scenes.length >= 8) throw Error('Game scene stack is full'); scenes.push(value); return value; },
      pop: function() { return scenes.length ? scenes.pop() : null; },
      replace: function(value) { if (scenes.length) scenes[scenes.length - 1] = value; else scenes.push(value); return value; }
    },
    store: {
      get: function(key) {
        key = slot(key);
        if (!options.trial) return storage.get(key);
        if (!Object.prototype.hasOwnProperty.call(trialSlots, key)) trialSlots[key] = storage.get(key);
        return trialSlots[key];
      },
      set: function(key, value) {
        key = slot(key);
        if (typeof value !== 'string') throw Error('Game saves must be strings');
        if (options.trial) { trialSlots[key] = value; return; }
        return storage.set(key, value);
      }
    }
  };
}`;
