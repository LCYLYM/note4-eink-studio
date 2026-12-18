var offsets = [1, WIDTH, -1, -WIDTH];

function remember() {
  history.push(copy(active));
  if (history.length > 12) history.shift();
}

function play(command) {
  var scene = game.scene.current();
  if (scene !== 'floor') {
    begin(0, HP, 0);
    renderScene();
    return;
  }
  if (command === 4 || command === 5) {
    if (command === 4 && !history.length) return;
    active = command === 4 ? history.pop() : copy(entry);
    if (command === 5) history = [];
    renderScene();
    return;
  }
  if (!active.hp) return;
  var from = active.pos, to = from + offsets[command], tile = active.tiles[to];
  if (!tile || tile === '#' || (tile === 'D' && !active.keys)) return;
  remember();
  if (tile === 'E') {
    active.enemies[to] -= ATK;
    if (active.enemies[to] > 0) active.hp = Math.max(0, active.hp - (floor + 1));
    else {
      delete active.enemies[to];
      active.tiles[to] = '.';
      active.score += 10;
      active.pos = to;
    }
  } else {
    active.pos = to;
    if (tile === 'K') active.keys++;
    if (tile === 'D') active.keys--;
    if (tile === 'P') active.hp = Math.min(HP, active.hp + 4);
    if (tile === '>' || 'KDP'.indexOf(tile) >= 0) active.tiles[to] = '.';
  }
  if (tile === '>') {
    var score = active.score + 15;
    if (floor + 1 < levels.length) {
      progress.floor = Math.max(progress.floor, floor + 2);
      begin(floor + 1, active.hp, score);
    } else {
      active.score = score;
      progress.score = Math.max(progress.score, score);
      game.scene.replace('victory');
    }
    game.store.set('dungeon', JSON.stringify(progress));
    renderScene();
    return;
  }
  cell(from);
  cell(to);
  statusLine();
  game.ui.flush();
}
