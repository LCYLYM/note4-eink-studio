const WIDTH = 400, HEIGHT = 300, PIXELS = WIDTH * HEIGHT;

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
