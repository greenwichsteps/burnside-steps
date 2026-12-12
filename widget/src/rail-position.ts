// Pure helpers for the draggable rail's vertical position. The position is stored
// as a fraction (0..1) of the available vertical range so it maps sensibly across
// viewport sizes; px is derived at apply-time from the live viewport + rail height.

export function clampFraction(f: number): number {
  if (!Number.isFinite(f)) return 0.5;
  return Math.min(1, Math.max(0, f));
}

export function topFromFraction(fraction: number, viewportH: number, railH: number): number {
  const range = Math.max(0, viewportH - railH);
  return Math.round(clampFraction(fraction) * range);
}

export function fractionFromTop(top: number, viewportH: number, railH: number): number {
  const range = Math.max(1, viewportH - railH);
  return clampFraction(top / range);
}

const key = (projectId: string): string => `bs-rail-top:${projectId}`;

export function loadFraction(projectId: string): number {
  try {
    const raw = localStorage.getItem(key(projectId));
    return raw === null ? 0.5 : clampFraction(parseFloat(raw));
  } catch {
    return 0.5;
  }
}

export function saveFraction(projectId: string, fraction: number): void {
  try {
    localStorage.setItem(key(projectId), String(clampFraction(fraction)));
  } catch {
    /* storage unavailable (private mode / disabled) — position just won't persist */
  }
}
