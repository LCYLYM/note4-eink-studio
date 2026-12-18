var TILE = 28, BX = 74, BY = 67, BAR = 252;
var labels = ['右', '下', '左', '上', '撤销', '重开'];

function cell(pos) {
  var x = BX + (pos % WIDTH) * TILE, y = BY + Math.floor(pos / WIDTH) * TILE;
  var tile = active.tiles[pos];
  ui.rect(x, y, TILE - 1, TILE - 1, 15);
  if (tile === '#') ui.rect(x + 1, y + 1, 26, 26, 2);
  else if (tile === 'E') {
    ui.rect(x + 5, y + 7, 17, 9, 2);
    ui.rect(x + 5, y + 19, active.enemies[pos] * 4, 3, 0);
  } else if (tile === 'K') {
    ui.rect(x + 5, y + 10, 8, 8, 0); ui.rect(x + 12, y + 13, 12, 3, 0);
  } else if (tile === 'D') {
    ui.rect(x + 6, y + 4, 15, 20, 5); ui.rect(x + 16, y + 13, 3, 3, 15);
  } else if (tile === 'P') {
    ui.rect(x + 5, y + 11, 17, 5, 0); ui.rect(x + 11, y + 5, 5, 17, 0);
  } else if (tile === '>') {
    for (var i = 0; i < 3; i++) ui.rect(x + 5 + i * 5, y + 18 - i * 5, 8, 3, 0);
  }
  if (active.pos === pos) ui.rect(x + 8, y + 8, 12, 12, 0);
  game.ui.dirty(x, y, TILE, TILE);
}

function statusLine() {
  ui.rect(70, 34, 266, 25, 15);
  ui.text(74, 36, '血 ' + active.hp + '  钥 ' + active.keys + '  分 ' + active.score, 1, 0);
  game.ui.dirty(70, 34, 266, 25);
}

function control(i) {
  var x = 8 + 64 * i;
  ui.text(x + 8, BAR + 4, labels[i], 1, 0);
  underline(i);
}

function underline(i) {
  var x = 13 + 64 * i, y = BAR + 29;
  ui.rect(x, y, 50, 3, choice === i ? 0 : 15);
  game.ui.dirty(x, y, 50, 3);
}

function renderScene() {
  ui.clear(15);
  var scene = game.scene.current();
  if (scene === 'floor') {
    ui.text(74, 8, '地牢 ' + (floor + 1) + ' / 3', 1, 0);
    statusLine();
    for (var i = 0; i < active.tiles.length; i++) cell(i);
    for (var col = 1; col <= WIDTH; col++) ui.rect(BX + col * TILE - 1, BY, 1, 5 * TILE, 10);
    for (var row = 1; row <= 5; row++) ui.rect(BX, BY + row * TILE - 1, WIDTH * TILE, 1, 10);
    for (var j = 0; j < labels.length; j++) control(j);
  } else {
    ui.text(112, 59, scene === 'victory' ? '地牢通关' : '迷你地牢', 2, 0);
    ui.text(98, 129, '最深 ' + progress.floor + ' 层  最高 ' + progress.score, 1, 0);
    if (scene === 'victory') ui.text(118, 177, '本次得分 ' + active.score, 1, 0);
    ui.text(109, 232, '确定或点击开始', 1, 0);
  }
  game.ui.dirty(0, 0, 400, 300);
  game.ui.flush();
}

function on_start() {
  game = createGameRuntime({ui: ui, store: store});
  progress = readProgress();
  active = null;
  floor = 0;
  game.scene.push('title');
  renderScene();
}

function on_key(key) {
  if (game.scene.current() !== 'floor') {
    if (key === 'ok') play(0);
    return;
  }
  if (key === 'up' || key === 'down') {
    var before = choice;
    choice = (choice + (key === 'down' ? 1 : labels.length - 1)) % labels.length;
    underline(before); underline(choice);
    game.ui.flush();
  } else if (key === 'ok') play(choice);
  else if (key === 'back') play(4);
  else if (key === 'long_ok') play(5);
}

function on_touch(kind, x, y, endX, endY) {
  if (game.scene.current() !== 'floor') { if (kind === 'tap') play(0); return; }
  if (kind === 'tap' && y >= BAR && x >= 8 && x < 392) play(Math.floor((x - 8) / 64));
  if (kind === 'drag') {
    var dx = endX - x, dy = endY - y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= 16) play(Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3));
  }
}

function on_playtest_state() {
  return JSON.stringify({
    scene: game.scene.current(), floor: floor + 1, hp: active ? active.hp : 0, keys: active ? active.keys : 0,
    score: active ? active.score : 0, pos: active ? active.pos : -1, choice: active ? choice : 0,
    bestFloor: progress.floor, bestScore: progress.score
  });
}
