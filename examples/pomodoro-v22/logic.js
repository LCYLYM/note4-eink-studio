function on_start() {
  loadProgress();
  ui.tick(1000);
  draw();
}

function resetTimer(next) {
  preset = next;
  remaining = data.presets[preset] * 60000;
  deadline = null;
  if (scene === 0) drawTimer();
}

function updateTimer(now) {
  if (deadline === null) return false;
  var before = Math.ceil(remaining / 1000);
  remaining = Math.max(0, deadline - now);
  if (!remaining) {
    deadline = null;
    refreshDay();
    stats.rounds++;
    stats.minutes += data.presets[preset];
    saveProgress();
  }
  return before !== Math.ceil(remaining / 1000);
}

function toggleTimer() {
  var now = Date.now();
  if (deadline !== null) {
    updateTimer(now);
    deadline = null;
  } else {
    if (!remaining) remaining = data.presets[preset] * 60000;
    deadline = now + remaining;
  }
  drawTimer();
}

function on_tick() {
  var previousDay = stats.day, previousRounds = stats.rounds;
  refreshDay();
  var changed = updateTimer(Date.now());
  if (scene === 0 && changed) {
    if (deadline === null) drawTimer();
    else drawClock();
  }
  if (scene === 2 && (previousDay !== stats.day || previousRounds !== stats.rounds)) drawStats();
}

function selectScene(next) {
  if (next !== scene) {
    scene = next;
    draw();
  }
}

function useTask() {
  if (cursor < tasks.length) tasks[cursor] = !tasks[cursor];
  else if (tasks.length < data.tasks.length) tasks.push(false);
  else return;
  saveProgress();
  drawTasks();
}

function on_key(key) {
  if (key === 'long_ok') return selectScene((scene + 1) % 3);
  if (scene === 0) {
    if (key === 'up') resetTimer((preset + 2) % 3);
    if (key === 'down') {
      if (preset === data.presets.length - 1) return selectScene(1);
      resetTimer(preset + 1);
    }
    if (key === 'ok') toggleTimer();
    if (key === 'back') resetTimer(preset);
  } else if (scene === 1) {
    var rows = Math.min(tasks.length + 1, data.tasks.length);
    if (key === 'ok') return useTask();
    if (key === 'down' && cursor === rows - 1) return selectScene(2);
    if (key === 'up' || key === 'down') {
      var next = (cursor + rows + (key === 'up' ? -1 : 1)) % rows;
      if (next !== cursor) { cursor = next; drawTasks(); }
    }
  }
  if (scene === 2 && key === 'ok') return selectScene(0);
  if (scene !== 0 && key === 'back') selectScene(0);
}

function on_touch(gesture, x, y) {
  if (gesture !== 'tap') return;
  if (y < 46) return selectScene(Math.min(2, Math.floor(x / 133)));
  if (scene === 0 && y >= 184 && y < 226) resetTimer(Math.min(2, Math.floor(x / 133)));
  if (scene === 0 && y >= 242 && y < 282) {
    if (x < 135) toggleTimer();
    else if (x >= 265) resetTimer(preset);
    else if (preset === data.presets.length - 1) selectScene(1);
    return;
  }
  if (scene === 1 && y >= 66 && y < 66 + 38 * data.tasks.length) {
    var row = Math.floor((y - 66) / 38);
    if (row <= tasks.length) { cursor = row; useTask(); }
  }
}
