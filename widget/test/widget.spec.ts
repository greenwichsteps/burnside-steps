import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the capture MODULE (not snapdom): jsdom has no 2d context, so the real
// captureViewport() returns null and the annotator path would never run.
// canvasToJpegBlob is a hoisted spy so a test can make it return null, the way the
// real one does when the encoded JPEG exceeds its size cap.
const { canvasToJpegBlob } = vi.hoisted(() => ({ canvasToJpegBlob: vi.fn() }));
// Lets one test stand in for the capture library logging while it works.
const duringCapture = vi.hoisted(() => ({ run: null as null | (() => void), gate: null as null | Promise<void> }));
// Starts loading the screenshot code; a spy, so a test can see when intent triggered it.
const { warmCapture } = vi.hoisted(() => ({ warmCapture: vi.fn() }));
vi.mock("../src/capture", () => ({
  captureViewport: async () => { duringCapture.run?.(); if (duringCapture.gate) await duringCapture.gate; const c = document.createElement("canvas"); c.width = 800; c.height = 600; return c; },
  burnPin: (c: HTMLCanvasElement) => c,
  canvasToJpegBlob,
  warmCapture,
}));
const { submitFeedback } = vi.hoisted(() => ({ submitFeedback: vi.fn() }));
vi.mock("../src/submit", () => ({ submitFeedback }));
const { checkAccessKey } = vi.hoisted(() => ({ checkAccessKey: vi.fn() }));
vi.mock("../src/gate", () => ({ checkAccessKey }));
const { fetchWidgetConfig } = vi.hoisted(() => ({
  fetchWidgetConfig: vi.fn().mockResolvedValue({ removeBranding: false, tags: [] }),
}));
vi.mock("../src/branding", () => ({ fetchWidgetConfig }));
// The submit ticket, fetched at Send. Resolves to no ticket unless a test says otherwise.
const { fetchTicket } = vi.hoisted(() => ({ fetchTicket: vi.fn() }));
vi.mock("../src/ticket", () => ({ fetchTicket }));

import { FeedbackWidget } from "../src/widget";
import { runAxe, AXE_TIMEOUT } from "./helpers/run-axe";
import { withConstructedSheets, withoutConstructedSheets } from "./helpers/constructed-sheets";
import { installConsoleBuffer } from "../src/console-buffer";
import type { WidgetConfig } from "../src/types";

(globalThis as Record<string, unknown>).__WIDGET_VERSION__ = "2.0.0";

const root = () => document.querySelector("[data-burnside-steps]") as HTMLElement;
const shadow = () => root().shadowRoot!;

// Awaits several real microtask ticks so chained `await`s inside the mocked
// capture/submit pipeline (which stay on the microtask queue, not the fake
// timer queue) get a chance to settle without relying on vi.waitFor's
// timer-based polling — which can deadlock once fake timers are active.
async function flushMicrotasks(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function mount(mode: WidgetConfig["mode"] = "on", over: Partial<WidgetConfig> = {}): FeedbackWidget {
  Object.defineProperty(window, "location", { value: new URL("https://example.com/pricing"), writable: true });
  const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode, ...over }, () => []);
  w.mount();
  return w;
}

function mountKey(search: string): void {
  Object.defineProperty(window, "location", { value: new URL(`https://example.com/p${search}`), writable: true });
  new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "key" }, () => []).mount();
}

beforeEach(() => {
  document.body.innerHTML = "";
  submitFeedback.mockReset();
  checkAccessKey.mockReset();
  canvasToJpegBlob.mockReset();
  canvasToJpegBlob.mockResolvedValue(new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
  fetchTicket.mockReset();
  fetchTicket.mockResolvedValue(undefined);
  // Reset, not left to restoreAllMocks: that does not undo a vi.fn's mockImplementation, so one
  // test's implementation would carry into every test after it.
  fetchWidgetConfig.mockReset();
  fetchWidgetConfig.mockResolvedValue({ removeBranding: false, tags: [] });
  sessionStorage.clear();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); duringCapture.run = null; duringCapture.gate = null; warmCapture.mockClear(); });

