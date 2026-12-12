import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The widget's open, pin, capture, send and close behaviors, one by one. The capture module is
// mocked as widget.spec.ts mocks it; `capture.fail` makes the next capture fail with a reason, the
// way the real one reports it through its out-parameter.
const capture = vi.hoisted(() => ({ fail: null as null | "csp" | "timeout" | "error" }));
vi.mock("../src/capture", () => ({
  captureViewport: async (_mask: unknown, out?: { failed?: string }) => {
    if (capture.fail) { if (out) out.failed = capture.fail; return null; }
    const c = document.createElement("canvas"); c.width = 800; c.height = 600; return c;
  },
  burnPin: (c: HTMLCanvasElement) => c,
  canvasToJpegBlob: async () => new Blob([new Uint8Array([1])], { type: "image/jpeg" }),
  warmCapture: () => {},
}));
const { submitFeedback } = vi.hoisted(() => ({ submitFeedback: vi.fn() }));
vi.mock("../src/submit", () => ({ submitFeedback }));
vi.mock("../src/gate", () => ({ checkAccessKey: vi.fn() }));
const { fetchWidgetConfig } = vi.hoisted(() => ({ fetchWidgetConfig: vi.fn() }));
vi.mock("../src/branding", () => ({ fetchWidgetConfig }));
vi.mock("../src/ticket", () => ({ fetchTicket: vi.fn().mockResolvedValue(undefined) }));

import { FeedbackWidget, placeBesidePin } from "../src/widget";
import { Popover } from "../src/popover";
import type { WidgetConfig } from "../src/types";

(globalThis as Record<string, unknown>).__WIDGET_VERSION__ = "2.0.0";

const root = () => document.querySelector("[data-burnside-steps]") as HTMLElement;
const shadow = () => root().shadowRoot!;
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const LOADED = { removeBranding: false, tags: [{ id: "bug", name: "Bug" }], keyParam: "burnside", configLoaded: true };

