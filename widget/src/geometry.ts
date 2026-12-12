export interface Pin { xPct: number; yPct: number }

export const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function normalizePin(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): Pin {
  return {
    xPct: rect.width ? clamp01((clientX - rect.left) / rect.width) : 0,
    yPct: rect.height ? clamp01((clientY - rect.top) / rect.height) : 0,
  };
}

export function pinPixel(pin: Pin, width: number, height: number): { x: number; y: number } {
  return { x: Math.round(pin.xPct * width), y: Math.round(pin.yPct * height) };
}
