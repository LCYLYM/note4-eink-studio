var TILE = 32, BOARD_Y = 66, BAR_Y = 264;
var controls = ['右', '下', '左', '上', '撤销', '重开'];

function boardX() { return (400 - active.width * TILE) / 2; }
function submit() { lastRect = game.ui.flush(); }

function cell(pos) {
  var col = pos % active.width, row = Math.floor(pos / active.width);
  var x = boardX() + col * TILE, y = BOARD_Y + row * TILE;
  var tile = active.rows[row].charAt(col);
  ui.rect(x, y, TILE, TILE, 15);
  if (tile === '#') ui.rect(x + 1, y + 1, 30, 30, 0);
  else {
    ui.rect(x + 31, y, 1, TILE, 10);
    ui.rect(x, y + 31, TILE, 1, 10);
    if (tile === '.') ui.rect(x + 12, y + 12, 8, 8, 0);
    if (active.box[pos]) {
      ui.rect(x + 4, y + 4, 24, 24, 0);
      ui.rect(x + 8, y + 8, 16, 16, 15);
      if (tile === '.') ui.rect(x + 12, y + 12, 8, 8, 0);
    }
    if (active.player === pos) {
      ui.rect(x + 7, y + 11, 18, 10, 0);
      ui.rect(x + 11, y + 7, 10, 18, 0);
    }
  }
  game.ui.dirty(x, y, TILE, TILE);
}

function movesLine() {
  ui.rect(214, 24, 172, 27, 15);
  ui.text(224, 29, '步数 ' + active.moves, 1, 0);
  game.ui.dirty(214, 24, 172, 27);
}

function control(i) {
  var x = 8 + 64 * i;
  ui.rect(x, BAR_Y, 60, 31, 15);
  if (active.choice === i) ui.rect(x + 4, BAR_Y + 27, 52, 3, 0);
  ui.text(x + (i < 4 ? 21 : 12), BAR_Y + 7, controls[i], 1, 0);
  game.ui.dirty(x, BAR_Y, 60, 31);
}

function renderScene() {
  var scene = game.scene.current(), i;
  ui.clear(15);
  if (scene === 'title') {
    ui.text(151, 58, '推箱子', 2, 0);
    ui.text(84, 116, '把箱子推进目标', 1, 0);
    for (i = 0; i <= progress.resume; i++) {
      ui.text(45 + 116 * i, 170, '第' + (i + 1) + '关', 1, 0);
      if (i === titleChoice) ui.rect(39 + 116 * i, 194, 68, 3, 0);
    }
    ui.text(92, 234, '确认开始 · 点击关卡', 1, 0);
  } else if (scene === 'level') {
    ui.text(20, 29, '第' + (active.index + 1) + '关', 1, 0);
    movesLine();
    for (i = 0; i < active.box.length; i++) cell(i);
    for (i = 0; i < controls.length; i++) control(i);
  } else if (scene === 'cleared') {
    ui.text(136, 68, '本关通过', 2, 0);
    ui.text(104, 140, '本次步数 ' + active.moves, 1, 0);
    ui.text(104, 175, '最佳步数 ' + progress.best[active.index], 1, 0);
    ui.text(104, 234, '确认或点击进入下一关', 1, 0);
  } else {
    ui.text(136, 48, '三关通关', 2, 0);
    for (i = 0; i < levels.length; i++) ui.text(104, 112 + 30 * i, '第' + (i + 1) + '关最佳 ' + progress.best[i] + ' 步', 1, 0);
    ui.text(104, 234, '确认或点击返回标题', 1, 0);
  }
  game.ui.dirty(0, 0, 400, 300);
  submit();
}

function showTitle() {
  progress = loadProgress();
  titleChoice = progress.resume;
  active = null;
  game.scene.replace('title');
  renderScene();
}

function startLevel(index) {
  active = newLevel(index);
  game.scene.replace('level');
  renderScene();
}

function finishLevel() {
  progress = recordBest(progress, active.index, active.moves);
  game.store.set(SLOT, JSON.stringify({best: progress.best}));
  if (active.index === levels.length - 1) game.scene.replace('summary');
  else game.scene.push('cleared');
  renderScene();
}

function confirmScene() {
  var scene = game.scene.current();
  if (scene === 'title') startLevel(titleChoice);
  else if (scene === 'cleared') {
    game.scene.pop();
    startLevel(active.index + 1);
  } else if (scene === 'summary') showTitle();
}

function command(index) {
  if (index === 5) {
    startLevel(active.index);
    return;
  }
  var touched = index === 4 ? undoLevel(active) : stepLevel(active, directions[index]);
  if (!touched.length) return;
  if (isCleared(active)) {
    finishLevel();
    return;
  }
  for (var i = 0; i < touched.length; i++) cell(touched[i]);
  movesLine();
  submit();
}

function on_start() {
  showTitle();
  ui.tick(100);
}

function on_tick(dt_ms) {
  lastRect = null;
  game.advance(dt_ms, function() { frames++; });
}

function on_key(key) {
  lastRect = null;
  var scene = game.scene.current(), delta = key === 'up' ? -1 : key === 'down' ? 1 : 0;
  if (scene === 'title' && delta && progress.resume > 0) {
    var count = progress.resume + 1;
    titleChoice = (titleChoice + delta + count) % count;
    renderScene();
  } else if (scene !== 'level') {
    if (key === 'ok') confirmScene();
  } else if (delta) {
    var old = active.choice;
    active.choice = (old + delta + controls.length) % controls.length;
    control(old);
    control(active.choice);
    submit();
  } else if (key === 'ok') command(active.choice);
}

function on_touch(kind, x, y, endX, endY) {
  lastRect = null;
  var scene = game.scene.current();
  if (scene !== 'level') {
    if (kind !== 'tap') return;
    if (scene === 'title' && y >= 158 && y < 207) {
      var pick = Math.floor((x - 24) / 116);
      if (pick < 0 || pick > progress.resume) return;
      titleChoice = pick;
    }
    confirmScene();
    return;
  }
  if (kind === 'tap' && y >= BAR_Y && y < BAR_Y + 31 && x >= 8 && x < 392) {
    command(Math.floor((x - 8) / 64));
    return;
  }
  var col = Math.floor((x - boardX()) / TILE), row = Math.floor((y - BOARD_Y) / TILE);
  if (col < 0 || row < 0 || col >= active.width || row >= active.rows.length) return;
  var dx, dy;
  if (kind === 'drag') {
    dx = endX - x; dy = endY - y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
    else dx = 0;
  } else {
    dx = col - active.player % active.width;
    dy = row - Math.floor(active.player / active.width);
    if (Math.abs(dx) + Math.abs(dy) !== 1) return;
  }
  command(dx > 0 ? 0 : dy > 0 ? 1 : dx < 0 ? 2 : 3);
}

function on_playtest_state() {
  var boxes = [], i;
  if (active) for (i = 0; i < active.box.length; i++) if (active.box[i]) boxes.push(i);
  return JSON.stringify({
    scene: game.scene.current(), level: active ? active.index + 1 : 0, moves: active ? active.moves : 0,
    player: active ? active.player : -1, boxes: boxes.join(','), selected: active ? active.choice : titleChoice,
    best1: progress.best[0], best2: progress.best[1], best3: progress.best[2], resume: progress.resume + 1,
    frames: frames, dirty: lastRect ? lastRect.join(',') : ''
  });
}
