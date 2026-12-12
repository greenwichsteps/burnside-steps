import { describe, it, expect, vi } from "vitest";
import { Annotator } from "../src/annotator";

// A focusable surface with an Enter/Space handler looks keyboard-operable. But a handler that
// always computes the rect center:
//
//     const pin = normalizePin(rect.left + rect.width / 2, rect.top + rect.height / 2, rect);
//
// with no arrow handlers lets a keyboard user report the middle of the screen and nothing else --
// while the pin coordinate is burned into the screenshot and sent as metadata, so "where is the
// problem" is the one question they could never answer.
//
// A check that only asks "is the control reachable and operable?" passes this: it is both. It just
// cannot express the thing it exists to express.

function make() {
  const onPin = vi.fn();
  const a = new Annotator({ canvas: document.createElement("canvas"), onPin, onCancel: () => {} });
  const surface = a.el.querySelector(".bs-surface") as HTMLElement;
  // jsdom returns zeros from getBoundingClientRect; the click path needs a real one.
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const press = (key: string, shiftKey = false) =>
    surface.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  return { a, surface, onPin, press };
}

describe("moving the pin with the keyboard", () => {
  it("starts from the center, so Enter alone still reports the middle", () => {
    const { onPin, press } = make();
    press("Enter");
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.5, yPct: 0.5 });
  });

  it("moves right and left in 2% steps", () => {
    const { press, onPin } = make();
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowLeft");
    press("Enter");
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.52, yPct: 0.5 });
  });

  it("moves down and up in 2% steps", () => {
    const { press, onPin } = make();
    press("ArrowDown");
    press("ArrowUp");
    press("ArrowUp");
    press("Enter");
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.5, yPct: 0.48 });
  });

  it("takes 10% strides with Shift, so crossing the screen is not fifty presses", () => {
    const { press, onPin } = make();
    press("ArrowRight", true);
    press("Enter");
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.6, yPct: 0.5 });
  });

  it("stops at the edges instead of running off the screenshot", () => {
    const { press, onPin } = make();
    for (let i = 0; i < 12; i++) press("ArrowRight", true);
    for (let i = 0; i < 12; i++) press("ArrowUp", true);
    press("Enter");
    expect(onPin).toHaveBeenCalledWith({ xPct: 1, yPct: 0 });
  });

  // The break: committing on every arrow press. The pin has to be positioned before it is
  // reported, or the first arrow key opens the popover and the position can never be adjusted.
  it("does not report anything until Enter or Space", () => {
    const { press, onPin } = make();
    press("ArrowRight");
    press("ArrowDown", true);
    expect(onPin).not.toHaveBeenCalled();
  });

  it("shows the pin moving, rather than only revealing it on commit", () => {
    const { a, press } = make();
    expect(a.pinEl, "no pin is drawn before the first arrow, so there is nothing to aim").toBeNull();
    press("ArrowRight");
    expect(a.pinEl, "the pin moved but nothing is drawn, so a sighted keyboard user is aiming blind").not.toBeNull();
    expect(a.pinEl!.style.left).toBe("52%");
  });

  it("commits on Space as well as Enter", () => {
    const { press, onPin } = make();
    press("ArrowRight");
    press(" ");
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.52, yPct: 0.5 });
  });

  it("carries on from wherever a click put the pin", () => {
    const { surface, press, onPin } = make();
    surface.dispatchEvent(new MouseEvent("click", { clientX: 100, clientY: 400, bubbles: true }));
    onPin.mockClear();
    press("ArrowRight");
    press("Enter");
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.12, yPct: 0.5 });
  });

  it("claims the arrow keys, so the page behind does not scroll instead", () => {
    const { surface } = make();
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    surface.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("leaves keys it does not handle alone", () => {
    const { surface } = make();
    const e = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true });
    surface.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("telling the user it can be done at all", () => {
  it("says the arrow keys work, not just Enter", () => {
    const { surface } = make();
    expect(surface.getAttribute("aria-label")?.toLowerCase(), "the name still describes a control that only reports the center").toContain("arrow");
  });

  // Position is the whole point of this control and it is conveyed only by a dot on a picture.
  // Without a live region a screen reader user pressing arrows gets no feedback whatsoever.
  it("announces where the pin is as it moves", () => {
    const { a, press } = make();
    const live = a.el.querySelector('[role="status"]') as HTMLElement;
    expect(live, "nothing announces the position").not.toBeNull();
    press("ArrowRight");
    expect(live.textContent).toMatch(/52/);
    press("ArrowDown", true);
    expect(live.textContent).toMatch(/60/);
  });

  it("says nothing before the pin has been moved", () => {
    const { a } = make();
    expect((a.el.querySelector('[role="status"]') as HTMLElement).textContent?.trim()).toBe("");
  });
});
