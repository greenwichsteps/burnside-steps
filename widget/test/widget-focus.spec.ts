import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// open() hides the rail that contains the focused launcher, so focus falls to <body> unless the
// widget moves it. An overlay with no role="dialog", no aria-modal and no accessible name, over a
// host page that is neither inert nor aria-hidden, lets the fourth Tab land on one of the
// customer's own page links, underneath an opaque overlay the visitor cannot see past; and an
// Escape that restores focus to nothing loses it again.
//
// Every one of those is a keyboard user losing their place in someone else's page because our
// widget was on it.

vi.mock("../src/capture", () => ({
  captureViewport: async () => { const c = document.createElement("canvas"); c.width = 800; c.height = 600; return c; },
  burnPin: (c: HTMLCanvasElement) => c,
  canvasToJpegBlob: vi.fn(),
  warmCapture: vi.fn(),
}));
vi.mock("../src/submit", () => ({ submitFeedback: vi.fn() }));
vi.mock("../src/gate", () => ({ checkAccessKey: vi.fn() }));
vi.mock("../src/branding", () => ({ fetchWidgetConfig: vi.fn().mockResolvedValue({ removeBranding: false, tags: [] }) }));

import { FeedbackWidget } from "../src/widget";

(globalThis as Record<string, unknown>).__WIDGET_VERSION__ = "2.0.0";

const root = () => document.querySelector("[data-burnside-steps]") as HTMLElement;
const shadow = () => root().shadowRoot!;
const overlay = () => shadow().querySelector(".bs-annotator") as HTMLElement;
const launcher = () => shadow().querySelector(".bs-rail button") as HTMLButtonElement;
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

let widget: FeedbackWidget;

beforeEach(() => {
  document.body.innerHTML = `<main id="page"><a href="#one" id="one">one</a><button id="two">two</button></main>`;
  Object.defineProperty(window, "location", { value: new URL("https://example.com/pricing"), writable: true });
  widget = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "on" }, () => []);
  widget.mount();
});
afterEach(() => { root()?.remove(); document.body.innerHTML = ""; });

async function openIt() {
  launcher().focus();
  await widget.open();
  await flush();
}

describe("opening the annotator", () => {
  it("moves focus into the overlay instead of dropping it on the page", async () => {
    await openIt();
    expect(shadow().activeElement, "focus fell out of the widget when the rail hid the focused launcher").not.toBeNull();
    expect(overlay().contains(shadow().activeElement), "focus is in the widget but outside the overlay").toBe(true);
  });

  // The break: an opaque, full-viewport surface that assistive technology is told nothing about.
  // Without the role a screen reader reads it as a plain div; without a name it is announced as
  // "dialog" and nothing else.
  it("announces itself as a modal dialog with a name", async () => {
    await openIt();
    expect(overlay().getAttribute("role")).toBe("dialog");
    expect(overlay().getAttribute("aria-modal")).toBe("true");
    expect(overlay().getAttribute("aria-label")?.trim(), "a dialog with no name is announced as just \"dialog\"").toBeTruthy();
  });

  // The break: tabbing straight out of an overlay that covers the whole viewport, onto controls
  // the visitor cannot see. inert is what makes the rest of the page unreachable AND unclickable,
  // which aria-hidden alone does not.
  it("makes the rest of the host page inert while it is up", async () => {
    await openIt();
    expect(document.getElementById("page")!.hasAttribute("inert"), "the customer's page is still tabbable underneath").toBe(true);
  });

  it("does not make its own root inert along with the page", async () => {
    await openIt();
    expect(root().hasAttribute("inert"), "the widget inerted itself, so nothing in it can be used").toBe(false);
  });
});