describe("FeedbackWidget", () => {
  it("mode 'on' shows the rail; 'manual' hides the root", () => {
    mount("on");
    expect(shadow().querySelector(".bs-rail")).toBeTruthy();
    document.body.innerHTML = "";
    const w = mount("manual");
    expect(root().style.display).toBe("none");
    w.show();
    expect(root().style.display).not.toBe("none");
  });

  it("the root is hidden at creation, before it is ever appended to the page", () => {
    // Structural check: applyVisibility() runs after document.body.appendChild()
    // inside mount(), so anything that threw in between would leave the root
    // at its unset (visible) display. Spy on appendChild to observe
    // the root's display the instant it enters the document, i.e. before
    // applyVisibility() has had a chance to run.
    let displayOnAppend: string | undefined;
    const spy = vi
      .spyOn(document.body, "appendChild")
      .mockImplementation(function (this: Node, node: Node) {
        const el = node as HTMLElement;
        if (el.getAttribute?.("data-burnside-steps") === "") displayOnAppend = el.style.display;
        return Node.prototype.appendChild.call(this, node);
      });
    try {
      mount("on");
    } finally {
      spy.mockRestore();
    }
    expect(displayOnAppend).toBe("none");
    // And mode "on" still ends up visible once mount() completes.
    expect(root().style.display).toBe("");
  });

  it("camera → capture → annotator; a pin click opens the popover", async () => {
    const w = mount();
    await w.open();
    expect(shadow().querySelector(".bs-annotator")).toBeTruthy();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    expect(shadow().querySelector(".bs-popover")).toBeTruthy();
  });

  // A second click that moved the pin while the form's preview kept the first one would have the
  // visitor check one image and send another. Once the form is up, the pin stays.
  it("a second surface click neither moves the pin nor stacks a second popover", async () => {
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;

    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    surface.dispatchEvent(new MouseEvent("click", { clientX: 200, clientY: 150, bubbles: true }));
    expect(shadow().querySelectorAll(".bs-popover")).toHaveLength(1);
    const pin = shadow().querySelector(".bs-pin") as HTMLElement;
    expect(pin.style.left, "the pin moved after the form opened").toBe("50%");   // 400/800, the first click
    expect(pin.style.top).toBe("50%");    // 300/600
    expect(shadow().querySelector(".bs-chip"), "the prompt to click is still up").toBeNull();
  });

  it("submits a meta with title/description/pin and retains on error", async () => {
    submitFeedback.mockResolvedValue({ ok: false, error: "Network error" });
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    (shadow().querySelector(".bs-send") as HTMLButtonElement).click();

    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalled());
    const meta = submitFeedback.mock.calls[0]![1];
    expect(meta.title).toBe("Broken");
    expect(meta.pin).toEqual({ xPct: 0.5, yPct: 0.5 });
    expect(meta.url).toBe("https://example.com/pricing");
    await vi.waitFor(() => expect(shadow().querySelector(".bs-status")!.textContent).toContain("Try again"));
    expect((shadow().querySelector(".bs-title") as HTMLTextAreaElement).value).toBe("Broken");
  });

  // The wiring. rejection-reasons.spec.ts proves each reason's copy; this proves the widget hands
  // the reason over at all. Passing only two booleans would make a 429 read "Try again".
  it("shows the relay's reason for a failure, not a generic retry", async () => {
    submitFeedback.mockResolvedValue({ ok: false, error: "rate limited", reason: "rate-limited" });
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(shadow().querySelector(".bs-status")!.textContent).toContain("Wait a minute"));
    expect(shadow().querySelector(".bs-send")!.textContent).toBe("Submit again");
  });

  it("a successful submit turns Send into Submitted, then closes after 1500ms", async () => {
    vi.useFakeTimers();
    try {
      submitFeedback.mockResolvedValue({ ok: true, issueUrl: "https://linear.app/x/ENG-1" });
      const w = mount();
      await w.open();
      const surface = shadow().querySelector(".bs-surface") as HTMLElement;
      surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
      surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Fixed now";
      (shadow().querySelector(".bs-send") as HTMLButtonElement).click();

      // submitFeedback already resolves; flush the microtask queue so the
      // async onSubmit continuation (setDone + scheduling the reset timer) runs.
      await flushMicrotasks();
      expect(shadow().querySelector(".bs-send")?.textContent).toBe("Submitted");
      expect(shadow().querySelector(".bs-notice")?.textContent).toBe("Feedback submitted");
      expect(shadow().querySelector(".bs-popover")).toBeTruthy();

      await vi.advanceTimersByTimeAsync(1499);
      expect(shadow().querySelector(".bs-popover")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(1);
      expect(shadow().querySelector(".bs-popover")).toBeNull();
      expect((shadow().querySelector(".bs-rail") as HTMLElement).style.display).not.toBe("none");
    } finally {
      vi.useRealTimers();
    }
  });

  // On a page with a header, a main and a footer, axe flags a widget outside any landmark as the
  // only content outside one ("region"). Every operator who scans their site would see that against
  // the widget. So the widget is a labeled region of its own.
  it("sits in a landmark of its own, so a page with landmarks has no content outside one", async () => {
    document.body.innerHTML = "<header><a href=\"/\">Home</a></header><main><h1>Page</h1><p>Text</p></main><footer><p>Footer</p></footer>";
    mount("on");
    expect(root().getAttribute("role")).toBe("region");
    expect(root().getAttribute("aria-label")).toBe("Website feedback");
    const res = await runAxe(document.body, { runOnly: { type: "rule", values: ["region"] }, resultTypes: ["violations"] });
    expect(res.violations.map((v) => v.nodes.map((n) => n.target.join(" ")).join(", "))).toEqual([]);
  }, AXE_TIMEOUT);

  // Load the screenshot code when a report looks likely, so the press does not wait on it.
  it("starts loading the screenshot code when the camera button is hovered", () => {
    mount("on");
    expect(warmCapture).not.toHaveBeenCalled();
    shadow().querySelector(".bs-primary")!.dispatchEvent(new Event("pointerenter"));
    expect(warmCapture).toHaveBeenCalled();
  });

  // A slow first screenshot would leave nothing on screen for seconds: the rail hides and nothing
  // replaces it. A short note appears once it has taken a moment; a quick one never shows it.
  describe("while the screenshot is being taken", () => {
    const busy = () => shadow().querySelector<HTMLElement>(".bs-busy");

    it("shows a note once it takes longer than a moment, and removes it when the screenshot is ready", async () => {
      vi.useFakeTimers();
      try {
        let release!: () => void;
        duringCapture.gate = new Promise<void>((r) => { release = r; });
        const w = mount("on");
        const opening = w.open();
        await flushMicrotasks();
        expect(busy(), "not straight away").toBeNull();
        vi.advanceTimersByTime(300);
        expect(busy()?.textContent).toBe("Taking a screenshot…");
        expect(busy()!.getAttribute("role")).toBe("status");
        release();
        await opening;
        await flushMicrotasks();
        expect(busy()).toBeNull();
        expect(shadow().querySelector(".bs-surface"), "control: the screenshot step is showing").not.toBeNull();
      } finally { vi.useRealTimers(); }
    });

    it("never shows it for a quick screenshot", async () => {
      vi.useFakeTimers();
      try {
        const w = mount("on");
        await w.open();
        vi.advanceTimersByTime(1000);
        expect(busy()).toBeNull();
      } finally { vi.useRealTimers(); }
    });
  });

  // The unit tests cover config parsing, the submit short-circuit, and the success copy
  // separately. This one proves they are actually wired together: a dry-run config has
  // to reach setDone, or the demo would claim delivery that never happened.
  it("a dry-run submit confirms without claiming anything was filed", async () => {
    submitFeedback.mockResolvedValue({ ok: true });
    const w = mount("on", { dryRun: true });
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Just trying it";
    (shadow().querySelector(".bs-send") as HTMLButtonElement).click();

    await flushMicrotasks();
    expect(shadow().querySelector(".bs-notice")?.textContent).toBe("Demo only. Nothing was filed.");
  });

  // A demo page can draw the visitor's own report as the issue a tracker would get. The widget's
  // shadow root keeps the report from the page, so in dry-run, and only there, it hands it over as
  // an event on window.
  describe("the dry-run report event", () => {
    const EVENT = "burnside:dry-run-report";
    async function send(over: Partial<WidgetConfig>) {
      const seen: CustomEvent[] = [];
      const on = (e: Event) => seen.push(e as CustomEvent);
      window.addEventListener(EVENT, on);
      submitFeedback.mockResolvedValue({ ok: true });
      fetchTicket.mockResolvedValue("ticket-1");
      const w = mount("on", over);
      await w.open();
      const surface = shadow().querySelector(".bs-surface") as HTMLElement;
      surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
      surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Just trying it";
      (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
      await flushMicrotasks();
      window.removeEventListener(EVENT, on);
      return seen;
    }

    it("fires once in dry-run, carrying the report and its screenshot", async () => {
      const seen = await send({ dryRun: true });
      expect(seen).toHaveLength(1);
      const { meta, screenshot } = seen[0]!.detail;
      expect(meta.title).toBe("Just trying it");
      expect(meta.url).toBe("https://example.com/pricing");
      expect(meta.pin).toEqual({ xPct: 0.5, yPct: 0.5 });
      expect(screenshot).toBeInstanceOf(Blob);
    });

    it("leaves out the ticket and the submission id, which mean nothing to the page", async () => {
      const { meta } = (await send({ dryRun: true }))[0]!.detail;
      expect(meta.nonce).toBeUndefined();
      expect(meta.submissionId).toBeUndefined();
    });

    it("never fires for a real report", async () => {
      const seen = await send({});
      expect(submitFeedback, "control: the report was sent").toHaveBeenCalled();
      expect(seen).toEqual([]);
    });

    // A page can draw the report as it arrives. Keeping the frozen screenshot up for the six
    // seconds "Demo only. Nothing was filed." shows would hide that page behind the old one, and the
    // report would seem to take seconds to appear. A page that draws the report says so by
    // canceling the event, and the widget then closes as after a real one.
    it("can be claimed by the page", async () => {
      const seen = await send({ dryRun: true });
      expect(seen[0]!.cancelable, "a page that draws the report has no way to say so").toBe(true);
    });

    async function closesAfter(claim: boolean): Promise<{ notice: string; closedBy: number }> {
      vi.useFakeTimers();
      const on = (e: Event) => { if (claim) e.preventDefault(); };
      window.addEventListener(EVENT, on);
      try {
        submitFeedback.mockResolvedValue({ ok: true });
        fetchTicket.mockResolvedValue(undefined);
        const w = mount("on", { dryRun: true });
        await w.open();
        const surface = shadow().querySelector(".bs-surface") as HTMLElement;
        surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
        surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
        (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Just trying it";
        (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
        await flushMicrotasks();
        expect(shadow().querySelector(".bs-send")?.textContent).toBe("Submitted");
        const notice = shadow().querySelector(".bs-notice")?.textContent ?? "";
        for (const ms of [1500, 6000]) {
          await vi.advanceTimersByTimeAsync(ms - (ms === 6000 ? 1500 : 0) - 1);
          expect(shadow().querySelector(".bs-popover"), `closed before ${ms}ms`).toBeTruthy();
          await vi.advanceTimersByTimeAsync(1);
          if (!shadow().querySelector(".bs-popover")) return { notice, closedBy: ms };
        }
        return { notice, closedBy: Infinity };
      } finally {
        window.removeEventListener(EVENT, on);
        vi.useRealTimers();
      }
    }

    it("closes after 1.5 seconds, as a real report does, when the page draws the report", async () => {
      const { notice, closedBy } = await closesAfter(true);
      expect(notice, "the page shows the report, so the demo notice is not needed").not.toBe("Demo only. Nothing was filed.");
      expect(closedBy, "the frozen screenshot hid the page's report for this long").toBe(1500);
    });

    it("keeps the demo notice up for six seconds when no page draws the report", async () => {
      const { notice, closedBy } = await closesAfter(false);
      expect(notice).toBe("Demo only. Nothing was filed.");
      expect(closedBy).toBe(6000);
    });
  });

  // Two independent ways the image can vanish from an otherwise successful report. Both
  // have to reach the same admission, or the reporter is told the screenshot attached when
  // it did not.
  async function submitWithPin(): Promise<string> {
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Layout breaks";
    (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
    await flushMicrotasks();
    return shadow().querySelector(".bs-notice")?.textContent ?? "";
  }

  it("admits the screenshot was dropped when the browser could not encode it under the cap", async () => {
    submitFeedback.mockResolvedValue({ ok: true, issueUrl: "https://linear.app/x/ENG-1" });
    canvasToJpegBlob.mockResolvedValue(null); // over MAX_BYTES in the real implementation

    const text = await submitWithPin();

    expect(submitFeedback.mock.calls[0]![2]).toBeNull(); // nothing was sent
    expect(text).toBe("Submitted without the screenshot: it was too large to attach.");
  });

  it("admits the screenshot was dropped when the relay reports it as oversized", async () => {
    submitFeedback.mockResolvedValue({ ok: true, issueUrl: "https://linear.app/x/ENG-1", shotTooLarge: true });

    const text = await submitWithPin();

    expect(submitFeedback.mock.calls[0]![2]).toBeInstanceOf(Blob); // the client did send one
    expect(text).toBe("Submitted without the screenshot: it was too large to attach.");
  });

  it("admits the screenshot was not attached when the relay reports the tenant over its storage ceiling", async () => {
    submitFeedback.mockResolvedValue({ ok: true, issueUrl: "https://linear.app/x/ENG-1", shotSkipped: true, shotSkippedReason: "storage" });

    const text = await submitWithPin();

    expect(submitFeedback.mock.calls[0]![2]).toBeInstanceOf(Blob); // the client did send one
    expect(text).toBe("Submitted without the screenshot: this site can't store more screenshots right now.");
  });

  // The relay also drops an image that isn't a JPEG or PNG; that one isn't the site's storage.
  it("a drop the relay gives no reason for says only that the screenshot wasn't included", async () => {
    submitFeedback.mockResolvedValue({ ok: true, issueUrl: "https://linear.app/x/ENG-1", shotSkipped: true });
    expect(await submitWithPin()).toBe("Submitted without the screenshot.");
  });

  it("a normal submit with a screenshot still says nothing about size", async () => {
    submitFeedback.mockResolvedValue({ ok: true, issueUrl: "https://linear.app/x/ENG-1" });

    const text = await submitWithPin();

    expect(text).toBe("Feedback submitted");
    expect(text).not.toMatch(/too large/i);
  });

  // The timer guard itself: a SUCCESSFUL submit schedules the close, then the session
  // changes before it fires; the callback's sessionGen check must keep session 2 alive.
  it("a success's pending close does not wipe a session started after the popover was dismissed", async () => {
    vi.useFakeTimers();
    try {
      submitFeedback.mockResolvedValue({ ok: true });
      const rect = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
      const surface = () => shadow().querySelector(".bs-surface") as HTMLElement;
      const w = mount();
      await w.open();
      surface().getBoundingClientRect = () => rect;
      surface().dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Session 1";
      (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
      await flushMicrotasks();
      expect(shadow().querySelector(".bs-send")?.textContent).toBe("Submitted");

      await vi.advanceTimersByTimeAsync(500);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(shadow().querySelector(".bs-popover")).toBeNull();
      await w.open();
      surface().getBoundingClientRect = () => rect;
      surface().dispatchEvent(new MouseEvent("click", { clientX: 200, clientY: 150, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Session 2";

      await vi.advanceTimersByTimeAsync(1000);
      expect(shadow().querySelector(".bs-popover")).toBeTruthy();
      expect((shadow().querySelector(".bs-title") as HTMLTextAreaElement).value).toBe("Session 2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a stale submit's delayed reset does not wipe a new session started after cancel", async () => {
    vi.useFakeTimers();
    try {
      let resolveSubmit1!: (v: { ok: true; issueUrl: string }) => void;
      submitFeedback.mockImplementation(
        () => new Promise((resolve) => { resolveSubmit1 = resolve; }),
      );
      const rect = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
      const surface = () => shadow().querySelector(".bs-surface") as HTMLElement;

      const w = mount();

      // --- Session 1: pin, type a title, click Send (submit stays pending).
      await w.open();
      surface().getBoundingClientRect = () => rect;
      surface().dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Session 1";
      (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
      expect(shadow().querySelector(".bs-send")?.textContent).toContain("Submitting");

      // Let the pending screenshot encode resolve so onSubmit actually reaches
      // submitFeedback() (and captures resolveSubmit1) before we cancel.
      await flushMicrotasks();
      expect(resolveSubmit1).toBeDefined();

      // Escape does not cancel a send in flight (it would file anyway, unseen). The site hiding the
      // widget still abandons it, which is the race this test is about.
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(shadow().querySelector(".bs-popover"), "Escape threw away a send in flight").not.toBeNull();
      w.hide();
      w.show();
      expect(shadow().querySelector(".bs-popover")).toBeNull();

      // --- Session 2: a brand-new report, started after the cancel.
      await w.open();
      surface().getBoundingClientRect = () => rect;
      surface().dispatchEvent(new MouseEvent("click", { clientX: 200, clientY: 150, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Session 2";
      expect(shadow().querySelector(".bs-popover")).toBeTruthy();

      // Session 1's stale submit now resolves successfully...
      resolveSubmit1({ ok: true, issueUrl: "https://linear.app/x/ENG-1" });
      await flushMicrotasks();
      // ...and its delayed reset (had it been scheduled) would fire here.
      await vi.advanceTimersByTimeAsync(1500);

      // Session 2 must be untouched: still open, still showing its own title.
      expect(shadow().querySelector(".bs-popover")).toBeTruthy();
      expect((shadow().querySelector(".bs-title") as HTMLTextAreaElement).value).toBe("Session 2");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("theme application", () => {
  // Guards the mechanism itself, not just the parsing in branding.ts: mounts with a
  // themed config and asserts the derived tokens actually land as inline custom
  // properties on the shadow host. Deleting the `setProperty` loop in widget.ts, or
  // swapping this.root for this.shadow, must fail this test.
  it("writes the derived accent tokens onto the host once the themed config resolves", async () => {
    fetchWidgetConfig.mockResolvedValueOnce({
      removeBranding: false,
      tags: [],
      theme: { accent: "#0a2540" },
    });
    mount();
    await flushMicrotasks();
    expect(root().style.getPropertyValue("--bs-magenta")).toBe("#0a2540");
    // #0a2540 is dark, so the derived on-magenta text should be the light paper ink.
    expect(root().style.getPropertyValue("--bs-on-magenta")).toBe("#F4F2EC");
  });
});

describe("key mode", () => {
  it("hides by default and reveals after a positive gate check", async () => {
    checkAccessKey.mockResolvedValue(true);
    mountKey("?burnside=k");
    expect(root().style.display).toBe("none");
    await flushMicrotasks();
    expect(root().style.display).toBe("");
    expect(sessionStorage.getItem("bs-key-ok:acme")).toBe("1");
  });
  it("stays hidden when the gate check is negative", async () => {
    checkAccessKey.mockResolvedValue(false);
    mountKey("?burnside=wrong");
    await flushMicrotasks();
    expect(root().style.display).toBe("none");
  });
  it("shows immediately without a gate call when the session flag is set", () => {
    sessionStorage.setItem("bs-key-ok:acme", "1");
    mountKey("?burnside=k");
    expect(root().style.display).toBe("");
    expect(checkAccessKey).not.toHaveBeenCalled();
  });
  it("makes no gate call on a page with no query string", () => {
    mountKey("");
    expect(root().style.display).toBe("none");
    expect(checkAccessKey).not.toHaveBeenCalled();
  });

  // jsdom's sessionStorage is Proxy-backed (index/key-tracking), so vi.spyOn
  // cannot shadow its methods; the fake is swapped in wholesale via stubGlobal
  // instead, mirroring the real SecurityError browsers throw on storage access.
  it("stays hidden (fails closed, not open) when sessionStorage.getItem throws on read", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => { throw new DOMException("blocked", "SecurityError"); },
    });
    expect(() => mountKey("?burnside=k")).not.toThrow();
    expect(root().style.display).toBe("none");
  });

  it("still reveals on a positive gate check when sessionStorage.setItem throws on write", async () => {
    checkAccessKey.mockResolvedValue(true);
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => { throw new DOMException("blocked", "SecurityError"); },
    });
    expect(() => mountKey("?burnside=k")).not.toThrow();
    expect(root().style.display).toBe("none");
    await flushMicrotasks();
    expect(root().style.display).toBe("");
  });
});

// The seam. adopt-styles.ts can be perfect and the widget still ship the defect if mount() appends
// a <style>. Without these, changing the call site would leave the whole suite green, because
// every other test asserts the helper rather than its use.
describe("how the widget's own CSS reaches the shadow root", () => {
  // Both cases state the support they're about through the shared helper. Assigning onto
  // ShadowRoot.prototype and `delete`-ing afterwards throws in jsdom (its adoptedStyleSheets is a
  // real accessor) and would remove jsdom's own implementation.
  it("uses no inline style element where the browser can adopt a sheet", () => {
    withConstructedSheets(() => {
      mount("on");
      expect(shadow().querySelector("style"),
        "the widget still injects an inline <style>, which a strict style-src blocks").toBeNull();
      expect(shadow().adoptedStyleSheets.length,
        "and nothing was adopted either, so the widget is unstyled").toBeGreaterThan(0);
    });
  });

  // The fallback still has to actually style the widget on a browser without the API.
  it("falls back to an inline style element where it cannot", () => {
    withoutConstructedSheets(() => {
      mount("on");
      const style = shadow().querySelector("style");
      expect(style, "no styles at all on a browser without constructed sheets").toBeTruthy();
      expect(style!.textContent!.length, "an empty stylesheet is not a fallback").toBeGreaterThan(50);
    });
  });
});

// The relay replays a recorded outcome only if the retry carries the SAME id. Generating it inside
// onSubmit would produce a fresh one per attempt, the relay would see two unrelated submissions,
// and the whole feature would be inert -- with every other test still green.
describe("the submission id is stable across retries of one report", () => {
  const openToPopover = async () => {
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    return w;
  };
  const send = () => (shadow().querySelector(".bs-send") as HTMLButtonElement).click();

  it("sends the same id when Send is pressed again after a failure", async () => {
    submitFeedback.mockResolvedValue({ ok: false, error: "Network error", maybeFiled: true });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(1));
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));

    const first = submitFeedback.mock.calls[0]![1].submissionId;
    const second = submitFeedback.mock.calls[1]![1].submissionId;
    expect(first, "no submission id was sent at all").toBeTruthy();
    expect(second, "the retry carried a different id, so the relay sees two reports").toBe(first);
  });

  // Two separate reports must NOT share an id, or the relay would replay the first one's outcome
  // for the second and the reporter would never file it.
  //
  // The DOM is reset between them rather than opening the same widget twice: after a successful
  // send the popover stays in its done state, every field locked, until a timer closes it, so
  // reopening lands on a screen this test cannot drive. That is a fact about the success UI, not
  // about ids, and letting it fail the test would say nothing.
  it("uses a different id for a genuinely different report", async () => {
    submitFeedback.mockResolvedValue({ ok: true });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(1));
    const first = submitFeedback.mock.calls[0]![1].submissionId;

    document.body.innerHTML = "";
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));

    expect(submitFeedback.mock.calls[1]![1].submissionId,
      "two separate reports would be collapsed into one").not.toBe(first);
  });
});

// The ticket is not in widget-config, which is what lets that response be cached on every
// deployment. What has to hold: nothing asks for a ticket until a report is actually going out,
// the one it gets is what the report carries, and a rejected ticket is replaced from the same place.
describe("the submission ticket is fetched when the report goes out", () => {
  const openAndSend = async () => {
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
    return w;
  };

  // The whole point: a page view that never becomes a report costs no ticket request. Mounting and
  // opening the annotator are the two things every visitor who presses the camera does.
  it("asks for none while the page loads or the annotator is open", async () => {
    const w = mount();
    await flushMicrotasks();
    await w.open();
    await flushMicrotasks();
    expect(fetchWidgetConfig, "control: the config fetch ran, so the page-load path did run").toHaveBeenCalled();
    expect(fetchTicket, "a ticket was requested before anyone pressed Send").not.toHaveBeenCalled();
  });

  it("asks once, before the submit, and sends what it was given", async () => {
    const order: string[] = [];
    fetchTicket.mockImplementation(async () => { order.push("ticket"); return "fresh.sig"; });
    submitFeedback.mockImplementation(async () => { order.push("submit"); return { ok: true }; });
    await openAndSend();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalled());
    expect(order).toEqual(["ticket", "submit"]);
    expect(submitFeedback.mock.calls[0]![1].nonce).toBe("fresh.sig");
  });

  // A ticket fetch that failed sends the report with none; a relay requiring one says "missing".
  // One more attempt, with a ticket asked for again, is what recovers it.
  it("replaces a rejected ticket from the endpoint and retries once", async () => {
    fetchTicket.mockResolvedValueOnce(undefined).mockResolvedValueOnce("second.sig");
    submitFeedback
      .mockResolvedValueOnce({ ok: false, error: "invalid submission ticket", ticket: "missing" })
      .mockResolvedValueOnce({ ok: true });
    await openAndSend();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(submitFeedback.mock.calls[0]![1].nonce, "control: the first attempt really went without one").toBeUndefined();
    expect(submitFeedback.mock.calls[1]![1].nonce).toBe("second.sig");
  });

  // An expired ticket must not ride along on the retry just because no new one could be had.
  it("does not resend the rejected ticket when no new one is available", async () => {
    fetchTicket.mockResolvedValueOnce("stale.sig").mockResolvedValueOnce(undefined);
    submitFeedback
      .mockResolvedValueOnce({ ok: false, error: "invalid submission ticket", ticket: "expired" })
      .mockResolvedValueOnce({ ok: true });
    await openAndSend();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));
    expect(submitFeedback.mock.calls[0]![1].nonce, "control").toBe("stale.sig");
    expect(submitFeedback.mock.calls[1]![1].nonce, "the retry resent the ticket that was just refused").toBeUndefined();
  });
});

describe("an expired submission ticket never reaches the reporter", () => {
  const openToPopover = async () => {
    const w = mount();
    await w.open();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    return w;
  };
  const send = () => (shadow().querySelector(".bs-send") as HTMLButtonElement).click();

  it("refetches and retries once, so the report still goes", async () => {
    submitFeedback
      .mockResolvedValueOnce({ ok: false, error: "invalid submission ticket", ticket: "expired" })
      .mockResolvedValueOnce({ ok: true });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));
    // The reporter sees success, not an error about a token.
    await vi.waitFor(() => expect(shadow().querySelector(".bs-status")?.textContent ?? "").not.toMatch(/ticket/i));
  });

  it("keeps the same submission id across that retry", async () => {
    submitFeedback
      .mockResolvedValueOnce({ ok: false, error: "invalid submission ticket", ticket: "expired" })
      .mockResolvedValueOnce({ ok: true });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));
    // The stable submission id composes with this: if the first attempt DID file, the record
    // replays it rather than filing twice. A fresh id would defeat that.
    expect(submitFeedback.mock.calls[1]![1].submissionId)
      .toBe(submitFeedback.mock.calls[0]![1].submissionId);
  });

  // A ticket fetch that failed or timed out sends the report with none, and the relay refuses it
  // as missing. Treating that as terminal would lose a report for a reason the reporter cannot see
  // or act on.
  it("recovers from a missing ticket too, not just an expired one", async () => {
    submitFeedback
      .mockResolvedValueOnce({ ok: false, error: "invalid submission ticket", ticket: "missing" })
      .mockResolvedValueOnce({ ok: true });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(2));
  });

  it("does not retry a verdict that can never succeed", async () => {
    submitFeedback.mockResolvedValue({ ok: false, error: "invalid submission ticket", ticket: "bad-signature" });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(submitFeedback, "retried something that will never work, which is a loop")
      .toHaveBeenCalledTimes(1);
  });

  it("does not retry an ordinary failure", async () => {
    submitFeedback.mockResolvedValue({ ok: false, error: "Network error" });
    await openToPopover();
    send();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(submitFeedback).toHaveBeenCalledTimes(1);
  });
});

