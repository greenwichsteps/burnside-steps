import { clamp01, type Pin } from "./geometry";
import { cut } from "./console-buffer";

/**
 * Select text on the page, then comment on it.
 *
 * Opening the widget freezes the page into a screenshot, so a reviewer who wants to suggest new
 * copy would have to retype the passage. Reading the selection BEFORE the freeze lets the draft start
 * from the words already there, and sends the original alongside so the issue can show both.
 */

/** Same order of magnitude as the URL cap (2048): enough for a paragraph, not a page. The relay
 *  truncates to the same figure. */
export const QUOTE_MAX = 2000;

export interface PageQuote {
  text: string;
  /** Where the pin goes, just after the selection's end (quotePin), as fractions of the viewport,
   *  which is what the capture covers. */
  pin: Pin;
  rect: { left: number; top: number; right: number; bottom: number };
}

/** Controls whose text is the visitor's own input or a control label, never page copy. */
const FIELD = "input, textarea, select, button, [contenteditable]:not([contenteditable='false'])";

const elementOf = (n: Node | null): Element | null =>
  !n ? null : n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;

/**
 * The page selection as a quote, or null when there is nothing the widget may quote.
 *
 * Null, rather than a quote with something removed, for every exclusion: a selection that touches
 * a masked element is refused whole. Quoting the visible part would still say where the hidden
 * part was, and the reporter can always select again.
 */
export function readQuote(sel: Selection | null, opts: { widgetHost: Element; mask?: string }): PageQuote | null {
  // Exactly one range. Firefox keeps several (Ctrl-select), and checking one while quoting all of
  // them would let a masked second range through; refusing costs the reporter nothing they rely on.
  if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (range.intersectsNode(opts.widgetHost)) return null;

  // A focused field: browsers differ on what getSelection() reports for text selected inside an
  // input (Chrome gives the field's parent, Firefox nothing), so the focus is the reliable signal.
  const active = document.activeElement;
  if (active && active.matches("input, textarea, select")) return null;
  for (const end of [range.startContainer, range.endContainer]) {
    if (elementOf(end)?.closest(FIELD)) return null;
  }

  // The operator's mask, and anything excluded from the capture, never leaves the page as text
  // either. An invalid mask selector fails closed: capture.ts masks nothing and warns, but quoting
  // is optional, so refusing costs the reporter one convenience rather than an operator's secret.
  try {
    for (const el of document.querySelectorAll('[data-capture="exclude"]')) {
      if (el !== opts.widgetHost && range.intersectsNode(el)) return null;
    }
    if (opts.mask) for (const el of document.querySelectorAll(opts.mask)) if (range.intersectsNode(el)) return null;
  } catch {
    return null;
  }

  // The text of the range that was checked, never the selection's, so the two cannot differ.
  // Never half an emoji at the cut.
  const text = cut(range.toString().trim(), QUOTE_MAX);
  if (!text) return null;

  const r = range.getBoundingClientRect();
  const w = window.innerWidth || 1;
  const h = window.innerHeight || 1;
  return {
    text,
    pin: quotePin(range, r, w, h),
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
  };
}

/** Long enough that dragging a selection does not make the button flicker after every character. */
const SETTLE_MS = 150;
/**
 * Gap between the selection and the button, and the button's minimum distance from the viewport
 * edge.
 */
const GAP = 8;

/**
 * The floating "Comment" button beside a selection. Lives in the widget's shadow root, so it gets
 * the same style isolation as the rail, and is hidden with the widget when the root is.
 */
export class QuoteButton {
  readonly el: HTMLButtonElement;
  private suspended = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: {
    onComment: () => void;
    read: () => PageQuote | null;
    /** False while the widget is hidden (manual, key and query modes): no point reading a
     *  selection for a button that cannot show. */
    active?: () => boolean;
    /** Called each time the button appears: a selection worth commenting on is the moment
     *  to start loading the screenshot code. */
    onIntent?: () => void;
  }) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "bs-quote";
    el.textContent = "Comment";
    // The visible label is short to sit beside a selection; the name says what it acts on.
    el.setAttribute("aria-label", "Comment on selected text");
    el.hidden = true;
    // Pressing a button moves focus, and in some browsers that collapses the page selection before
    // the click handler can read it. Canceling the pointerdown keeps the selection intact.
    el.addEventListener("pointerdown", (e) => e.preventDefault());
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", () => this.opts.onComment());
    document.addEventListener("selectionchange", this.onSelection);
    this.el = el;
  }

  private readonly onSelection = () => this.schedule();

  /** Stops listening and cancels a pending update. The widget lives as long as the page, so only
   *  tests call this: a timer left pending would fire after the test's DOM is gone. */
  dispose(): void {
    document.removeEventListener("selectionchange", this.onSelection);
    clearTimeout(this.timer);
    this.el.remove();
  }

  suspend(on: boolean): void {
    this.suspended = on;
    if (on) { clearTimeout(this.timer); this.el.hidden = true; }
    else this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.update(), SETTLE_MS);
  }

  private update(): void {
    const q = this.suspended || this.opts.active?.() === false ? null : this.opts.read();
    if (!q) { this.el.hidden = true; return; }
    this.el.hidden = false;
    this.opts.onIntent?.();
    // Below the selection's end, kept inside the viewport. Measured after un-hiding, or the
    // button's own size reads as zero.
    const bw = this.el.offsetWidth;
    const bh = this.el.offsetHeight;
    const left = Math.min(Math.max(GAP, q.rect.right - bw), window.innerWidth - bw - GAP);
    const below = q.rect.bottom + GAP;
    const top = below + bh + GAP > window.innerHeight ? Math.max(GAP, q.rect.top - bh - GAP) : below;
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }
}

/** Air between the end of the selected text and the pin's center: the pin's radius plus a little. */
const PIN_GAP = 16;

/**
 * Where the pin goes for a selection: just after its last character, level with its last line, so
 * it marks the text without covering any of it. The center of the selection's box would put it on
 * top of a word ("simp●and" on a phone). When there's no room after the end, it goes just before
 * the start instead, and under the last line when neither side has room. Clamped to the window
 * either way.
 */
function quotePin(range: Range, box: DOMRect, w: number, h: number): Pin {
  const lines = typeof range.getClientRects === "function" ? Array.from(range.getClientRects()).filter((l) => l.width > 0) : [];
  const first = lines[0] ?? box;
  const last = lines[lines.length - 1] ?? box;
  const after = last.right + PIN_GAP;
  const before = first.left - PIN_GAP;
  // A line that fills the window leaves no room on either side, where the pin would sit half off
  // the left edge. It goes under the end of the last line instead.
  const [x, y] = after <= w - PIN_GAP ? [after, (last.top + last.bottom) / 2]
    : before >= PIN_GAP ? [before, (first.top + first.bottom) / 2]
    : [Math.min(Math.max(last.right - PIN_GAP, PIN_GAP), w - PIN_GAP), last.bottom + PIN_GAP];
  return { xPct: clamp01(x / w), yPct: clamp01(y / h) };
}
