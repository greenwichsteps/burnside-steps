import { describe, it, expect } from "vitest";
import { normalizePin, pinPixel } from "../src/geometry";

describe("normalizePin", () => {
  const rect = { left: 100, top: 50, width: 800, height: 600 };
  it("maps a click to a 0..1 fraction of the rect", () => {
    expect(normalizePin(500, 350, rect)).toEqual({ xPct: 0.5, yPct: 0.5 });
  });
  it("clamps clicks outside the rect", () => {
    expect(normalizePin(0, 0, rect)).toEqual({ xPct: 0, yPct: 0 });
    expect(normalizePin(9999, 9999, rect)).toEqual({ xPct: 1, yPct: 1 });
  });
  it("returns 0 for a zero-sized rect", () => {
    expect(normalizePin(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ xPct: 0, yPct: 0 });
  });
});

describe("pinPixel", () => {
  it("scales a normalized pin to canvas pixels", () => {
    expect(pinPixel({ xPct: 0.5, yPct: 0.25 }, 1000, 800)).toEqual({ x: 500, y: 200 });
  });
});