// Embedding is on so a self-hosted face renders faithfully, but a refused font host still re-wraps
// in the capture. The reporter cannot see that and the operator would have no way to know, so the
// issue has to carry it. "Refused" means the listed font hosts the page has NOT already loaded from
// ("no new parties"): a page on Google Fonts embeds Google's faces.
describe("the report says when a webfont could not be embedded", () => {
  const setSheets = (sheets: unknown[]) =>
    Object.defineProperty(document, "styleSheets", { value: sheets, configurable: true });
  /** What the page has loaded, as the browser's resource timing records it. */
  const setLoaded = (urls: string[]) =>
    Object.defineProperty(performance, "getEntriesByType", { value: () => urls.map((name) => ({ name })), configurable: true });
  /** Touching `cssRules` on a cross-origin sheet throws SecurityError in every browser. jsdom
   *  cannot produce a genuinely cross-origin sheet, so the throw is modeled directly. */
  const crossOrigin = (href: string) => ({ href, get cssRules(): never { throw new Error("SecurityError"); } });
  const declaring = (href: string, src: string) => ({ href, cssRules: [{ cssText: `@font-face { src: url("${src}"); }` }] });

  afterEach(() => { setSheets([]); setLoaded([]); });

  const send = async (between?: () => void) => {
    const w = mount();
    await w.open();
    between?.();
    const surface = shadow().querySelector(".bs-surface") as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
    (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
    (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalled());
    return submitFeedback.mock.calls[0]![1];
  };

  it("names a font host the page declares a face on but has never loaded from", async () => {
    setSheets([declaring("https://example.com/app.css", "https://use.typekit.net/f.woff2")]);
    submitFeedback.mockResolvedValue({ ok: true });
    expect((await send()).fontHostsSkipped).toEqual(["use.typekit.net"]);
  });

  it("stays silent on a page already using Google Fonts, whose faces are embedded", async () => {
    setSheets([crossOrigin("https://fonts.googleapis.com/css2?family=Inter")]);
    setLoaded(["https://fonts.gstatic.com/s/inter/v1/a.woff2"]);
    submitFeedback.mockResolvedValue({ ok: true });
    expect((await send()).fontHostsSkipped,
      "the page already uses Google, so its faces are embedded and the capture is faithful").toBeUndefined();
  });

  it("stays silent when every face is self-hosted and the capture is faithful", async () => {
    setSheets([declaring("https://example.com/app.css", "/fonts/gt.woff2")]);
    submitFeedback.mockResolvedValue({ ok: true });
    expect((await send()).fontHostsSkipped,
      "a faithful capture would carry a caveat about wrapping that did not happen").toBeUndefined();
  });

  // The caveat describes the capture that was TAKEN. A host refused then is still the reason the
  // screenshot re-wrapped, even if the page has loaded from it by the time the report is sent.
  it("describes the capture that was taken, not the page as it is by the time of sending", async () => {
    setSheets([declaring("https://example.com/app.css", "https://use.typekit.net/f.woff2")]);
    submitFeedback.mockResolvedValue({ ok: true });
    const meta = await send(() => setLoaded(["https://use.typekit.net/f.woff2"]));
    expect(meta.fontHostsSkipped).toEqual(["use.typekit.net"]);
  });

  // The caveat is about the SCREENSHOT. With no image attached there is no wrapping to warn
  // about, and the line would be noise on a comment-only report.
  it("stays silent when no screenshot was attached", async () => {
    setSheets([declaring("https://example.com/app.css", "https://use.typekit.net/f.woff2")]);
    canvasToJpegBlob.mockResolvedValue(null);
    submitFeedback.mockResolvedValue({ ok: true });
    const meta = await send();
    expect(submitFeedback.mock.calls[0]![2], "this test needs the no-screenshot path").toBeNull();
    expect(meta.fontHostsSkipped).toBeUndefined();
  });
});

// End to end: the report is assembled after the capture, so without quiet() the capture library's
// own warnings would be read back into the report as though the customer's page had logged them.
describe("the report's console log", () => {
  it("carries what the page logged, and not what the capture logged", async () => {
    // Spied BEFORE the buffer installs, so the buffer wraps the spy. The other order replaces the
    // buffer's wrapper with the spy, nothing reaches the buffer, and the test passes unwired.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const buffer = installConsoleBuffer();
    try {
      submitFeedback.mockResolvedValue({ ok: true });
      Object.defineProperty(window, "location", { value: new URL("https://example.com/pricing"), writable: true });
      const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "on" }, buffer.snapshot, buffer.quiet);
      w.mount();
      console.log("the page's own line");
      duringCapture.run = () => console.warn("[snapDOM] Network/CORS issue while fetching dataURL https://cdn.example/x.png");
      await w.open();
      const surface = shadow().querySelector(".bs-surface") as HTMLElement;
      surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
      surface.dispatchEvent(new MouseEvent("click", { clientX: 400, clientY: 300, bubbles: true }));
      (shadow().querySelector(".bs-title") as HTMLTextAreaElement).value = "Broken";
      (shadow().querySelector(".bs-send") as HTMLButtonElement).click();
      await vi.waitFor(() => expect(submitFeedback).toHaveBeenCalled());
      const texts = (submitFeedback.mock.calls[0]![1].consoleLog as Array<{ text: string }>).map((e) => e.text);
      expect(texts, "control: the buffer is wired, or the absence below proves nothing").toContain("the page's own line");
      expect(texts.join("\n"), "the capture library's warning reached the report").not.toContain("snapDOM");
    } finally {
      buffer.uninstall();
    }
  });
});
