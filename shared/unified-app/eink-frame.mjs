import { createDailyCounter } from './engine.mjs';

export const STATE_KEY = 'unified_state';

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
        ui.text(10, 41, block.text, 1, 0, 380);
        ui.text(10, 64, screen.count + ' / ' + screen.target, 2, 0, 380);
        break;
      case 'progress':
        ui.text(10, 102, block.text, 1, 0, 380);
        ui.rect(10, 122, 380, 8, 10);
        var fill = Math.floor(380 * Math.min(screen.count, screen.target) / screen.target);
        if (fill) ui.rect(10, 122, fill, 8, 0);
        break;
      case 'text':
        ui.text(10, 135, block.text, 1, 0, 380);
        break;
      case 'actionList':
        for (var j = 0; j < block.items.length; j++) {
          var y = 154 + j * 28;
          var selected = j === screen.focus;
          if (selected) ui.rect(10, y, 380, 26, 0);
          ui.text(18, y + 4, block.items[j].label, 1, selected ? 15 : 0, 364);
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
    'var app = ' + literal + ';',
    'var createDailyCounter = ' + createDailyCounter.toString() + ';',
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
