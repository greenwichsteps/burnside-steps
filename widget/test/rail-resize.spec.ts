import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Rail } from "../src/rail";
import { resolvedTop } from "./helpers/rail-top";

// A resize listener on the CUSTOMER's window would do a storage read and a forced layout sixty
// times a second while a browser window is dragged. There is none: the position is CSS the browser
// resolves against the current viewport, so a resize has nothing for the widget to do. These pin
// that down, so a listener cannot quietly come back.

const opts = () => ({ onScreenshot: vi.fn(), projectId: "acme" });
const mount = () => {
  const rail = new Rail(opts());
  document.body.appendChild(rail.el);
  rail.applyStoredPosition();
  return rail;
};

let getItem: ReturnType<typeof vi.fn>;
beforeEach(() => {
  // jsdom here has no localStorage of its own; the other rail specs stub it the same way.
  const store = new Map<string, string>();
  getItem = vi.fn((k: string) => (store.has(k) ? store.get(k)! : null));
  vi.stubGlobal("localStorage", {
    getItem,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the rail and the host page's resize events", () => {
  it("puts no resize listener on the customer's window", () => {
    const add = vi.spyOn(window, "addEventListener");
    mount();
    expect(add.mock.calls.map(([type]) => type), "the rail listens to the host page's resizes").not.toContain("resize");
  });

  it("reads storage once, at construction, and never because of a resize", () => {
    mount();
    expect(getItem).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 60; i++) window.dispatchEvent(new Event("resize"));
    expect(getItem, "the position is re-read from storage on resize").toHaveBeenCalledTimes(1);
  });

  // With no listener, the position has to stay right on its own. Dragged to the very top, then the
  // viewport grows: "0" is only right if the drag is what the style now says. A pixel value left
  // over from the drag would also read 0, so check a middle position too.
  it("keeps where the visitor dragged it when the viewport then changes size", () => {
    const rail = mount();
    Object.defineProperty(rail.el, "offsetHeight", { value: 100, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 1000, configurable: true, writable: true });
    const handle = rail.el.querySelector<HTMLElement>(".bs-drag-handle")!;
    // From centered (450 of a 900 range) down by 180, to 630: fraction 0.7.
    handle.dispatchEvent(new MouseEvent("pointerdown", { clientY: 500, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: 680, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    expect(resolvedTop(rail.el, 1000, 100), "the drag itself did not land at 630").toBeCloseTo(630, 0);

    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true, writable: true });
    window.dispatchEvent(new Event("resize"));
    expect(resolvedTop(rail.el, 600, 100), "the dragged position did not scale with the viewport").toBeCloseTo(0.7 * 500, 0);
  });
});
