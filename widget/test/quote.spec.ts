import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readQuote, QuoteButton as RealQuoteButton, QUOTE_MAX } from "../src/quote";

// Every button made here is disposed after its test, or its selectionchange listener outlives the
// test and a pending timer fires after jsdom is torn down ("window is not defined").
const made: RealQuoteButton[] = [];
class QuoteButton extends RealQuoteButton {
  constructor(opts: ConstructorParameters<typeof RealQuoteButton>[0]) { super(opts); made.push(this); }
}
afterEach(() => { for (const b of made.splice(0)) b.dispose(); });

// jsdom has Range and Selection but no layout, so the selection's rect is stubbed where a
// test needs it. Every case builds the page from scratch.
let host: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  host.setAttribute("data-burnside-steps", "");
  document.body.appendChild(host);
  // jsdom has no Range layout at all; a zero rect unless a test sets one.
  Range.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
});
afterEach(() => { document.getSelection()?.removeAllRanges(); vi.restoreAllMocks(); });

function select(start: Node, startOff: number, end: Node = start, endOff?: number): Selection {
  const r = document.createRange();
  r.setStart(start, startOff);
  r.setEnd(end, endOff ?? (end.textContent?.length ?? 0));
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  return sel;
}
const para = (text: string) => {
  const p = document.createElement("p");
  p.textContent = text;
  document.body.insertBefore(p, host);
  return p;
};

describe("readQuote", () => {
  it("returns null for a collapsed or whitespace-only selection", () => {
    const p = para("Hello world");
    expect(readQuote(select(p.firstChild!, 3, p.firstChild!, 3), { widgetHost: host })).toBeNull();
    const blank = para("    ");
    expect(readQuote(select(blank.firstChild!, 0), { widgetHost: host })).toBeNull();
    expect(readQuote(null, { widgetHost: host })).toBeNull();
  });

  it("returns the trimmed text, cut to QUOTE_MAX", () => {
    const p = para("  Better words here  ");
    expect(readQuote(select(p.firstChild!, 0), { widgetHost: host })?.text).toBe("Better words here");
    const long = para("x".repeat(2500));
    expect(QUOTE_MAX).toBe(2000);
    expect(readQuote(select(long.firstChild!, 0), { widgetHost: host })?.text.length).toBe(2000);
  });

  it("returns null when the selection intersects the widget host", () => {
    const p = para("Before");
    host.textContent = "widget";
    expect(readQuote(select(p.firstChild!, 0, host.firstChild!, 3), { widgetHost: host })).toBeNull();
  });

  it("returns null when the selection starts or ends inside a form field or editable region", () => {
    for (const tag of ["textarea", "select", "button"]) {
      document.body.querySelectorAll("p, textarea, select, button, div[contenteditable], label").forEach((e) => e.remove());
      const field = document.createElement(tag);
      field.textContent = "inside the field";
      document.body.insertBefore(field, host);
      expect(readQuote(select(field.firstChild!, 0), { widgetHost: host }), tag).toBeNull();
    }
    const ed = document.createElement("div");
    ed.setAttribute("contenteditable", "true");
    ed.innerHTML = "<span>editable text</span>";
    document.body.insertBefore(ed, host);
    expect(readQuote(select(ed.querySelector("span")!.firstChild!, 0), { widgetHost: host })).toBeNull();
  });

  it("returns null while an input or textarea has focus, whatever the selection says", () => {
    const p = para("Page text");
    const input = document.createElement("input");
    document.body.insertBefore(input, host);
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(readQuote(select(p.firstChild!, 0), { widgetHost: host })).toBeNull();
  });

  it("returns null when the selection only partly overlaps an element matching the mask selector", () => {
    const p = para("Visible ");
    const secret = document.createElement("span");
    secret.className = "account";
    secret.textContent = "1234-5678";
    p.appendChild(secret);
    // Starts in plain text, ends two characters into the masked span.
    expect(readQuote(select(p.firstChild!, 0, secret.firstChild!, 2), { widgetHost: host, mask: ".account" })).toBeNull();
    // The same selection without the mask is quoted, so the null above is the mask's doing.
    expect(readQuote(select(p.firstChild!, 0, secret.firstChild!, 2), { widgetHost: host })?.text).toBe("Visible 12");
  });

  it("returns null when the selection overlaps [data-capture=\"exclude\"]", () => {
    const p = para("Plain ");
    const ex = document.createElement("span");
    ex.setAttribute("data-capture", "exclude");
    ex.textContent = "hidden";
    p.appendChild(ex);
    expect(readQuote(select(p.firstChild!, 0, ex.firstChild!, 3), { widgetHost: host })).toBeNull();
  });

  it("an invalid mask selector yields null, not a throw", () => {
    const p = para("Some text");
    expect(readQuote(select(p.firstChild!, 0), { widgetHost: host, mask: "[[nope" })).toBeNull();
  });

  // Just after the selection's last character, level with its last line, so the pin marks the
  // text without covering a word of it; before the start when there's no room after the end.
  it("pins just after the end of the selection, as viewport fractions, clamped", () => {
    const p = para("Center me");
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    const rect = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t, x: l, y: t, toJSON() {} }) as DOMRect;
    Range.prototype.getBoundingClientRect = () => rect(100, 200, 300, 260);
    // Two lines: the second ends at 184, so the pin sits at 200, level with that line.
    Range.prototype.getClientRects = () => [rect(150, 200, 300, 220), rect(100, 240, 184, 260)] as unknown as DOMRectList;
    const q = readQuote(select(p.firstChild!, 0), { widgetHost: host })!;
    expect(q.pin).toEqual({ xPct: 0.2, yPct: 0.3125 });
    expect(q.rect).toEqual({ left: 100, top: 200, right: 300, bottom: 260 });
    // Ending at the window's right edge: before the start of the first line instead.
    Range.prototype.getClientRects = () => [rect(500, 200, 995, 220)] as unknown as DOMRectList;
    expect(readQuote(select(p.firstChild!, 0), { widgetHost: host })!.pin).toEqual({ xPct: 0.484, yPct: 0.2625 });
    // A line that fills the window: no room on either side, so under the end of the line.
    Range.prototype.getClientRects = () => [rect(4, 200, 996, 220)] as unknown as DOMRectList;
    expect(readQuote(select(p.firstChild!, 0), { widgetHost: host })!.pin).toEqual({ xPct: 0.98, yPct: 0.295 });
    // Off screen: clamped.
    Range.prototype.getClientRects = () => [rect(-50, 900, -10, 950)] as unknown as DOMRectList;
    expect(readQuote(select(p.firstChild!, 0), { widgetHost: host })!.pin).toEqual({ xPct: 0.006, yPct: 1 });
  });
});

