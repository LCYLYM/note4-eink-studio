const WIDTH = 400, HEIGHT = 300, PIXELS = WIDTH * HEIGHT;

export function refreshBudget(mode: string) {
  // firmware/main/js_app.c: FULL_REFRESH_EVERY and the automatic rebase tick guard.
  const limit = 30;
  let partial = 0, full = 0, rebase = 0, streak = 0, maxStreak = 0, redundantFull = 0;
  return {
    present(clear: boolean, tickMs: number, changed: boolean) {
      if (clear || mode === 'clear') {
        full++;
        streak = 0;
        if (!changed) redundantFull++;
        return 'full';
      }
      if (mode === 'flash' || (streak >= limit && (!tickMs || tickMs >= 1000))) {
        rebase++;
        streak = 0;
        if (!changed) redundantFull++;
        return 'rebase';
      }
      partial++;
      maxStreak = Math.max(maxStreak, ++streak);
      return 'partial';
    },
    summary() {
      const hints: string[] = [];
      if (maxStreak > limit) hints.push('Refresh budget: more than 30 consecutive partial presents. Fast ticks suppress the firmware auto-rebase; arrange a clear at a natural pause.');
      if (redundantFull) hints.push('Refresh budget: unchanged frame requested a full refresh or rebase. Avoid repeated flashes unless intentionally clearing residual ink.');
      return {partial, full, rebase, maxStreak, limit, redundantFull, hints};
    },
  };
}

export function auditEinkFrame(pixels: Uint8Array, refresh: string) {
  let darkest = 15, lightest = 0, edges = 0, transitions = 0;
  const tile = 4;
  const row = new Uint16Array(WIDTH / tile);
  for (let y = 0; y < HEIGHT; y += tile) {
    let left = 0;
    for (let x = 0; x < WIDTH; x += tile) {
      let sum = 0;
      for (let dy = 0; dy < tile; dy++) for (let dx = 0; dx < tile; dx++) {
        const gray = pixels[(y + dy) * WIDTH + x + dx];
        if (gray < darkest) darkest = gray;
        if (gray > lightest) lightest = gray;
        sum += gray;
      }
      const col = x / tile;
      if (x > 0) { transitions++; if (Math.abs(sum - left) >= 4 * tile * tile) edges++; }
      if (y > 0) { transitions++; if (Math.abs(sum - row[col]) >= 4 * tile * tile) edges++; }
      left = row[col] = sum;
    }
  }
  if (darkest === lightest) return {error: 'Blank screen: every pixel has gray ' + darkest + '. Draw the current action or content before ui.present().', hints: []};
  if (lightest - darkest <= 2 || (refresh !== 'clear' &&
      Math.floor((darkest + 2) / 5) === Math.floor((lightest + 2) / 5))) {
    return {error: `Unreadable e-ink frame: tones ${darkest}..${lightest} have too little separation in ${refresh}. Use black text on white or distinct 0/5/10/15 tones.`, hints: []};
  }
  const hints = [];
  if (edges / transitions >= 0.6) hints.push('Crowded frame: high-contrast changes cover most 4px tiles. Remove repeating decoration or give the primary control more whitespace.');
  return {hints};
}

export function lintEinkContrast(pixels: Uint8Array) {
  let dark = 0, crisp = 0, ink = 0, varied = false;
  for (const gray of pixels) {
    if (gray <= 3) dark++;
    if (gray <= 4) crisp++;
    if (gray < 14) ink++;
    if (gray !== pixels[0]) varied = true;
  }
  const darkPixelRatio = dark / PIXELS;
  return {darkPixelRatio, heavyBlackRisk: darkPixelRatio > 0.65,
    lowContrastRisk: varied && ink / PIXELS > 0.05 && crisp / PIXELS < 0.005};
}

export function measureEinkFrame(previous: Uint8Array, current: Uint8Array, presented: boolean) {
  let count = 0, left = WIDTH, top = HEIGHT, right = -1, bottom = -1;
  if (presented) for (let i = 0; i < PIXELS; i++) {
    if (previous[i] === current[i]) continue;
    const x = i % WIDTH, y = Math.floor(i / WIDTH);
    count++;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  const w = right - left + 1, h = bottom - top + 1;
  const dirtyRect = count ? {x: left, y: top, w, h, areaRatio: w * h / PIXELS} : null;
  const refreshClass = !dirtyRect ? 'idle' : dirtyRect.areaRatio > 0.45 ? 'full' : 'partial';
  return {changedPixelRatio: count / PIXELS, dirtyRect, refreshClass, presented};
}

export function summarizeEink(frames: ReturnType<typeof measureEinkFrame>[], contrast: ReturnType<typeof lintEinkContrast>[] = []) {
  let partialCount = 0, fullCount = 0, idleCount = 0, maxPartialStreak = 0;
  let streak = 0, total = 0, wasted = 0, sparseFull = 0;
  for (const frame of frames) {
    total += frame.changedPixelRatio;
    if (frame.refreshClass === 'full') {
      fullCount++;
      streak = 0;
      if (frame.changedPixelRatio < 0.12) sparseFull++;
    } else if (frame.refreshClass === 'partial') {
      partialCount++;
      maxPartialStreak = Math.max(maxPartialStreak, ++streak);
    } else {
      idleCount++;
      if (frame.presented) wasted++;
    }
  }
  const ghostingRisk = maxPartialStreak > 8;
  const maxDarkPixelRatio = contrast.reduce((max, frame) => Math.max(max, frame.darkPixelRatio), 0);
  const heavyBlackRisk = contrast.some(frame => frame.heavyBlackRisk);
  const lowContrastRisk = contrast.some(frame => frame.lowContrastRisk);
  const coachingHints: string[] = [];
  if (sparseFull || fullCount >= 3) coachingHints.push('全刷候选偏多：将远距离变化拆成局部更新，按脏区提交。');
  if (ghostingRisk) coachingHints.push('连续局刷超过八次：考虑在换场或停顿时安排一次清屏。');
  if (wasted) coachingHints.push('有画面不变但仍提交的步骤：状态未变化时跳过重画与提交。');
  if (heavyBlackRisk) coachingHints.push('深色覆盖超过 65%：缩小大块深底，优先使用浅底深字。');
  if (lowContrastRisk) coachingHints.push('画面主要由中灰构成：用深色描边或文字突出关键信息。');
  return {
    partialCount, fullCount, idleCount, avgChangedAreaRatio: frames.length ? total / frames.length : 0,
    maxPartialStreak, ghostingRisk, sparseFullCount: sparseFull, maxDarkPixelRatio, heavyBlackRisk, lowContrastRisk,
    einkScore: Math.max(0, 100 - fullCount * 5 - wasted * 3 - (ghostingRisk ? 15 : 0)),
    coachingHints,
  };
}

export type EinkSuggestionBudget = Pick<ReturnType<typeof summarizeEink>, 'fullCount' | 'sparseFullCount' | 'ghostingRisk'>;

export function deriveSmartSuggestions(summary?: EinkSuggestionBudget, game = false) {
  const suggestions: string[] = [];
  if (summary && (summary.fullCount >= 3 || summary.sparseFullCount > 0)) suggestions.push('缩小重绘区域');
  if (summary?.ghostingRisk) suggestions.push('调整清屏节奏');
  if (game) suggestions.push('新增一关', '增加存档位');
  else suggestions.push('补充边界回放');
  return suggestions.slice(0, 3);
}
