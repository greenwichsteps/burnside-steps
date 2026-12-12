import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  clampFraction,
  topFromFraction,
  fractionFromTop,
  loadFraction,
  saveFraction,
} from "../src/rail-position";

describe("clampFraction", () => {
  it("clamps to 0..1 and defaults non-finite to 0.5", () => {
    expect(clampFraction(0.5)).toBe(0.5);
    expect(clampFraction(-1)).toBe(0);
    expect(clampFraction(2)).toBe(1);
    expect(clampFraction(NaN)).toBe(0.5);
  });
});

describe("topFromFraction / fractionFromTop", () => {
  it("maps a fraction to a top px within the available range", () => {
    expect(topFromFraction(0.5, 1000, 200)).toBe(400); // 0.5 * (1000-200)
    expect(topFromFraction(0, 1000, 200)).toBe(0);
    expect(topFromFraction(1, 1000, 200)).toBe(800);
  });
  it("round-trips top -> fraction -> top", () => {
    const f = fractionFromTop(400, 1000, 200);
    expect(f).toBeCloseTo(0.5);
    expect(topFromFraction(f, 1000, 200)).toBe(400);
  });
  it("guards against a non-positive range (rail taller than viewport)", () => {
    expect(topFromFraction(0.5, 100, 200)).toBe(0);
  });
});

describe("loadFraction / saveFraction", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("defaults to 0.5 when nothing is stored", () => {
    expect(loadFraction("acme")).toBe(0.5);
  });
  it("persists and reads back per project", () => {
    saveFraction("acme", 0.3);
    expect(loadFraction("acme")).toBe(0.3);
    expect(loadFraction("other")).toBe(0.5); // keyed by project
  });
  it("clamps out-of-range stored values on read/write", () => {
    saveFraction("acme", 5);
    expect(loadFraction("acme")).toBe(1);
  });
});
