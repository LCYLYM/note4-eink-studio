function renderClock() {
  var seconds = Math.ceil(remaining / 1000);
  var min = Math.floor(seconds / 60), sec = seconds % 60;
  ui.rect(100, 70, 200, 104, 15);
  ui.text(124, 81, (min < 10 ? '0' : '') + min + ':' + (sec < 10 ? '0' : '') + sec, 3, 0);
  ui.text(155, 146, deadline !== null ? '专注中' : remaining ? '已停止' : '已完成', 1, 0);
}

function renderTimer() {
  ui.rect(14, 57, 372, 225, 15);
  renderClock();
  for (var i = 0; i < data.presets.length; i++) {
    ui.text(38 + i * 133, 190, data.presets[i] + ' 分', 1, 0);
    if (i === preset) ui.rect(37 + i * 133, 217, 52, 3, 0);
  }
  ui.text(49, 249, deadline !== null ? '暂停' : '开始', 1, 0);
  if (preset === data.presets.length - 1) ui.text(140, 249, '下键看清单', 1, 0);
  ui.text(277, 249, '重置', 1, 0);
}

function renderTasks() {
  ui.rect(14, 56, 372, 232, 15);
  for (var i = 0; i < Math.min(tasks.length + 1, data.tasks.length); i++) {
    var y = 66 + 38 * i;
    var label = i === tasks.length ? '添加：' + data.tasks[i] : (tasks[i] ? '已完成 ' : '待完成 ') + data.tasks[i];
    if (i === cursor) ui.rect(20, y + 5, 5, 21, 0);
    ui.text(35, y + 3, label, 1, 0);
  }
  if (cursor === Math.min(tasks.length + 1, data.tasks.length) - 1) ui.text(35, 263, '下键看统计', 1, 0);
}

function renderStats() {
  ui.rect(14, 56, 372, 215, 15);
  ui.text(35, 78, '今日完成', 1, 0);
  ui.text(35, 115, String(stats.rounds) + ' 轮', 2, 0);
  ui.text(35, 183, '专注分钟', 1, 0);
  ui.text(35, 220, String(stats.minutes) + ' 分', 2, 0);
  ui.text(226, 248, '确定返回计时', 1, 0);
}

function submitRegion(x, y, w, h) {
  if (typeof ui.dirty === 'function') ui.dirty(x, y, w, h);
  else ui.present();
}

function drawTimer() { renderTimer(); submitRegion(14, 57, 372, 225); }
function drawClock() { renderClock(); submitRegion(100, 70, 200, 104); }
function drawTasks() { renderTasks(); submitRegion(14, 56, 372, 232); }
function drawStats() { renderStats(); submitRegion(14, 56, 372, 215); }

function draw() {
  ui.clear(15);
  var labels = ['计时', '清单', '今日'];
  for (var i = 0; i < labels.length; i++) {
    ui.text(33 + 133 * i, 12, labels[i], 1, 0);
    if (i === scene) ui.rect(33 + 133 * i, 40, 50, 3, 0);
  }
  if (scene === 0) renderTimer();
  else if (scene === 1) renderTasks();
  else renderStats();
  ui.present();
}
