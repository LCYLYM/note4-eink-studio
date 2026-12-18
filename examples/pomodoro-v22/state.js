var scene = 0, preset = 0, remaining = data.presets[0] * 60000, deadline = null;
var cursor = 0, tasks = [], stats = {day: null, rounds: 0, minutes: 0};

function currentDay() {
  return Math.floor(Date.now() / 86400000);
}

function refreshDay() {
  var day = currentDay();
  if (stats.day !== day) stats = {day: day, rounds: 0, minutes: 0};
}

function loadProgress() {
  try {
    var saved = JSON.parse(store.get('focus'));
    if (saved && Array.isArray(saved.tasks) && saved.tasks.length <= data.tasks.length &&
        saved.tasks.every(function (done) { return typeof done === 'boolean'; })) tasks = saved.tasks;
    if (saved && saved.stats && saved.stats.day === currentDay() &&
        typeof saved.stats.rounds === 'number' && typeof saved.stats.minutes === 'number') stats = saved.stats;
  } catch (e) {}
  refreshDay();
}

function saveProgress() {
  store.set('focus', JSON.stringify({tasks: tasks, stats: stats}));
}

function on_playtest_state() {
  return JSON.stringify({scene: scene, minutes: data.presets[preset], seconds: Math.ceil(remaining / 1000),
    running: deadline !== null, tasks: tasks.length, done: tasks.filter(function (done) { return done; }).length,
    rounds: stats.rounds, focus: stats.minutes});
}
