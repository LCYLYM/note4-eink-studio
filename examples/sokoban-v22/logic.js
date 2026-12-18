var directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function neighbor(s, pos, dir) {
  var x = pos % s.width + dir[0], y = Math.floor(pos / s.width) + dir[1];
  if (x < 0 || x >= s.width || y < 0 || y >= s.rows.length || s.rows[y].charAt(x) === '#') return -1;
  return y * s.width + x;
}

function stepLevel(s, dir) {
  var to = neighbor(s, s.player, dir), pushed = -1;
  if (to < 0) return [];
  if (s.box[to]) {
    pushed = neighbor(s, to, dir);
    if (pushed < 0 || s.box[pushed]) return [];
  }
  var before = {player: s.player, from: to, to: pushed};
  if (s.history.length === 128) s.history.shift();
  s.history.push(before);
  s.player = to;
  s.moves++;
  if (pushed < 0) return [before.player, to];
  s.box[to] = false;
  s.box[pushed] = true;
  return [before.player, to, pushed];
}

function undoLevel(s) {
  var before = s.history.pop();
  if (!before) return [];
  s.player = before.player;
  s.moves--;
  if (before.to < 0) return [before.player, before.from];
  s.box[before.from] = true;
  s.box[before.to] = false;
  return [before.player, before.from, before.to];
}

function isCleared(s) {
  for (var i = 0; i < s.box.length; i++) {
    if (s.box[i] && s.rows[Math.floor(i / s.width)].charAt(i % s.width) !== '.') return false;
  }
  return true;
}

function recordBest(saved, index, moves) {
  var best = saved.best.slice();
  if (!best[index] || moves < best[index]) best[index] = moves;
  return {best: best, resume: Math.max(saved.resume, Math.min(index + 1, levels.length - 1))};
}
