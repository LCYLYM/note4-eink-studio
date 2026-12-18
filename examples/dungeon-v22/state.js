var game, floor, choice, active, entry, history, progress;
var HP = 8, ATK = 2, WIDTH = 9;

function copy(value) { return JSON.parse(JSON.stringify(value)); }

function readProgress() {
  try {
    var saved = JSON.parse(game.store.get('dungeon'));
    if (saved && saved.floor >= 1 && saved.floor <= levels.length && Math.floor(saved.floor) === saved.floor &&
        typeof saved.score === 'number' && saved.score >= 0 && saved.score <= 1000) return saved;
  } catch (e) {}
  return {floor: 1, score: 0};
}

function begin(index, hp, score) {
  floor = index;
  choice = 0;
  var board = levels[index].join('');
  active = {pos: board.indexOf('@'), hp: hp, keys: 0, score: score, tiles: board.replace('@', '.').split(''), enemies: {}};
  for (var i = 0; i < board.length; i++) if (board.charAt(i) === 'E') active.enemies[i] = 2 + index;
  entry = copy(active);
  history = [];
  game.scene.replace('floor');
}
