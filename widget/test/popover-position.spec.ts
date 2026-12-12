import { describe, it, expect, vi, afterEach } from "vitest";
import { clampToViewport } from "../src/widget";

/**
 * A clamp that keeps the popover on screen can be what pushes it off, below 348px.
 *
 * A clamp against a fixed width, `Math.min(px + 16, vw - 348)`, has an upper bound that goes
 * NEGATIVE once the viewport is narrower than 348, and `Math.min` then picks it: the popover lands
 * at `vw - 348` wherever the pin is. At 320 that is x = -28, with 21 of the close button's 24
 * pixels off-screen, so a phone user cannot tap the form's own close button. At 390 it is one step
 * from the same failure: pinned to its upper bound rather than positioned by the pin.
 *
 * That 348 is a 340px width plus an 8px margin, while the stylesheet caps the real width at
 * `calc(100vw - 32px)`: 288px at a 320 viewport. clampToViewport takes the measured width instead.
 */

/**
 * The REAL function, imported rather than reimplemented: computing the clamp inline would assert
 * the test's own arithmetic.
 */
const positionAt = (vw: number, pinXPct: number, elWidth: number) => clampToViewport(pinXPct * vw, vw, elWidth);

afterEach(() => vi.restoreAllMocks());

describe("the clamp at 320, where a fixed 348 bound would put the popover off-screen", () => {
  // 320 is the narrowest width WCAG 1.4.10 requires reflow into, and the width of the smallest
  // phones still in use.
  it("keeps the popover on screen", () => {
    expect(positionAt(320, 0.5, 288), "the popover still starts off the left edge").toBeGreaterThanOrEqual(0);
  });

  /**
   * Clamping against the width the element HAS rather than a declared 340. Asserted as a symmetric
   * margin, because a guarded clamp against 340 also keeps the popover on screen at 320, and only
   * the real width leaves the right edge where it belongs.
   */
  it("clamps against the real width, not the declared one", () => {
    const vw = 320, real = vw - 32;  // 288, what the stylesheet's max-width leaves
    const left = positionAt(vw, 0.99, real);
    expect(vw - (left + real), "the clamp is reasoning about a wider element than exists").toBe(8);
  });

  /**
   * What the guard is for. Before layout the box measures 0 and the caller falls back to 340,
   * which is exactly the disagreement above -- so without `Math.max(margin, ...)` the first paint
   * lands at -28 even though the settled position is fine.
   */
  it("survives the pre-layout fallback, when the width is assumed rather than measured", () => {
    expect(positionAt(320, 0.5, 340), "the first paint puts the popover off-screen")
      .toBeGreaterThanOrEqual(0);
  });

  it("keeps it on screen at every width under 348", () => {
    for (const vw of [280, 300, 320, 347]) {
      expect(positionAt(vw, 0.5, Math.min(340, vw - 32)), `off-screen at ${vw}px`).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("wider viewports", () => {
  it("keeps the popover on screen at 390", () => {
    const left = positionAt(390, 0.1, 340);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 340, "the popover hangs off the right at 390").toBeLessThanOrEqual(390);
  });

  it("still tracks the pin on a desktop viewport", () => {
    const near = positionAt(1440, 0.1, 340);
    const far = positionAt(1440, 0.6, 340);
    expect(far, "the popover stopped following the pin").toBeGreaterThan(near);
  });

  it("still keeps a right-edge pin's popover on screen", () => {
    expect(positionAt(1440, 0.99, 340) + 340).toBeLessThanOrEqual(1440);
  });
});

/**
 * What this file cannot see. jsdom computes no layout, so `getBoundingClientRect()` returns zeros
 * and the call site's `box.width || 340` takes the fallback in every test here: replacing it with a
 * bare 340 passes this file. Only a real layout at a narrow viewport can tell the two apart.
 */