describe("QuoteButton", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const quote = { text: "hi", pin: { xPct: 0.5, yPct: 0.5 }, rect: { left: 10, top: 10, right: 50, bottom: 30 } };

  it("shows only while read() returns a quote, and suspend(true) hides it", () => {
    let current: typeof quote | null = null;
    const b = new QuoteButton({ onComment: vi.fn(), read: () => current });
    host.appendChild(b.el);
    expect(b.el.hidden).toBe(true);
    current = quote;
    document.dispatchEvent(new Event("selectionchange"));
    expect(b.el.hidden, "debounced: not before the delay").toBe(true);
    vi.advanceTimersByTime(200);
    expect(b.el.hidden).toBe(false);
    expect(b.el.textContent).toBe("Comment");
    b.suspend(true);
    expect(b.el.hidden).toBe(true);
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(200);
    expect(b.el.hidden, "stays hidden while suspended").toBe(true);
    b.suspend(false);
    vi.advanceTimersByTime(200);
    expect(b.el.hidden, "a resume re-reads the selection").toBe(false);
    current = null;
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(200);
    expect(b.el.hidden).toBe(true);
  });

  // A selection that shows Comment is intent to report: start loading the screenshot code.
  it("signals intent when it appears, and not while nothing is selected", () => {
    let current: typeof quote | null = null;
    const onIntent = vi.fn();
    const b = new QuoteButton({ onComment: vi.fn(), read: () => current, onIntent });
    host.appendChild(b.el);
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(200);
    expect(onIntent).not.toHaveBeenCalled();
    current = quote;
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(200);
    expect(onIntent).toHaveBeenCalledTimes(1);
  });

  it("calls onComment when pressed", () => {
    const onComment = vi.fn();
    const b = new QuoteButton({ onComment, read: () => quote });
    host.appendChild(b.el);
    b.el.click();
    expect(onComment).toHaveBeenCalledOnce();
  });

  it("prevents default on pointerdown so the selection survives the click", () => {
    const b = new QuoteButton({ onComment: vi.fn(), read: () => quote });
    host.appendChild(b.el);
    const e = new Event("pointerdown", { cancelable: true, bubbles: true });
    b.el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

// Firefox keeps several ranges (Ctrl-select); checking only the first
// while quoting sel.toString() would let a masked second range through.
describe("readQuote with several ranges", () => {
  it("refuses a selection with more than one range", () => {
    const p = para("First part");
    const r = document.createRange(); r.selectNodeContents(p);
    const fake = { rangeCount: 2, isCollapsed: false, getRangeAt: () => r, toString: () => "First part SECRET" } as unknown as Selection;
    expect(readQuote(fake, { widgetHost: host })).toBeNull();
  });
  it("quotes the checked range's own text, not the selection's", () => {
    const p = para("Checked text");
    const r = document.createRange(); r.selectNodeContents(p);
    const fake = { rangeCount: 1, isCollapsed: false, getRangeAt: () => r, toString: () => "something else" } as unknown as Selection;
    expect(readQuote(fake, { widgetHost: host })?.text).toBe("Checked text");
  });
});

describe("QuoteButton, while the widget is hidden and for screen readers", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("does not read the selection while inactive", () => {
    const read = vi.fn(() => null);
    let active = false;
    const b = new QuoteButton({ onComment: vi.fn(), read, active: () => active });
    host.appendChild(b.el);
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(200);
    expect(read).not.toHaveBeenCalled();
    active = true;
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(200);
    expect(read).toHaveBeenCalledOnce();
  });

  it("names what it acts on", () => {
    const b = new QuoteButton({ onComment: vi.fn(), read: () => null });
    expect(b.el.getAttribute("aria-label")).toBe("Comment on selected text");
    expect(b.el.textContent).toBe("Comment");
  });
});

describe("QuoteButton.dispose", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it("stops listening and cancels a pending update", () => {
    const read = vi.fn(() => null);
    const b = new RealQuoteButton({ onComment: vi.fn(), read });
    document.dispatchEvent(new Event("selectionchange"));
    b.dispose();
    vi.advanceTimersByTime(500);
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(500);
    expect(read).not.toHaveBeenCalled();
  });
});
