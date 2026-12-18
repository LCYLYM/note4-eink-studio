const ranges = [[32, 127], [12288, 12352], [19968, 40960], [65280, 65376]];

export function glyphAt(font, code) {
  let offset = 0;
  for (const [start, end] of ranges) {
    if (code >= start && code < end) return font.subarray((offset + code - start) * 32, (offset + code - start + 1) * 32);
    offset += end - start;
  }
  return null;
}

export function matchesCounterText(font, pixel, text, x, y, scale, foreground, background) {
  const width = Array.from(text).reduce((total, char) => total + (char.codePointAt(0) < 128 ? 9 : 16), 0);
  while (scale > 1 && x + width * scale > 448) scale--;
  let ink = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    const glyph = glyphAt(font, code);
    const advance = code < 128 ? 9 : 16;
    if (x + advance * scale > 448) return false;
    if (!glyph) return false;
    for (let j = 0; j < 16; j++) for (let i = 0; i < advance; i++) {
      const painted = glyph[j * 2 + (i >> 3)] & (128 >> (i & 7));
      if (painted) ink++;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        if (pixel(x + i * scale + dx, y + j * scale + dy) !== (painted ? foreground : background)) return false;
      }
    }
    x += advance * scale;
  }
  return ink > 0;
}
