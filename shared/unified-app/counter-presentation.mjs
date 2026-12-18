import {displayGlyphs} from './counter-display.mjs';

export function cupLayout(target, width, height) {
  var rows = Math.min(8, Math.ceil(target / 8));
  var columns = Math.max(8, Math.ceil(target / rows));
  var dx = Math.floor(width / columns);
  var dy = Math.min(Math.floor(height / rows), Math.floor(height * 2 / 3));
  return [columns, dx, dy, dx - (dx >= 8 ? Math.floor(dx / 4) : dx >= 4 ? 1 : 0),
    dy - (dy >= 5 ? 2 : 0), rows];
}

export function matchesCupGauge(pixel, count, target, x, y, width, height, white) {
  const [columns, dx, dy, w, h, rows] = cupLayout(target, width, height);
  const base = Math.floor(target / rows), extra = target % rows;
  const fillTop = h > 3 ? 2 : 1;
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const r = Math.floor(row / dy), length = base + (r < extra ? 1 : 0);
    const offset = col - (rows > 1 ? Math.floor((columns - length) * dx / 2) : 0);
    const column = Math.floor(offset / dx), index = r * base + Math.min(r, extra) + column;
    const cx = offset % dx, cy = row % dy, inset = w >= 8 ? 1 : 0;
    const rim = cy === 0 && cx < w;
    const body = cy > 0 && cy < h && cx >= inset && cx < w - inset;
    const ink = r < rows && column >= 0 && column < length && (rim || (body &&
      (cx === inset || cx === w - inset - 1 || cy === h - 1 || (index < count && cy >= fillTop))));
    if (pixel(x + col, y + row) !== (ink ? 0 : white)) return false;
  }
  return true;
}

export function hasWhiteMargins(pixel, width, height, x, top, bottom, white) {
  return hasWhiteGaps(pixel, 0, width, white, [[0, top], [bottom, height]]) &&
    hasWhiteGaps(pixel, 0, x, white, [[top, bottom]]) &&
    hasWhiteGaps(pixel, width - x, x, white, [[top, bottom]]);
}

export function matchNumberLine(pixel, value, x, y, white, enlarge = false) {
  const scale = coordinate => enlarge ? Math.floor(coordinate * 4 / 3) : coordinate;
  return Array.from(value).every(char => {
    const [advance, bitmap] = displayGlyphs[char];
    for (let row = 0; row < 48; row++) for (let col = 0; col < advance; col++) {
      const gray = 15 - parseInt(bitmap[row * 34 + col], 16);
      const expected = white === 3 ? Math.floor((gray + 2) / 5) : gray;
      for (let dy = scale(row); dy < scale(row + 1); dy++) {
        for (let dx = scale(col); dx < scale(col + 1); dx++) {
          if (pixel(x + dx, y + dy) !== expected) return false;
        }
      }
    }
    x += scale(advance);
    return true;
  });
}

export function hasWhiteGaps(pixel, x, width, white, gaps) {
  for (const [top, bottom] of gaps) {
    for (let y = top; y < bottom; y++) {
      for (let col = x; col < x + width; col++) if (pixel(col, y) !== white) return false;
    }
  }
  return true;
}
