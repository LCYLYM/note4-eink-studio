var game = createGameRuntime({ui: ui, store: store, step_ms: 100});
var SLOT = 'sokoban_v1';
var progress, active, titleChoice, frames = 0, lastRect = null;

function emptyProgress() {
  return {resume: 0, best: [0, 0, 0]};
}

function loadProgress() {
  try {
    var saved = JSON.parse(game.store.get(SLOT)), p = emptyProgress();
    if (!saved || !Array.isArray(saved.best)) return p;
    for (var i = 0; i < p.best.length; i++) {
      var n = saved.best[i];
      if (typeof n !== 'number' || n < 1 || n > 1000000 || n % 1) break;
      p.best[i] = n;
      p.resume = Math.min(i + 1, levels.length - 1);
    }
    return p;
  } catch (e) {
    return emptyProgress();
  }
}

function newLevel(index) {
  var rows = levels[index], width = rows[0].length, box = [], player = -1;
  for (var y = 0; y < rows.length; y++) {
    for (var x = 0; x < width; x++) {
      var i = y * width + x, tile = rows[y].charAt(x);
      box[i] = tile === '$';
      if (tile === '@') player = i;
    }
  }
  return {index: index, rows: rows, width: width, box: box, player: player, moves: 0, history: [], choice: 0};
}
