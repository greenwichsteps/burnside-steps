import { describe, it, expect, vi, afterEach } from "vitest";
import { readConfig } from "../src/config";
import { captureViewport } from "../src/capture";

// Stubbed rather than allowed to run. SnapDOM needs a real canvas, and letting it loose in jsdom
// produces async failures that surface as unhandled errors long after the test has finished.
// Stubbing also puts the assertion where it belongs: `seenDuringCapture` is read at exactly the
// moment SnapDOM would read the DOM, which is the only moment the mask has to be in place.
let seenDuringCapture: (string | null)[] = [];
vi.mock("@zumer/snapdom", () => ({
  snapdom: {
    toCanvas: vi.fn(async () => {
      seenDuringCapture = [...document.querySelectorAll("[data-capture]")].map((el) => el.id || el.tagName);
      throw new Error("no canvas in jsdom");
    }),
  },
}));

// Without data-mask, capture renders document.body whole: no allowlist, no denylist, no masking of
// any kind. The page's author is the only one who knows which parts of their own page are
// sensitive, and this is how they say so.
function script(attrs: Record<string, string>): HTMLScriptElement {
  const s = document.createElement("script");
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  return s;
}

afterEach(() => { document.body.innerHTML = ""; seenDuringCapture = []; vi.unstubAllGlobals(); });

describe("data-mask", () => {
  it("is read off the embed", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-mask": "#secret, .pii" }));
    expect(c!.mask).toBe("#secret, .pii");
  });

  it("is absent when not set, so an embed without it masks nothing", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme" }));
    expect(c!.mask).toBeUndefined();
  });
});

describe("masking during capture", () => {
  const capture = (mask?: string) => captureViewport(mask).catch(() => null);

  it("excludes matching elements while capturing, and restores the DOM afterwards", async () => {
    document.body.innerHTML = `<div id="secret">card</div><div id="fine">ok</div>`;
    await capture("#secret");

    expect(seenDuringCapture, "the element was not excluded at the moment of capture").toContain("secret");
    expect(seenDuringCapture, "an unrelated element was excluded").not.toContain("fine");
    expect(document.getElementById("secret")!.getAttribute("data-capture"), "the operator's DOM was left modified").toBeNull();
  });

  // The widget marks its OWN root permanently this way. Restoring indiscriminately would strip that
  // on the first capture and put the widget into every subsequent screenshot.
  it("leaves an element that was already excluded alone", async () => {
    document.body.innerHTML = `<div id="always" data-capture="exclude">widget</div>`;
    await capture("#always");
    expect(document.getElementById("always")!.getAttribute("data-capture")).toBe("exclude");
  });

  it("masks nothing and warns when the selector is invalid, rather than throwing", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    document.body.innerHTML = `<div id="fine">ok</div>`;
    try {
      await expect(capture(":::not a selector")).resolves.not.toThrow();
      expect(document.getElementById("fine")!.hasAttribute("data-capture")).toBe(false);
      expect(spy.mock.calls.flat().join(" ")).toContain("data-mask");
    } finally {
      spy.mockRestore();
    }
  });
});
