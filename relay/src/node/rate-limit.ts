import type { RateLimiter } from "../types";

interface Window { count: number; start: number }

export class MemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly periodMs: number;
  private lastSweep = 0;

  constructor(private readonly max: number, periodSeconds: number, private readonly now: () => number = Date.now) {
    this.periodMs = periodSeconds * 1000;
  }

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const t = this.now();
    // Sweep expired windows at most once per period once the map is large, so a burst of
    // distinct keys can't trigger an O(n) sweep on every request.
    if (this.windows.size > 10_000 && t - this.lastSweep >= this.periodMs) { this.sweep(t); this.lastSweep = t; }
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.periodMs) {
      w = { count: 0, start: t };
      this.windows.set(key, w);
    }
    w.count += 1;
    return { success: w.count <= this.max };
  }

  private sweep(t: number): void {
    for (const [k, w] of this.windows) if (t - w.start >= this.periodMs) this.windows.delete(k);
  }
}