describe("the focus trap", () => {
  const focusables = () => [...overlay().querySelectorAll<HTMLElement>('[tabindex="0"], button')];
  const tab = (from: HTMLElement, shift = false) =>
    from.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true }));

  it("wraps from the last control back to the first", async () => {
    await openIt();
    const els = focusables();
    expect(els.length, "nothing focusable in the overlay to trap").toBeGreaterThan(1);
    els.at(-1)!.focus();
    tab(els.at(-1)!);
    expect(shadow().activeElement).toBe(els[0]);
  });

  it("wraps backwards from the first control to the last", async () => {
    await openIt();
    const els = focusables();
    els[0]!.focus();
    tab(els[0]!, true);
    expect(shadow().activeElement).toBe(els.at(-1));
  });

  // Without this, deleting the `e.key !== "Tab"` check would leave every test green. The handler
  // then runs on every keydown, and on the LAST control in the tab order any keystroke wraps
  // focus to the first -- so typing a letter in the final field of the popover throws the
  // reporter back to the top of the dialog mid-word. Nothing else here would notice.
  it("ignores keys that are not Tab, so typing in the last field does not jump focus", async () => {
    await openIt();
    const els = focusables();
    const last = els.at(-1)!;
    last.focus();
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    expect(shadow().activeElement, "a plain keystroke moved focus").toBe(last);
  });

  // The break this catches is the over-eager trap: swallowing every Tab, so focus never moves
  // between the controls inside the dialog either.
  it("still moves between controls in the middle of the dialog", async () => {
    await openIt();
    const els = focusables();
    els[0]!.focus();
    const handled = !tab(els[0]!); // preventDefault() returns false from dispatchEvent
    expect(handled, "Tab was swallowed on a control that is not the last one").toBe(false);
  });
});

describe("closing it", () => {
  const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  it("gives focus back to the control that opened it", async () => {
    await openIt();
    // Without this the test passes vacuously: if opening never moves focus, the launcher is
    // still focused at the end and "restored" is indistinguishable from "never left".
    expect(shadow().activeElement, "focus never left the launcher, so this proves nothing about restoring it").not.toBe(launcher());
    escape();
    await flush();
    expect(shadow().activeElement, "focus was left on nothing, so tabbing restarts at the top of the page").toBe(launcher());
  });

  it("gives the host page back", async () => {
    await openIt();
    escape();
    await flush();
    expect(document.getElementById("page")!.hasAttribute("inert"), "the page is still inert after the overlay closed, so nothing on it works").toBe(false);
  });

  it("leaves nothing inert if it never opened", () => {
    expect(document.getElementById("page")!.hasAttribute("inert")).toBe(false);
  });
});

/**
 * The dialog's accessible name must not describe a step the reporter has already finished.
 *
 * There is exactly one dialog on this path, not two: `showPopover` appends the popover INSIDE the
 * annotator overlay and only calls enterModal on the popover itself when there is no overlay to
 * anchor to (the capture-failed, comment-only fallback). So on the normal path the overlay stays
 * the dialog, and a fixed name would stay "Place a pin on the screenshot, or press Escape to
 * cancel" while it contained a title, a description and a Send button, with the pin already placed.
 *
 * Nothing re-reads a dialog name on a whim, so this is quiet rather than loud: it surfaces when
 * somebody re-enters the dialog, or asks a screen reader where they are, and gets instructions for
 * a step that is behind them.
 */
describe("the dialog's name follows the stage it is on", () => {
  const placePin = async () => {
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    await flush();
  };

  it("asks for a pin while it is still waiting for one", async () => {
    await openIt();
    expect(overlay().getAttribute("aria-label")).toMatch(/place a pin/i);
  });

  it("stops asking for a pin once one is placed", async () => {
    await openIt();
    await placePin();
    expect(overlay().getAttribute("aria-label"),
      "the dialog still instructs a step the reporter has completed").not.toMatch(/place a pin/i);
  });

  it("names the stage it moved to, rather than going nameless", async () => {
    await openIt();
    await placePin();
    // Still a dialog, so it still needs a name -- silence here would trade one defect for the
    // nameless dialog the tests above guard against.
    expect(overlay().getAttribute("aria-label")?.trim(),
      "a dialog with no name is announced as just \"dialog\"").toBeTruthy();
    expect(overlay().getAttribute("aria-label")).toMatch(/feedback|describe|send/i);
  });

  it("still offers Escape, which is true at both stages", async () => {
    await openIt();
    await placePin();
    expect(overlay().getAttribute("aria-label")).toMatch(/escape/i);
  });
});
