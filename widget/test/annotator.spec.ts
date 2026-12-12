import { describe, it, expect, vi } from "vitest";
import { Annotator } from "../src/annotator";

function surfaceRect(el: HTMLElement) {
  // jsdom returns zeros for getBoundingClientRect; stub a known rect on the surface.
  const surface = el.querySelector(".bs-surface") as HTMLElement;
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return surface;
}

describe("Annotator", () => {
  it("emits a normalized pin on click and shows a pin marker", () => {
    const canvas = document.createElement("canvas"); canvas.width = 1000; canvas.height = 800;
    const onPin = vi.fn();
    const a = new Annotator({ canvas, onPin, onCancel: vi.fn() });
    document.body.appendChild(a.el);
    const surface = surfaceRect(a.el);
    surface.dispatchEvent(new MouseEvent("click", { clientX: 500, clientY: 200, bubbles: true }));
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.5, yPct: 0.25 });
    expect(a.el.querySelector(".bs-pin")).toBeTruthy();
  });
  it("places a center pin on Enter (keyboard accessible)", () => {
    const canvas = document.createElement("canvas"); canvas.width = 1000; canvas.height = 800;
    const onPin = vi.fn();
    const a = new Annotator({ canvas, onPin, onCancel: vi.fn() });
    document.body.appendChild(a.el);
    const surface = surfaceRect(a.el);
    expect(surface.getAttribute("tabindex")).toBe("0");
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.5, yPct: 0.5 }); // center of the 1000×800 surface
    expect(a.el.querySelector(".bs-pin")).toBeTruthy();
  });
  it("cancel button fires onCancel", () => {
    const canvas = document.createElement("canvas");
    const onCancel = vi.fn();
    const a = new Annotator({ canvas, onPin: vi.fn(), onCancel });
    (a.el.querySelector(".bs-cancel") as HTMLButtonElement).click();
    expect(onCancel).toHaveBeenCalledOnce();
  });
});

// A quoted selection places the pin itself, just after the selection's end (quote.ts quotePin).
describe("Annotator.place", () => {
  it("place() shows the pin and calls onPin with it", () => {
    const canvas = document.createElement("canvas"); canvas.width = 1000; canvas.height = 800;
    const onPin = vi.fn();
    const a = new Annotator({ canvas, onPin, onCancel: vi.fn() });
    a.place({ xPct: 0.25, yPct: 0.75 });
    expect(onPin).toHaveBeenCalledWith({ xPct: 0.25, yPct: 0.75 });
    const pin = a.el.querySelector<HTMLElement>(".bs-pin")!;
    expect(pin.style.left).toBe("25%");
    expect(pin.style.top).toBe("75%");
  });
});
