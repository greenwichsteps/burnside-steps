import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Rail } from "../src/rail";
import { resolvedTop } from "./helpers/rail-top";

const opts = (over: Record<string, unknown> = {}) => ({ onScreenshot: vi.fn(), projectId: "acme", ...over });

describe("Rail", () => {
  // Hovering or focusing the camera button is the moment to start loading the screenshot
  // code, so the capture does not wait on the download after the press.
  it("signals intent when the camera button is hovered or focused", () => {
    const onIntent = vi.fn();
    const rail = new Rail(opts({ onIntent }));
    document.body.appendChild(rail.el);
    const shot = rail.el.querySelector<HTMLButtonElement>(".bs-primary")!;
    shot.dispatchEvent(new Event("pointerenter"));
    expect(onIntent).toHaveBeenCalledTimes(1);
    shot.dispatchEvent(new FocusEvent("focus"));
    expect(onIntent).toHaveBeenCalledTimes(2);
    rail.el.remove();
  });

  it("always renders a screenshot button and fires onScreenshot", () => {
    const onScreenshot = vi.fn();
    const rail = new Rail(opts({ onScreenshot }));
    const btn = rail.el.querySelector<HTMLButtonElement>(".bs-primary")!;
    expect(btn).toBeTruthy();
    btn.click();
    expect(onScreenshot).toHaveBeenCalledOnce();
  });
  it("setVisible toggles display", () => {
    const rail = new Rail(opts());
    rail.setVisible(false);
    expect(rail.el.style.display).toBe("none");
    rail.setVisible(true);
    expect(rail.el.style.display).toBe("");
  });
  it("renders a drag handle", () => {
    expect(new Rail(opts()).el.querySelector(".bs-drag-handle")).toBeTruthy();
  });
  it("gives the screenshot button an aria-hidden hover tooltip", () => {
    const rail = new Rail(opts());
    const shotTip = rail.el.querySelector(".bs-primary .bs-tooltip");
    expect(shotTip?.textContent).toBe("Send feedback with screenshot");
    expect(shotTip?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("Rail dragging (jsdom: innerHeight 768, offsetHeight 0 → range 768)", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
    document.body.innerHTML = "";
  });
  afterEach(() => vi.unstubAllGlobals());

  function mounted(projectId = "acme"): Rail {
    const rail = new Rail(opts({ projectId }));
    document.body.appendChild(rail.el);
    rail.applyStoredPosition();
    return rail;
  }
  const drag = (rail: Rail, fromY: number, toY: number) => {
    const handle = rail.el.querySelector(".bs-drag-handle") as HTMLElement;
    handle.dispatchEvent(new MouseEvent("pointerdown", { clientY: fromY, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: toY, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointerup", { clientY: toY, bubbles: true }));
  };

  it("starts centered when nothing is stored", () => {
    const rail = mounted();
    expect(resolvedTop(rail.el, 768, 0)).toBeCloseTo(384, 0); // 0.5 * 768
  });
  it("moves the rail by the drag delta and persists per project", () => {
    const rail = mounted();
    drag(rail, 500, 400); // delta -100 → 384-100
    expect(resolvedTop(rail.el, 768, 0)).toBeCloseTo(284, 0);
    // a fresh rail for the same project reads the stored position back
    const rail2 = mounted();
    expect(resolvedTop(rail2.el, 768, 0)).toBeCloseTo(284, 0);
    // a different project is unaffected (still centered)
    const other = mounted("beta");
    expect(resolvedTop(other.el, 768, 0)).toBeCloseTo(384, 0);
  });
  it("clamps the position within the viewport", () => {
    const rail = mounted();
    drag(rail, 500, -5000); // way up
    expect(resolvedTop(rail.el, 768, 0)).toBe(0);
    const rail2 = mounted();
    drag(rail2, 100, 9000); // way down
    expect(resolvedTop(rail2.el, 768, 0)).toBe(768); // innerHeight - offsetHeight(0)
  });
  it("ends the drag on pointercancel — persists and leaves no stuck listener", () => {
    const rail = mounted();
    const handle = rail.el.querySelector(".bs-drag-handle") as HTMLElement;
    handle.dispatchEvent(new MouseEvent("pointerdown", { clientY: 500, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: 400, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointercancel", { clientY: 400, bubbles: true }));
    expect(resolvedTop(rail.el, 768, 0)).toBeCloseTo(284, 0); // moved (384-100) and saved
    // after cancel the move listener is gone: a further move must not keep dragging the rail
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: 100, bubbles: true }));
    expect(resolvedTop(rail.el, 768, 0)).toBeCloseTo(284, 0);
  });
});

/**
 * A handle named "Drag to move" and reachable by nothing but a pointer (no role, no tabindex) is
 * named for exactly the people who cannot operate it -- a screen-reader user browsing the rail
 * meets a capability no key reaches.
 *
 * So it is a vertical slider: the ARIA pattern for "move this along one axis", which screen readers
 * already know how to announce and operate. Same fraction, clamping and persistence as the drag.
 */
describe("moving the rail from the keyboard (jsdom: innerHeight 768, offsetHeight 0)", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
    document.body.innerHTML = "";
  });
  afterEach(() => vi.unstubAllGlobals());

  function mounted(projectId = "acme"): { rail: Rail; handle: HTMLElement } {
    const rail = new Rail(opts({ projectId }));
    document.body.appendChild(rail.el);
    rail.applyStoredPosition();
    return { rail, handle: rail.el.querySelector(".bs-drag-handle") as HTMLElement };
  }
  const press = (el: HTMLElement, key: string) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e;
  };
  const top = (rail: Rail) => resolvedTop(rail.el, 768, 0);

  it("is a focusable vertical slider, not a pointer-only div", () => {
    const { handle } = mounted();
    expect(handle.getAttribute("role")).toBe("slider");
    expect(handle.tabIndex, "no key reaches the handle").toBe(0);
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    // Named for what it controls, not for a gesture only a pointer can make.
    expect(handle.getAttribute("aria-label") ?? "").not.toMatch(/drag/i);
    expect(handle.getAttribute("aria-label")?.length).toBeGreaterThan(0);
  });

  it("moves up with ArrowUp and down with ArrowDown, 5% of the range a press", () => {
    const { rail, handle } = mounted();
    expect(top(rail)).toBeCloseTo(384, 0);
    press(handle, "ArrowUp");
    expect(top(rail)).toBeCloseTo(0.45 * 768, 0);
    press(handle, "ArrowDown");
    press(handle, "ArrowDown");
    expect(top(rail)).toBeCloseTo(0.55 * 768, 0);
  });

  it("jumps with Home, End, PageUp and PageDown", () => {
    const { rail, handle } = mounted();
    press(handle, "Home");
    expect(top(rail)).toBe(0);
    press(handle, "PageDown");
    expect(top(rail)).toBeCloseTo(0.2 * 768, 0);
    press(handle, "End");
    expect(top(rail)).toBe(768);
    press(handle, "PageUp");
    expect(top(rail)).toBeCloseTo(0.8 * 768, 0);
  });

  it("clamps at both ends", () => {
    const { rail, handle } = mounted();
    press(handle, "Home");
    press(handle, "ArrowUp");
    expect(top(rail)).toBe(0);
    press(handle, "End");
    press(handle, "ArrowDown");
    expect(top(rail)).toBe(768);
  });

  // The position is clamped on the way OUT as well, so an unclamped value would still LOOK right at
  // the end -- and then need as many presses back as were made past it before the rail moved again.
  it("moves off the end on the first press back, however many presses went past it", () => {
    const { rail, handle } = mounted();
    press(handle, "Home");
    for (let i = 0; i < 3; i++) press(handle, "ArrowUp");
    press(handle, "ArrowDown");
    expect(top(rail), "presses past the top were banked and had to be undone").toBeCloseTo(0.05 * 768, 0);
  });

  // The keys it handles must not also scroll the customer's page underneath.
  it("keeps the keys it handles from scrolling the host page, and leaves the rest alone", () => {
    const { handle } = mounted();
    for (const k of ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]) {
      expect(press(handle, k).defaultPrevented, `${k} also scrolls the page`).toBe(true);
    }
    expect(press(handle, "Tab").defaultPrevented, "Tab was swallowed, trapping focus on the handle").toBe(false);
  });

  it("persists a keyboard move exactly as a drag does", () => {
    const { handle } = mounted();
    press(handle, "Home");
    expect(top(mounted().rail)).toBe(0);
    expect(top(mounted("beta").rail), "another project's rail moved too").toBeCloseTo(384, 0);
  });

  // aria-valuenow counts up from the bottom because a vertical slider's ArrowUp raises the value;
  // the text is what is spoken, and says where the rail is in words.
  it("reports where it is, and keeps reporting as it moves", () => {
    const { handle } = mounted();
    expect(handle.getAttribute("aria-valuemin")).toBe("0");
    expect(handle.getAttribute("aria-valuemax")).toBe("100");
    expect(handle.getAttribute("aria-valuenow")).toBe("50");
    press(handle, "ArrowUp");
    expect(handle.getAttribute("aria-valuenow")).toBe("55");
    expect(handle.getAttribute("aria-valuetext")).toBe("45% of the way down the screen");
    press(handle, "Home");
    expect(handle.getAttribute("aria-valuetext")).toBe("Top of the screen");
    press(handle, "End");
    expect(handle.getAttribute("aria-valuetext")).toBe("Bottom of the screen");
  });

  // Two inputs, one position: a drag must update what the slider reports, or a screen-reader user
  // who arrives after someone dragged is told the old place.
  it("updates what it reports after a pointer drag", () => {
    const { handle } = mounted();
    handle.dispatchEvent(new MouseEvent("pointerdown", { clientY: 500, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: -5000, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointerup", { clientY: -5000, bubbles: true }));
    expect(handle.getAttribute("aria-valuetext")).toBe("Top of the screen");
  });

  it("starts from a stored position rather than the middle", () => {
    store.set("bs-rail-top:acme", "0.25");
    const { handle } = mounted();
    expect(handle.getAttribute("aria-valuetext")).toBe("25% of the way down the screen");
  });
});

// mount() positions the rail while its root is still display:none, so offsetHeight is 0 and a
// pixel top computed then has no rail height in it. Measured in Chromium with a pixel top, a rail
// dragged to 550 in an 800px viewport (rail 124px) stores 0.8136 and comes back at 651 = 0.8136 x
// 800. The position must come out right with the height the rail has when it is DRAWN, not when it
// was positioned.
describe("the stored position is right whenever the rail is shown", () => {
  beforeEach(() => {
    const store = new Map<string, string>([["bs-rail-top:acme", "0.8136"]]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true, writable: true });
  });
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

  it("positioned while hidden, it lands where it was left once shown", () => {
    const rail = new Rail({ onScreenshot: vi.fn(), projectId: "acme" });
    document.body.appendChild(rail.el);
    Object.defineProperty(rail.el, "offsetHeight", { value: 0, configurable: true }); // hidden
    rail.applyStoredPosition();
    Object.defineProperty(rail.el, "offsetHeight", { value: 124, configurable: true }); // shown
    expect(resolvedTop(rail.el, 800, 124), "restored as if the rail had no height").toBeCloseTo(550, 0);
  });

  // The same property on the other axis: a viewport that changes while nothing re-measures.
  it("stays in proportion when the viewport changes after it was positioned", () => {
    const rail = new Rail({ onScreenshot: vi.fn(), projectId: "acme" });
    document.body.appendChild(rail.el);
    rail.applyStoredPosition();
    expect(resolvedTop(rail.el, 600, 124)).toBeCloseTo(0.8136 * (600 - 124), 0);
  });
});