function mount(mode: WidgetConfig["mode"] = "on"): FeedbackWidget {
  Object.defineProperty(window, "location", { value: new URL("https://example.com/pricing"), writable: true });
  const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode }, () => []);
  w.mount();
  return w;
}
const RECT = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
function pin(x = 400, y = 300): void {
  const surface = shadow().querySelector(".bs-surface") as HTMLElement;
  surface.getBoundingClientRect = () => RECT;
  surface.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true }));
}
function send(title = "Broken"): void {
  (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = title;
  (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
}

beforeEach(() => {
  document.body.innerHTML = `<main id="page"><button id="host">host</button></main>`;
  capture.fail = null;
  submitFeedback.mockReset();
  fetchWidgetConfig.mockReset();
  fetchWidgetConfig.mockResolvedValue(LOADED);
  sessionStorage.clear();
});
afterEach(() => { root()?.remove(); vi.restoreAllMocks(); });

describe("open() and hide() when the mode keeps the widget hidden", () => {
  it("open() in manual mode shows the report, and closing it hides the widget again", async () => {
    const w = mount("manual");
    expect(root().style.display, "control: manual mode starts hidden").toBe("none");
    await w.open();
    expect(root().style.display, "the report opened inside a hidden widget").toBe("");
    expect(shadow().querySelector(".bs-annotator")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(root().style.display, "the hidden mode came back on").toBe("none");
    expect(document.getElementById("page")!.hasAttribute("inert"), "the page stayed unusable").toBe(false);
  });

  it("hide() with a report open closes it, so the page is usable again", async () => {
    const w = mount();
    await w.open();
    expect(document.getElementById("page")!.hasAttribute("inert"), "control: the report is modal").toBe(true);
    w.hide();
    expect(document.getElementById("page")!.hasAttribute("inert")).toBe(false);
    expect(shadow().querySelector(".bs-annotator")).toBeNull();
  });

  it("a second open() while a report is up does nothing", async () => {
    const w = mount();
    await w.open();
    await w.open();
    expect(shadow().querySelectorAll(".bs-annotator")).toHaveLength(1);
  });
});

describe("the pin and the prompt", () => {
  it("once the form is up, the prompt and the annotator's ✕ go and the surface leaves the Tab order", async () => {
    const w = mount();
    await w.open();
    expect(shadow().querySelector(".bs-chip"), "control: the prompt shows while placing").not.toBeNull();
    pin();
    expect(shadow().querySelector(".bs-chip")).toBeNull();
    expect(shadow().querySelector(".bs-cancel"), "two ✕ on screen").toBeNull();
    expect((shadow().querySelector(".bs-surface") as HTMLElement).tabIndex).toBe(-1);
  });

  it("arrow keys on the surface don't move a placed pin", async () => {
    const w = mount();
    await w.open();
    pin(400, 300);
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect((shadow().querySelector(".bs-pin") as HTMLElement).style.left).toBe("50%");
  });
});

describe("a failed screenshot", () => {
  it("the form says so, and the report carries why", async () => {
    capture.fail = "csp";
    submitFeedback.mockResolvedValue({ ok: true });
    const w = mount();
    await w.open();
    const note = shadow().querySelector(".bs-shot-failed");
    expect(note?.textContent).toBe("The screenshot couldn't be taken. Your report will be submitted without it.");
    expect(shadow().querySelector(".bs-popover")!.classList.contains("bs-pop-alone"), "no backdrop over an inert page").toBe(true);
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalled());
    expect(submitFeedback.mock.calls[0]![1].captureFailed).toBe("csp");
  });

  it("a report with a screenshot carries no failure", async () => {
    submitFeedback.mockResolvedValue({ ok: true });
    const w = mount();
    await w.open();
    pin();
    expect(shadow().querySelector(".bs-shot-failed")).toBeNull();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalled());
    expect(submitFeedback.mock.calls[0]![1].captureFailed).toBeUndefined();
  });
});

describe("the project's settings", () => {
  it("a failed fetch is asked again on the next open, not kept for the visit", async () => {
    fetchWidgetConfig.mockResolvedValueOnce({ removeBranding: false, tags: [], keyParam: "burnside", configLoaded: false });
    const w = mount("manual");
    await w.open();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await w.open();
    expect(fetchWidgetConfig).toHaveBeenCalledTimes(2);
    pin();
    expect(shadow().querySelector(".bs-tag-add"), "the second open still has no tags").not.toBeNull();
  });
});

describe("sending", () => {
  it("Escape while a report is sending does not throw it away", async () => {
    let finish!: (v: { ok: true }) => void;
    submitFeedback.mockImplementation(() => new Promise((r) => { finish = r; }));
    const w = mount();
    await w.open();
    pin();
    send();
    await flush();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(shadow().querySelector(".bs-popover"), "Escape discarded a send in flight").not.toBeNull();
    finish({ ok: true });
    await flush();
    expect(shadow().querySelector(".bs-send")!.textContent).toBe("Submitted");
  });

  it("after two \"couldn't confirm\" answers in a row, the next press sends under a new id", async () => {
    submitFeedback.mockResolvedValue({ ok: false, reason: "maybe-filed", maybeFiled: true });
    const w = mount();
    await w.open();
    pin();
    const press = async () => { (shadow().querySelector(".bs-send") as HTMLButtonElement).click(); await flush(); await vi.waitFor(() => expect(shadow().querySelector(".bs-send")!.getAttribute("aria-disabled")).toBeNull()); };
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    await press();
    await press();
    await press();
    const ids = submitFeedback.mock.calls.map((c) => c[1].submissionId as string);
    expect(ids[0], "the first resend must still replay the first attempt").toBe(ids[1]);
    expect(ids[2], "a third press can never send: the relay answers from its record").not.toBe(ids[1]);
  });

  it("a page element added while the form is open is inert too, and released with the rest", async () => {
    const w = mount();
    await w.open();
    const late = document.createElement("div");
    late.id = "chat";
    document.body.appendChild(late);
    await flush();
    expect(late.hasAttribute("inert"), "a chat bubble added later stayed clickable behind the form").toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(late.hasAttribute("inert")).toBe(false);
  });
});

describe("the form", () => {
  const make = () => {
    const onSubmit = vi.fn();
    const p = new Popover({ onSubmit, onCancel: () => {}, tags: [] });
    document.body.appendChild(p.el);
    return { p, onSubmit, title: p.el.querySelector(".bs-title") as HTMLTextAreaElement, send: p.el.querySelector(".bs-send") as HTMLButtonElement };
  };

  it("a press while sending is ignored, and a failure puts focus back on Send", () => {
    const { p, onSubmit, title, send } = make();
    title.value = "Broken";
    send.click();
    p.setSending();
    send.click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    send.focus();
    p.setError("transient");
    expect(document.activeElement).toBe(send);
    expect(send.getAttribute("aria-disabled")).toBeNull();
  });

  it("Enter that confirms an input-method candidate does not send", () => {
    const { onSubmit, title } = make();
    title.value = "壊れた";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
    expect(onSubmit).not.toHaveBeenCalled();
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(onSubmit, "control: a plain Enter sends").toHaveBeenCalledTimes(1);
  });

  it("the title is one line: a pasted line break becomes a space", () => {
    const { title } = make();
    title.value = "Checkout\nbutton hidden";
    title.dispatchEvent(new Event("input"));
    expect(title.value).toBe("Checkout button hidden");
  });
});

describe("closing a form with typed text asks first", () => {
  const esc = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  const type = (v: string) => { (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = v; };
  const up = async () => { const w = mount(); await w.open(); pin(); return w; };

  it("Escape with nothing typed closes at once", async () => {
    await up();
    esc();
    expect(shadow().querySelector(".bs-popover")).toBeNull();
  });

  it("Escape with a title typed asks, and Discard is what closes it", async () => {
    await up();
    type("Checkout button hidden");
    esc();
    expect(shadow().querySelector(".bs-popover"), "a typed report was thrown away by one Escape").not.toBeNull();
    expect(shadow().querySelector(".bs-confirm-q")!.textContent).toBe("Discard this report?");
    expect(shadow().activeElement, "Enter after a stray Escape must keep the report").toBe(shadow().querySelector(".bs-confirm-keep"));
    (shadow().querySelector(".bs-confirm-discard") as HTMLButtonElement).click();
    expect(shadow().querySelector(".bs-popover")).toBeNull();
  });

  it("Keep writing, or Escape again, backs out and keeps the text", async () => {
    await up();
    type("Checkout button hidden");
    esc();
    (shadow().querySelector(".bs-confirm-keep") as HTMLButtonElement).click();
    expect(shadow().querySelector(".bs-confirm")).toBeNull();
    esc(); esc();
    expect(shadow().querySelector(".bs-confirm"), "a second Escape discarded instead of backing out").toBeNull();
    expect((shadow().querySelector(".bs-title") as HTMLTextAreaElement).value).toBe("Checkout button hidden");
  });

  it("the form's own ✕ asks too, and a description alone counts as typed", async () => {
    await up();
    (shadow().querySelector(".bs-desc") as HTMLTextAreaElement).value = "Details only";
    (shadow().querySelector(".bs-pop-close") as HTMLButtonElement).click();
    expect(shadow().querySelector(".bs-confirm")).not.toBeNull();
  });

  it("once submitted there is nothing to lose, so Escape closes", async () => {
    submitFeedback.mockResolvedValue({ ok: true });
    await up();
    send("Checkout button hidden");
    await vi.waitFor(() => expect(shadow().querySelector(".bs-send")!.textContent).toBe("Submitted"));
    esc();
    expect(shadow().querySelector(".bs-popover")).toBeNull();
  });

  it("Escape in the name field backs out of the name only", async () => {
    await up();
    type("Checkout button hidden");
    (shadow().querySelector(".bs-pop-name") as HTMLButtonElement).click();
    const name = shadow().querySelector(".bs-name") as HTMLInputElement;
    name.value = "Jane";
    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    expect(shadow().querySelector(".bs-popover"), "the report closed").not.toBeNull();
    expect(shadow().querySelector(".bs-confirm"), "the name's Escape reached the form").toBeNull();
    expect(name.value, "the abandoned name was kept").toBe("");
  });

  it("the Escape that cancels an input-method composition is not a close", async () => {
    await up();
    type("壊れた");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true }));
    expect(shadow().querySelector(".bs-confirm")).toBeNull();
    expect(shadow().querySelector(".bs-popover")).not.toBeNull();
  });
});

