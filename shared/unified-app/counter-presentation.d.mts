type PixelReader = (x: number, y: number) => number;
export function matchNumberLine(pixel: PixelReader, value: string, x: number, y: number, white: number, enlarge?: boolean): boolean;
export function matchesCupGauge(pixel: PixelReader, count: number, target: number,
  x: number, y: number, width: number, height: number, white: number): boolean;
export function hasWhiteGaps(pixel: PixelReader, x: number, width: number, white: number, gaps: [number, number][]): boolean;
export function hasWhiteMargins(pixel: PixelReader, width: number, height: number, x: number, top: number, bottom: number, white: number): boolean;
