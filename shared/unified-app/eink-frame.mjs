import { createDailyCounter } from './engine.mjs';
import { displayGlyphs, displayNotice } from './counter-display.mjs';
import { cupLayout } from './counter-presentation.mjs';

export const STATE_KEY = 'unified_state';

function drawNumber(x, y, value) {
  for (var i = 0; i < value.length; i++) {
    var glyph = displayGlyphs[value.charAt(i)];
    for (var row = 0; row < 48; row++) {
      var start = 0;
      while (start < glyph[0]) {
        var code = glyph[1].charCodeAt(row * 34 + start);
        var gray = 15 - (code <= 57 ? code - 48 : code - 87);
        var end = start + 1;
        while (end < glyph[0] && glyph[1].charAt(row * 34 + end) === glyph[1].charAt(row * 34 + start)) end++;
        if (gray !== 15) ui.rect(x + start, y + row, end - start, 1, gray);
        start = end;
      }
    }
    x += glyph[0];
  }
}

function drawCups(count, target) {
  var grid = cupLayout(target, 380, 24);
  var w = grid[3], h = grid[4], inset = w >= 8 ? 1 : 0;
  var fillTop = h > 3 ? 2 : 1;
  var rows = grid[5], j = 0;
  for (var r = 0; r < rows; r++) {
    var length = Math.floor(target / rows) + (r < target % rows ? 1 : 0);
    var left = rows > 1 ? Math.floor((grid[0] - length) * grid[1] / 2) : 0;
    for (var c = 0; c < length; c++, j++) {
      var x = 10 + left + c * grid[1], y = 130 + r * grid[2];
      ui.rect(x, y, w, 1, 0);
      ui.rect(x + inset, y + 1, 1, h - 1, 0);
      ui.rect(x + w - inset - 1, y + 1, 1, h - 1, 0);
      ui.rect(x + inset, y + h - 1, w - 2 * inset, 1, 0);
      if (j < count && h > 2 && w - 2 * inset > 2) ui.rect(x + inset + 1, y + fillTop, w - 2 * inset - 2, h - 1 - fillTop, 0);
    }
  }
}

function drawLegacy(screen) {
  ui.clear(15);
  for (var i = 0; i < screen.blocks.length; i++) {
    var block = screen.blocks[i];
    switch (block.type) {
      case 'header':
        ui.text(10, 8, block.text, 1, 0, 380);
        ui.rect(10, 31, 380, 1, 0);
        break;
      case 'metric':
        ui.text(10, 38, block.text, 1, 0, 380);
        drawNumber(10, 58, screen.count + ' / ' + screen.target);
        break;
      case 'progress':
        ui.text(10, 110, block.text, 1, 0, 380);
        drawCups(screen.count, screen.target);
        break;
      case 'text':
        ui.text(10, 158, block.text, 1, 0, 380);
        break;
      case 'actionList':
        for (var j = 0; j < block.items.length; j++) {
          var y = 179 + j * 22;
          var selected = j === screen.focus;
          if (selected) ui.rect(10, y, 380, 20, 0);
          ui.text(18, y + 2, block.items[j].label, 1, selected ? 15 : 0, 364);
        }
        break;
    }
  }
  ui.present();
}

export function declarationFrameSource(app) {
  const literal = JSON.stringify(app).replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16));
  return [
    '"use strict";',
    '/*\n' + displayNotice + '*/',
    'var app = ' + literal + ';',
    'var createDailyCounter = ' + createDailyCounter.toString() + ';',
    'var displayGlyphs = ' + JSON.stringify(displayGlyphs) + ';',
    'var cupLayout = ' + cupLayout.toString() + ';',
    'var drawNumber = ' + drawNumber.toString() + ';',
    'var drawCups = ' + drawCups.toString() + ';',
    'var drawLegacy = ' + drawLegacy.toString() + ';',
    'var runtime = createDailyCounter(app, {now: function () { return Date.now(); },',
    'load: function () { return store.get("' + STATE_KEY + '"); },',
    'save: function (value) { store.set("' + STATE_KEY + '", value); }});',
    'function on_start() { runtime.start(); drawLegacy(runtime.screen()); ui.tick(60000); }',
    'function on_key(input) { if (runtime.key(input)) drawLegacy(runtime.screen()); }',
    'function on_tick() { if (runtime.tick()) drawLegacy(runtime.screen()); }',
    '',
  ].join('\n');
}
