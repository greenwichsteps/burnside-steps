import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The rail is position: fixed, so it is pinned to the viewport only while nothing
// between it and the root element establishes a containing block. Measured live in Chrome on a
// page with `body { transform: translateZ(0) }` -- the standard promote-to-a-layer hint, and an
// entirely ordinary thing for a customer to have:
//
//     scrollY     0 -> rail top  361, right  940   (already wrong: 940 is the body box, not 1200)
//     scrollY   800 -> rail top -439              off screen
//     scrollY  1500 -> rail top -1139             off screen
//
// Unreachable by any input method, on a page where the operator installed the widget and has no
// idea it is gone. The shadow root keeps the widget's CSS out of the page, but not this direction:
// the page's CSS is reaching into the widget's.
//
// Neither top-layer approach works. Both were measured, in the same browser, on the same page:
//   - popover="manual": still captured (right 634, not 1200), AND the UA stylesheet imposes a
//     3px solid black border, 4px padding, auto margins and overflow: auto on the host element.
//   - <dialog> + showModal(): still captured (right 53).
// The top layer escapes clipping and stacking, not an ancestor's transform.
//
// What does work is reparenting to <html>, which leaves the capturing ancestor out of the chain
// entirely. Verified at scrollY 1500: top 400, right 1200 -- pinned, as intended.

vi.mock("../src/capture", () => ({
  captureViewport: async () => null,
  burnPin: (c: unknown) => c,
  canvasToJpegBlob: vi.fn(),
  warmCapture: vi.fn(),
}));
vi.mock("../src/submit", () => ({ submitFeedback: vi.fn() }));
vi.mock("../src/gate", () => ({ checkAccessKey: vi.fn() }));
vi.mock("../src/branding", () => ({ fetchWidgetConfig: vi.fn().mockResolvedValue({ removeBranding: false, tags: [] }) }));

import { FeedbackWidget } from "../src/widget";

(globalThis as Record<string, unknown>).__WIDGET_VERSION__ = "2.0.0";

// The computed values Chrome reports for an untouched element (measured, not assumed).
const INITIAL = {
  transform: "none", translate: "none", rotate: "none", scale: "none",
  filter: "none", backdropFilter: "none", perspective: "none",
  willChange: "auto", contain: "none", backgroundColor: "rgba(0, 0, 0, 0)",
};
// translateZ(0) computes to an identity matrix; using the real computed string keeps the fixture
// honest about what the predicate actually sees.
const TRANSFORMED = { ...INITIAL, transform: "matrix(1, 0, 0, 1, 0, 0)" };

let capturing: Set<Element>;
const root = () => document.querySelector("[data-burnside-steps]") as HTMLElement;

beforeEach(() => {
  capturing = new Set();
  document.documentElement.innerHTML = "<head></head><body><main id='page'>page</main></body>";
  vi.stubGlobal("getComputedStyle", (el: Element) => (capturing.has(el) ? TRANSFORMED : INITIAL));
  Object.defineProperty(window, "location", { value: new URL("https://example.com/p"), writable: true });
});
afterEach(() => vi.unstubAllGlobals());

const mountWidget = () => {
  const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "on" }, () => []);
  w.mount();
  return w;
};

describe("escaping a capturing ancestor", () => {
  it("stays in body on a page that does not capture", () => {
    mountWidget();
    expect(root().parentElement, "moved itself out of body for no reason").toBe(document.body);
  });

  it("moves out of a transformed body, which would otherwise park it off screen", () => {
    capturing.add(document.body);
    mountWidget();
    expect(root().parentElement).toBe(document.documentElement);
  });

  // The break: only checking body. A transform on a wrapper div captures exactly the same way,
  // and app shells that wrap everything in one div are the common case, not the exotic one.
  it("moves out from under a transformed wrapper, not only a transformed body", () => {
    const wrap = document.createElement("div");
    document.body.appendChild(wrap);
    capturing.add(wrap);
    const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "on" }, () => []);
    // Mount, then move under the wrapper, then let the recheck run -- the same shape as a host
    // page that reparents our node, which app frameworks do.
    w.mount();
    wrap.appendChild(root());
    window.dispatchEvent(new Event("resize"));
    expect(root().parentElement).toBe(document.documentElement);
  });

  // The wrapper test above puts the capturing element directly above the widget, so a walk that
  // only checks the immediate parent passes it. Capture is inherited down an arbitrary chain -- an
  // app shell three divs deep captures exactly as hard as body does -- and this is the case that
  // distinguishes a walk from a single lookup.
  it("looks past the immediate parent, up the whole chain", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    document.body.appendChild(outer);
    capturing.add(outer); // NOT inner, and not body

    const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "on" }, () => []);
    w.mount();
    inner.appendChild(root());
    window.dispatchEvent(new Event("resize"));
    expect(root().parentElement, "only the widget's immediate parent was checked").toBe(document.documentElement);
  });

  // Measured: with <html> itself transformed, a fixed child of <html> sits at top -1500 at
  // scrollY 1500 -- exactly as far off screen as one under <body>. There is no reparenting fix,
  // so the widget says so once rather than moving itself somewhere that changes nothing.
  it("reports, rather than pretends, when the root element is the one capturing", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    capturing.add(document.documentElement);
    mountWidget();
    expect(err.mock.calls.flat().join(" ")).toMatch(/BurnsideSteps/);
    err.mockRestore();
  });

  it("does not cry wolf about the root element on a healthy page", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    mountWidget();
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  // A responsive stylesheet can add a transform at a breakpoint, so the answer at mount time is
  // not the answer forever.
  it("rechecks when the viewport changes, because a breakpoint can add a transform", () => {
    mountWidget();
    expect(root().parentElement).toBe(document.body);
    capturing.add(document.body);
    window.dispatchEvent(new Event("resize"));
    expect(root().parentElement).toBe(document.documentElement);
  });

  it("leaves the widget working after the move", () => {
    capturing.add(document.body);
    const w = mountWidget();
    expect(root().shadowRoot!.querySelector(".bs-rail"), "the shadow root did not survive reparenting").not.toBeNull();
    expect(() => w.hide()).not.toThrow();
  });
});