describe("a success with a notice stays long enough to read", () => {
  afterEach(() => vi.useRealTimers());

  it("a plain success closes after 1.5 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    submitFeedback.mockResolvedValue({ ok: true });
    const w = mount(); await w.open(); pin(); send();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(shadow().querySelector(".bs-send")!.textContent).toBe("Submitted"));
    await vi.advanceTimersByTimeAsync(1600);
    expect(shadow().querySelector(".bs-popover")).toBeNull();
  });

  it("a dropped screenshot's notice is still up after 5 seconds, and gone after 6", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    submitFeedback.mockResolvedValue({ ok: true, shotSkipped: true, shotSkippedReason: "storage" });
    const w = mount(); await w.open(); pin(); send();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(shadow().querySelector(".bs-send")!.textContent).toBe("Submitted"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(shadow().querySelector(".bs-notice")?.textContent, "closed before it could be read").toMatch(/can't store more screenshots/);
    await vi.advanceTimersByTimeAsync(1100);
    expect(shadow().querySelector(".bs-popover")).toBeNull();
  });
});

describe("tags", () => {
  it("say whether they're selected, and opening them moves focus to the first", () => {
    const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [{ id: "bug", name: "Bug" }, { id: "copy", name: "Copy" }] });
    document.body.appendChild(p.el);
    (p.el.querySelector(".bs-tag-add") as HTMLButtonElement).click();
    const [bug, copy] = [...p.el.querySelectorAll<HTMLElement>(".bs-tag-chip")];
    expect(document.activeElement, "focus fell to the page").toBe(bug);
    expect(bug!.getAttribute("aria-pressed")).toBe("false");
    bug!.click();
    expect(bug!.getAttribute("aria-pressed")).toBe("true");
    expect(copy!.getAttribute("aria-pressed")).toBe("false");
    bug!.click();
    expect(bug!.getAttribute("aria-pressed")).toBe("false");
    p.el.remove();
  });
});

describe("where the form goes", () => {
  it("below and right of the pin when there's room", () => {
    expect(placeBesidePin(100, 100, 340, 280, 1280, 800)).toEqual({ left: 116, top: 116 });
  });

  it("never on top of a pin near the bottom-right corner", () => {
    const px = 1250, py = 780;
    const { left, top } = placeBesidePin(px, py, 340, 280, 1280, 800);
    const covers = px > left - 14 && px < left + 340 + 14 && py > top - 14 && py < top + 280 + 14;
    expect(covers, `the form at ${left},${top} covers the pin`).toBe(false);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(top).toBeGreaterThanOrEqual(8);
  });

  it("stays inside the window on a phone", () => {
    const { left, top } = placeBesidePin(200, 600, 288, 400, 320, 640);
    expect(left + 288).toBeLessThanOrEqual(320 - 8);
    expect(top + 400).toBeLessThanOrEqual(640 - 8);
    expect(top).toBeGreaterThanOrEqual(8);
  });
});
