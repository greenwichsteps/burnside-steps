import type { WidgetConfig, SubmitMeta, ConsoleEntry, TagDef } from "./types";
import type { Pin } from "./geometry";
import { STYLES } from "./styles";
import { adoptStyles } from "./adopt-styles";
import { Rail } from "./rail";
import { capturesFixed, capturingAncestor, zoomedAncestor, type ContainingBlockStyle } from "./containing-block";
import { Annotator } from "./annotator";
import { readQuote, QuoteButton, type PageQuote } from "./quote";
import { Popover } from "./popover";
import { captureViewport, burnPin, canvasToJpegBlob, warmCapture, type CaptureFailure } from "./capture";
import { pageFontExclusions, skippedFontHosts } from "./font-embed";
import { submitFeedback } from "./submit";
import { checkAccessKey } from "./gate";
import { fetchWidgetConfig } from "./branding";
import { fetchTicket } from "./ticket";
import { deriveAccent } from "./theme";

/** How long the popover stays up, Send reading "Submitted", before the widget closes it. */
const SUBMITTED_CLOSE_MS = 1500;
/** Longer when the success carries a notice to read ("Submitted without the screenshot: …",
 *  "Demo only. Nothing was filed."): 1.5 seconds would close the form on a 13-word sentence. */
const NOTICE_CLOSE_MS = 6000;
/** How long a capture may take before the "Taking a screenshot…" note appears. */
const BUSY_AFTER_MS = 300;
/** How long, once the screenshot is ready, the form waits for the project's settings (tags,
 *  badge, accent) before it is built without them. Usually already there; a slow relay must not hold
 *  the form up for longer than this. */
const CONFIG_GRACE_MS = 800;

declare const __WIDGET_VERSION__: string;

/**
 * Where the popover sits, clamped so it stays on screen.
 *
 * `size` is the element's measured size, not a fixed 340px width: the stylesheet caps the real
 * element at `calc(100vw - 32px)`, 288px at a 320 viewport. A clamp reasoning about an element 52px
 * wider than the one on screen "keeps clear" of a right edge that is not there and pushes the
 * popover left until it falls off the other side: at 320, x = -28 whatever the pin does, with 21 of
 * the close button's 24 pixels off the screen and its center untappable. Measuring the element
 * means the two cannot disagree.
 *
 * `Math.max(margin, ...)` on the upper bound is NOT what prevents that, and it would be easy to
 * read it that way. With the real width the bound is 24 at every viewport, guard or no guard,
 * because the CSS cap keeps the element 32px narrower than the screen. It is there for the
 * caller's fallback, which runs before layout when the box measures 0: at 320 an assumed 340 gives
 * -28 again, and the guard turns that into 8.
 *
 * No lower bound: a pin is never left of the viewport, so `pinPx + 16` is never below the margin.
 *
 * One axis, used for both: the vertical bound has the identical shape and the identical risk.
 */
export function clampToViewport(pinPx: number, viewport: number, size: number, margin = 8): number {
  return Math.min(pinPx + 16, Math.max(margin, viewport - size - margin));
}

/**
 * Where the form goes for a pin at (px, py): below and right of it by default, clamped to the
 * window, and moved to the pin's other side when the clamped box would cover the pin (near the
 * bottom-right corner it would otherwise sit on top of it). Falls back to the clamped default
 * when no side fits, which only a window smaller than the form can cause.
 */
export function placeBesidePin(px: number, py: number, w: number, h: number, vw: number, vh: number, margin = 8): { left: number; top: number } {
  const R = 14; // the pin's radius plus a little air
  const covers = (left: number, top: number) => px > left - R && px < left + w + R && py > top - R && py < top + h + R;
  const fit = (v: number, size: number, view: number) => Math.min(Math.max(v, margin), Math.max(margin, view - size - margin));
  const x = clampToViewport(px, vw, w, margin);
  const y = clampToViewport(py, vh, h, margin);
  const options = [
    { left: x, top: y },
    { left: fit(px - 16 - w, w, vw), top: y },
    { left: x, top: fit(py - 16 - h, h, vh) },
    { left: fit(px - 16 - w, w, vw), top: fit(py - 16 - h, h, vh) },
  ];
  return options.find((o) => !covers(o.left, o.top)) ?? options[0]!;
}

export class FeedbackWidget {
  private config: WidgetConfig;
  private getLog: () => ConsoleEntry[];
  private root!: HTMLDivElement;
  private shadow!: ShadowRoot;
  private rail!: Rail;
  private overlay: HTMLElement | null = null;
  /** The control focus came from, so closing can hand it back. */
  private launcher: HTMLElement | null = null;
  /** Host-page nodes THIS widget made inert, so it only ever un-inerts its own. */
  private inerted: HTMLElement[] = [];
  /** So the root-element warning is said once, not on every resize. */
  private rootCaptureReported = false;
  private captured: HTMLCanvasElement | null = null;
  /** The floating Comment button beside a page selection. */
  private quoteButton!: QuoteButton;
  /** The selection as it stood when a press inside the widget began, before the press's
   *  default action could collapse it. Consumed by the next open(). */
  private pendingQuote: PageQuote | null = null;
  /** The "Taking a screenshot…" note while a slow capture runs, or null. */
  private busyEl: HTMLElement | null = null;
  /** The quote this report carries, from open() until reset(). */
  private quote: PageQuote | null = null;
  /** The font hosts refused for `captured`, kept so the disclosure at submit describes the
   *  capture that was taken rather than the page as it has become since. */
  private capturedFontExclusions: string[] = [];
  private pin: Pin | null = null;
  private popoverEl: HTMLElement | null = null;
  /** The open form, so Escape can ask it to close (it asks first when text was typed). */
  private popover: Popover | null = null;
  /** Why the last capture produced nothing, carried into the report. */
  private captureFailed: CaptureFailure | null = null;
  /** The window's width when the screenshot was taken, for the burned-in pin and meta. */
  private capturedViewport: { w: number; h: number; dpr: number } | null = null;
  /** A report is open or being captured; a second open() waits for it to finish. */
  private busy = false;
  /** open() showed a root the mode keeps hidden; reset() hides it again. */
  private shownForReport = false;
  /** A send is in flight: closing now would discard an outcome the visitor never hears. */
  private sending = false;
  /** Undoes the listeners that keep the form on screen as it or the window changes size. */
  private stopPlacing: (() => void) | null = null;
  /** Watches for page elements added while the form is modal, to make them inert too. */
  private inertWatch: MutationObserver | null = null;
  private busyTimer: ReturnType<typeof setTimeout> | undefined;
  private captureGen = 0;
  private removeBranding = false;
  private tags: TagDef[] = [];
  /** Memoized, so a rail that becomes visible and is then opened fetches once. */
  private configFetch?: Promise<void>;
  /** Which query parameter carries the access key. Filled by ensureConfig; the default matches
   *  the relay's own fallback so a config fetch that fails still gates the common case. */
  private keyParam = "burnside";

  /** Runs the capture with console recording suspended; see ConsoleBuffer.quiet. The
   *  default is for an embed with data-console="off", where there is no buffer to keep quiet. */
  private quiet: <T>(work: () => Promise<T>) => Promise<T>;

  constructor(config: WidgetConfig, getLog: () => ConsoleEntry[], quiet: <T>(work: () => Promise<T>) => Promise<T> = (work) => work()) {
    this.config = config;
    this.getLog = getLog;
    this.quiet = quiet;
  }

  mount(): void {
    this.root = document.createElement("div");
    // Hidden by construction, not by enumeration: this must hold even if
    // something throws between here and applyVisibility() (which runs after
    // appendChild below). Otherwise the root sits at its `:host { all: initial }`
    // inline default (display: inline) and the fixed-position rail paints.
    this.root.style.display = "none";
    this.root.setAttribute("data-burnside-steps", "");
    // A landmark of its own. Without one, axe's "region" rule flags the rail as the only content
    // outside a landmark on a page that has a header, a main and a footer, so every operator who
    // scans their site sees that against the widget. Labeled, so screen reader landmark lists name
    // it; "Website feedback" so it is not confused with a feedback form of the site's own.
    this.root.setAttribute("role", "region");
    this.root.setAttribute("aria-label", "Website feedback");
    this.root.setAttribute("data-capture", "exclude");
    this.shadow = this.root.attachShadow({ mode: "open" });
    // A constructed stylesheet where the browser has one, because a shadow root is not a CSP scope:
    // a <style> element here belongs to the host document, so `style-src 'self'` blocks it and the
    // widget renders unstyled. See adopt-styles.ts for the measurements.
    adoptStyles(this.shadow, STYLES);

    this.rail = new Rail({
      onScreenshot: () => this.open(),
      projectId: this.config.projectId,
      onIntent: warmCapture,
    });
    this.shadow.appendChild(this.rail.el);

    // Inside the shadow root like the rail, so it is hidden whenever the widget is.
    this.quoteButton = new QuoteButton({ onComment: () => this.open(), read: () => this.readQuote(), active: () => this.root.style.display !== "none", onIntent: warmCapture });
    this.shadow.appendChild(this.quoteButton.el);
    // Capture phase, so this runs before any press inside the widget can move focus and, in some
    // browsers, collapse the page selection it was about to quote.
    // Only a press that opens a report takes the snapshot (the rail's screenshot button or
    // Comment): any other press, such as dragging the rail, would leave one behind for a later
    // keyboard open after the text had been deselected.
    this.shadow.addEventListener("pointerdown", (e) => {
      const opener = (e.target as Element | null)?.closest?.(".bs-primary, .bs-quote");
      this.pendingQuote = opener ? this.readQuote() : null;
    }, true);

    document.body.appendChild(this.root);
    this.escapeCapturingAncestor();
    // A responsive stylesheet can add a transform at a breakpoint, so the answer at mount time is
    // not the answer forever. Cheap: a computed-style read per ancestor, only on resize.
    window.addEventListener("resize", () => this.escapeCapturingAncestor(), { passive: true });
    this.rail.applyStoredPosition();
    this.applyVisibility();
    document.addEventListener("keydown", (e) => {
      // Not the Escape that cancels an input-method composition: that one belongs to the
      // text being typed. And with the form open, the form decides: it asks before discarding text.
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      if (this.popover) this.popover.requestClose(); else this.reset();
    });
  }

  /**
   * Fetches the project's config, at most once per page.
   *
   * Not from mount(): run unconditionally there, every page view on a customer's site would contact
   * the relay before any user action, in every mode, including `manual`, where the widget is not
   * even on screen. That is a request the visitor never asked for, carrying their
   * address and the page they were on, and it would scale the relay's load with the site's traffic
   * rather than with its feedback volume.
   *
   * It is called from exactly two places: when the rail becomes VISIBLE, because the response
   * themes a control the visitor can already see, and from open(), because that is a deliberate
   * action. A mode that shows nothing fetches nothing.
   *
   * Dry-run is NOT excluded. "Nothing is submitted in that mode, so the config has nothing to
   * configure" is wrong: this response carries the tags, the theme accent and the badge, none of
   * which are about submission. docs/widget-reference.mdx says dry-run will "Capture and annotate,
   * but don't send", and the README calls it "For demos and previews" -- a preview that silently
   * drops the operator's tags is not a preview of the widget.
   *
   * The deferral above still applies, because it is keyed off the MODE. A dry-run widget nobody can
   * see still fetches nothing.
   */
  private ensureConfig(): Promise<void> {
    this.configFetch ??= fetchWidgetConfig(this.config.relay, this.config.projectId).then((c) => {
      // A fetch that failed is not remembered: the next open() asks again. Memoizing the fallback
      // would keep a relay hiccup at first sight (no tags, badge shown) for the whole visit.
      if (!c.configLoaded) this.configFetch = undefined;
      this.removeBranding = c.removeBranding;
      this.tags = c.tags;
      this.keyParam = c.keyParam;
      // Inline custom properties on the host override the :host rules inside STYLES
      // and inherit into the shadow tree. setProperty takes a value, not CSS text,
      // so there is no injection surface even before validation.
      const tokens = c.theme ? deriveAccent(c.theme.accent) : null;
      if (tokens) for (const [k, v] of Object.entries(tokens)) this.root.style.setProperty(k, v);
    });
    return this.configFetch;
  }

  // sessionStorage does not merely return null in some environments, it throws
  // (e.g. Chrome with "block all cookies", or a sandboxed iframe without
  // allow-same-origin). rail-position.ts wraps localStorage the same way, for the same reason.
  private storageGet(key: string): string | null {
    try { return sessionStorage.getItem(key); } catch { return null; }
  }
  private storageSet(key: string, value: string): void {
    try { sessionStorage.setItem(key, value); } catch { /* storage unavailable, grant won't persist */ }
  }

  /**
   * The rail is `position: fixed`, which pins it to the viewport only while nothing between it and
   * the root element establishes a containing block. Measured in Chrome on a page with
   * `body { transform: translateZ(0) }` -- an ordinary promote-to-a-layer hint -- a rail left under
   * <body> sat at top -1139 at scrollY 1500: off screen, unreachable, on a page whose operator
   * installed the widget and has no way to know it is gone.
   *
   * Reparenting to <html> works because it takes the capturing ancestor out of the chain. The two
   * obvious alternatives do not, and both were measured rather than reasoned about:
   * `popover="manual"` stays captured AND inherits a 3px border, padding and auto margins from
   * the UA stylesheet, and `<dialog>` + `showModal()` stays captured too. The top layer escapes
   * clipping and stacking contexts, not an ancestor's transform.
   */
  private escapeCapturingAncestor(): void {
    if (capturingAncestor(this.root) || zoomedAncestor(this.root)) document.documentElement.appendChild(this.root);

    // Nothing to reparent to when the root element is the one capturing: measured with <html>
    // transformed, a fixed child of <html> sits exactly as far off screen as one under <body>.
    // Said once, and said plainly, because the operator cannot see this and the page author can
    // fix it in one line.
    if (!this.rootCaptureReported && capturesFixed(getComputedStyle(document.documentElement) as unknown as ContainingBlockStyle)) {
      this.rootCaptureReported = true;
      console.error(
        "[BurnsideSteps] The <html> element establishes a containing block (transform, filter, " +
        "perspective, will-change, or contain), so no fixed-position element on this page can be " +
        "pinned to the viewport, this widget included. Moving that declaration onto a descendant " +
        "of <html> restores it.",
      );
    }
  }

  private applyVisibility(): void {
    let visible: boolean;
    switch (this.config.mode) {
      case "manual":
        visible = false;
        break;
      case "query": {
        const seen = this.storageGet("bs-feedback-on") === "1";
        const on = new URL(location.href).searchParams.get("feedback") === "on";
        if (on) this.storageSet("bs-feedback-on", "1");
        visible = on || seen;
        break;
      }
      case "key": {
        const flag = `bs-key-ok:${this.config.projectId}`;
        if (this.storageGet(flag) === "1") {
          visible = true;
        } else {
          visible = false;
          if (location.search) void this.revealIfKeyed(flag).catch(() => {});
        }
        break;
      }
      case "on":
        visible = true;
        break;
      default: {
        // Compile-time exhaustiveness: a mode added to the union without a
        // matching case above fails the build here instead of falling open.
        const _never: never = this.config.mode;
        void _never;
        visible = false;
      }
    }
    this.root.style.display = visible ? "" : "none";
    // Only a rail the visitor can actually see justifies a request before they act on it: the
    // response themes that control. A mode that shows nothing fetches nothing.
    if (visible) void this.ensureConfig();
  }

  private async revealIfKeyed(flag: string): Promise<void> {
    // The parameter name has to be known before the key can be extracted, and only the relay
    // knows it -- the operator can rename it. Awaited rather than raced: gating against the
    // wrong parameter fails closed, which is indistinguishable from a wrong key.
    //
    // Not an extra round trip in practice: widget-config is cacheable (for a minute), and the
    // result of a successful gate is remembered in sessionStorage, so this runs once per visitor
    // per session at most.
    await this.ensureConfig().catch(() => {});
    if (await checkAccessKey(this.config, this.keyParam)) {
      this.storageSet(flag, "1");
      this.show();
    }
  }

  show(): void { this.shownForReport = false; this.root.style.display = ""; }
  /** A report that is open is closed first: hiding the root with the page inert behind it would
   *  leave a page that ignores every click, with nothing on screen to say why. */
  hide(): void {
    // A send in flight is abandoned too: the site has said the widget goes, and leaving the page
    // inert behind an invisible form is the one outcome worse than not hearing the result.
    if (this.busy) { this.sending = false; this.reset(); }
    this.root.style.display = "none";
  }

  async open(): Promise<void> {
    // One report at a time. A second open() while one is up would stack a second overlay, and the
    // first would stay over the page after reset() removed the second.
    if (this.busy) return;
    this.busy = true;
    // In manual mode, or before query or key mode has shown the widget, the root is hidden.
    // open() is the site's own "Report a problem" link, so the report has to be seen: the root shows
    // for as long as the report is open, and reset() hides it again. The rail stays hidden as it is.
    if (this.root.style.display === "none") { this.shownForReport = true; this.root.style.display = ""; }
    // Opening IS the deliberate action, so this is where the config comes from when the rail was
    // never visible. Fetched alongside the capture, and waited for briefly after it: the form reads
    // tags and branding once, when it is built, so a form built first would keep "no tags".
    const config = this.ensureConfig().catch(() => {});
    // Captured before the rail hides: hiding it is what drops focus to <body>, and by the time
    // the capture below resolves there is nothing left to remember. Falls back to the rail's own
    // button for an open() called from the host page rather than from the rail.
    this.launcher = (this.shadow.activeElement as HTMLElement | null)
      ?? this.rail.el.querySelector<HTMLElement>("button");
    // Read before the capture: the frozen screenshot is what ends text selection. A press
    // inside the widget snapshotted it already; a keyboard press or an open() from the host page
    // reads it now.
    this.quote = this.pendingQuote ?? this.readQuote();
    this.pendingQuote = null;
    this.quoteButton.suspend(true);
    this.rail.setVisible(false);
    const gen = ++this.captureGen;
    // The rail is gone and nothing replaces it until the screenshot is ready, which on a first
    // press (the screenshot code still loading) can take seconds. A note appears once it has taken
    // a moment; a quick capture never shows it, so it cannot flicker.
    const fonts: { excluded?: string[]; failed?: CaptureFailure } = {};
    clearTimeout(this.busyTimer);
    this.busyTimer = setTimeout(() => this.showBusy(), BUSY_AFTER_MS);
    const viewport = { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio };
    const canvas = await this.quiet(() => captureViewport(this.config.mask, fonts)).then(async (c) => {
      await Promise.race([config, new Promise((r) => setTimeout(r, CONFIG_GRACE_MS))]);
      return c;
    }).finally(() => {
      // Only this capture's: an abandoned capture finishing late would otherwise clear the note of
      // the one that replaced it, or leave its own note up over the restored page.
      if (gen !== this.captureGen) return;
      clearTimeout(this.busyTimer);
      this.hideBusy();
    });
    if (gen !== this.captureGen) return;
    this.captured = canvas;
    this.captureFailed = canvas ? null : fonts.failed ?? "error";
    this.capturedViewport = viewport;
    // The list the capture refused. A capture that never got as far as reading it (it threw early)
    // has no screenshot to caveat, so reading the page now is only ever a fallback.
    this.capturedFontExclusions = fonts.excluded ?? pageFontExclusions();
    if (this.captured) {
      const annotator = new Annotator({
        canvas: this.captured,
        onPin: (pin) => { this.pin = pin; if (!this.popoverEl) { annotator.lock(); this.showPopover(annotator.el); } },
        onCancel: () => this.reset(),
      });
      this.overlay = annotator.el;
      this.shadow.appendChild(annotator.el);
      this.enterModal(annotator.el, "Place a pin on the screenshot, or press Escape to cancel");
      annotator.focus();
      // The selection already says where the comment is, so there is no pin to place.
      if (this.quote) annotator.place(this.quote.pin);
    } else {
      // Non-fatal capture failure → comment-only submission, no pin/image.
      this.showPopover(null);
    }
  }

  private showPopover(anchor: HTMLElement | null): void {
    const sessionGen = this.captureGen;
    const remembered = this.storageGet("bs-name") || undefined;
    /**
     * Once per POPOVER, which is the whole point: pressing Send again after a failure
     * resends the same id, so the relay replays the first outcome instead of filing a second issue.
     * Generating it inside onSubmit would produce a fresh id per attempt and idempotency would mean
     * nothing.
     *
     * Falls back to a random string where crypto.randomUUID is missing (an insecure origin, or an
     * older webview). An id that is merely unlikely to collide is enough here: it is scoped to one
     * tenant and lives for a day.
     */
    const newId = () => typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    let submissionId = newId();
    /**
     * The relay answers a repeated id from its record of the first attempt, so after "couldn't
     * confirm" the same id gets "couldn't confirm" again for a day: with it, Send again could never
     * send. The first press after it keeps the id, which is still right when the first attempt did
     * finish (the relay replays its success). A second "couldn't confirm" in a row means it didn't,
     * so the next press gets a new id and really sends, at the risk of a duplicate the message has
     * already warned about.
     */
    let unconfirmed = 0;
    const popover = new Popover({
      screenshot: this.captured ?? undefined,
      pin: this.pin ?? undefined,
      ...(this.captureFailed ? { screenshotFailed: true } : {}),
      reporterName: remembered,
      showBranding: !this.removeBranding,
      tags: this.tags,
      ...(this.quote ? { quote: this.quote.text } : {}),
      onCancel: () => { if (!this.sending) this.reset(); },
      onResize: () => this.placePopover?.(),
      onSubmit: async (v) => {
        popover.setSending();
        this.sending = true;
        if (v.reporterName) this.storageSet("bs-name", v.reporterName);
        let screenshot: Blob | null = null;
        // We had an image to send and ended up with nothing: canvasToJpegBlob returns null
        // when the encoded JPEG exceeds its cap, and toBlob can fail outright. Track it so
        // the success screen can admit the screenshot is missing instead of implying it
        // was attached. The relay reports its own oversize drop separately.
        let screenshotDropped = false;
        if (this.captured && this.pin) {
          try { screenshot = await canvasToJpegBlob(burnPin(this.captured, this.pin, this.capturedViewport?.w, getComputedStyle(this.root).getPropertyValue("--bs-magenta").trim() || undefined)); }
          catch { screenshot = null; }
          screenshotDropped = screenshot === null;
        }
        // Gated on an image actually being attached: the caveat is about the screenshot's text
        // re-wrapping, so on a comment-only report it would be noise about something the reader
        // cannot see. Read here rather than during the capture because the stylesheet list has
        // settled by now -- `document.fonts.ready` is awaited in captureViewport. Checked against
        // the hosts refused for THIS capture, not a fixed list.
        const fontHostsSkipped = screenshot ? skippedFontHosts(Array.from(document.styleSheets), this.capturedFontExclusions) : [];
        // Asked for now, as the report goes out, rather than at page load: one request
        // per report instead of per page view, and a ticket seconds old rather than one fetched
        // when the page opened.
        const ticket = await fetchTicket(this.config);
        const meta: SubmitMeta = {
          projectId: this.config.projectId,
          title: v.title,
          description: v.description || undefined,
          reporterName: v.reporterName || undefined,
          tags: v.tags,
          url: location.href,
          pin: this.pin ?? undefined,
          // The quote is sent while the reporter can see it, and not once they remove it.
          ...(v.quote ? { quote: v.quote } : {}),
          viewport: this.capturedViewport ?? { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
          consoleLog: this.getLog(),
          submissionId,
          ...(ticket ? { nonce: ticket } : {}),
          ...(fontHostsSkipped.length ? { fontHostsSkipped } : {}),
          ...(this.captureFailed ? { captureFailed: this.captureFailed } : {}),
          sdk: __WIDGET_VERSION__,
        };
        let res = await submitFeedback(this.config, meta, screenshot);
        // A ticket rejection the reporter should never meet. "expired" is rare -- the ticket is
        // fetched as the report goes out -- but a ticket fetch that failed or timed out sends the
        // report with none, and the relay answers "missing". Both mean the relay would accept this
        // report with a current ticket, so both get ONE fresh attempt. Only "bad-signature" and
        // "malformed" are hopeless, and retrying those would be a loop. The retry carries the same
        // submissionId, so the relay's record of it makes the retry safe even if the first attempt
        // did file.
        if (!res.ok && (res.ticket === "expired" || res.ticket === "missing")) {
          const fresh = await fetchTicket(this.config);
          // Retried whatever that produced, including nothing. Gating on having a FRESH ticket
          // looks safer and is worse: if the fetch failed, or the relay has stopped issuing them,
          // the reporter loses a report they already wrote over a token they never saw. The relay
          // decides whether the attempt is acceptable; the widget gives it one more chance.
          const { nonce: _stale, ...rest } = meta;
          res = await submitFeedback(this.config, { ...rest, ...(fresh ? { nonce: fresh } : {}) }, screenshot);
        }
        this.sending = false;
        if (sessionGen !== this.captureGen) return;
        if (!res.ok && res.reason === "maybe-filed") { if (++unconfirmed >= 2) { submissionId = newId(); unconfirmed = 0; } }
        else unconfirmed = 0;
        // A dry-run report goes nowhere, so a demo page cannot show what was "filed" unless the widget
        // hands it over: the shadow root keeps it from the page. Dry-run only, so a real report is
        // never exposed to the host page's scripts. The ticket and submission id mean nothing there.
        //
        // Cancelable, so a page that draws the report can say so. The widget's frozen screenshot
        // covers the page until it closes, and it would stay up for the six seconds the demo notice
        // reads: a report drawn underneath within a tenth of a second would seem to take seconds to
        // arrive. A claimed report closes as a real one does, after "Submitted"; the page's own
        // copy says nothing was filed. Unclaimed, the notice stays.
        let shownByPage = false;
        if (res.ok && this.config.dryRun) {
          const { nonce: _n, submissionId: _s, ...report } = meta;
          shownByPage = !window.dispatchEvent(new CustomEvent("burnside:dry-run-report", { detail: { meta: report, screenshot }, cancelable: true }));
        }
        if (res.ok) {
          const dropped = screenshotDropped || res.shotTooLarge === true ? "size" : res.shotSkipped === true ? (res.shotSkippedReason === "storage" ? "storage" : "other") : false;
          const demoNotice = this.config.dryRun === true && !shownByPage;
          popover.setDone(demoNotice, dropped);
          setTimeout(() => { if (sessionGen === this.captureGen) this.reset(); }, dropped || demoNotice ? NOTICE_CLOSE_MS : SUBMITTED_CLOSE_MS);
        }
        else popover.setError(res.reason);
      },
    });
    (anchor ?? this.shadow).appendChild(popover.el);
    this.popoverEl = popover.el;
    this.popover = popover;
    if (anchor) {
      /**
       * One dialog serves both stages of this flow, so its name has to move with them. The
       * popover is appended INSIDE the overlay and deliberately gets no role of its own (nested
       * aria-modal dialogs would be a worse defect than a stale name), which leaves the overlay as
       * the only named dialog -- otherwise still carrying "Place a pin on the screenshot" while it
       * contains a title, a description and Send, with the pin already placed.
       *
       * A stale name is quiet rather than loud, so a keyboard pass does not catch it: nothing
       * re-reads a dialog's name unprompted. It surfaces when somebody re-enters the dialog or asks
       * a screen reader where they are, and is told to do something they have already done.
       *
       * Escape is named at both stages because it works at both.
       */
      anchor.setAttribute("aria-label", "Send feedback, or press Escape to cancel");
    } else {
      // No annotator overlay to anchor to (capture failed -> comment-only fallback): render
      // fixed + centered so it's actually visible instead of landing at the top of the page.
      this.overlay = popover.el;
      // Capture failed, so the popover IS the overlay. It gets the same modal treatment: a
      // full-viewport card the page is still tabbable behind is the same defect either way.
      this.enterModal(popover.el, "Send feedback");
      popover.el.classList.add("bs-pop-alone");
      popover.el.style.position = "fixed";
      popover.el.style.left = "50%";
      popover.el.style.top = "80px";
      popover.el.style.transform = "translateX(-50%)";
    }
    if (this.pin) {
      const pin = this.pin;
      const el = popover.el;
      // Measured and placed again whenever the form or the window changes size: placed once, a
      // growing description or a failure line would push Send below a phone's screen, where the
      // fixed overlay cannot be scrolled to reach it.
      const place = () => {
        const vw = window.innerWidth, vh = window.innerHeight;
        const box = el.getBoundingClientRect();
        const pos = placeBesidePin(pin.xPct * vw, pin.yPct * vh, box.width || 340, box.height || 280, vw, vh);
        el.style.left = `${pos.left}px`;
        el.style.top = `${pos.top}px`;
      };
      place();
      this.placePopover = place;
      window.addEventListener("resize", place, { passive: true });
      this.stopPlacing = () => { window.removeEventListener("resize", place); this.placePopover = null; };
    }
  }

  /** Re-places the form after it grows; set while a pinned form is open. */
  private placePopover: (() => void) | null = null;

  /**
   * Everything a full-viewport overlay owes the page it covers.
   *
   * inert rather than aria-hidden: aria-hidden takes the page out of the accessibility tree but
   * leaves it tabbable and clickable, so a keyboard user still lands on controls they cannot see
   * behind an opaque surface. inert does both, and is what `dialog.showModal()` does natively.
   */
  private enterModal(el: HTMLElement, label: string): void {
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", label);
    for (const node of Array.from(document.body.children)) {
      // Never our own root, and never something the host page inerted itself -- untracked means
      // un-inert leaves it exactly as found rather than switching part of their page back on.
      if (node === this.root || node.hasAttribute("inert")) continue;
      node.setAttribute("inert", "");
      this.inerted.push(node as HTMLElement);
    }
    el.addEventListener("keydown", this.trapTab);
    // A chat bubble or cookie banner added to the page while the form is open would stay clickable
    // behind it, so anything added now is inerted too, and un-inerted with the rest.
    this.inertWatch?.disconnect();
    this.inertWatch = new MutationObserver((records) => {
      for (const r of records) for (const n of Array.from(r.addedNodes)) {
        // Never a widget root, ours or a second embed's: an inert root is a widget nobody can use.
        if (!(n instanceof HTMLElement) || n.hasAttribute("data-burnside-steps") || n.hasAttribute("inert")) continue;
        n.setAttribute("inert", "");
        this.inerted.push(n);
      }
    });
    this.inertWatch.observe(document.body, { childList: true });
  }

  private exitModal(): void {
    this.inertWatch?.disconnect();
    this.inertWatch = null;
    for (const node of this.inerted) node.removeAttribute("inert");
    this.inerted = [];
  }

  /** Focusable descendants of the overlay, in document order. Once a pin is placed the popover is
   *  appended INSIDE the overlay, so its fields join this list without any extra wiring. */
  private focusables(root: HTMLElement): HTMLElement[] {
    const sel = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return [...root.querySelectorAll<HTMLElement>(sel)].filter((el) => el.style.display !== "none");
  }

  // Only the two edges are intercepted. Swallowing every Tab would stop focus moving BETWEEN the
  // dialog's own controls, which is worse than focus escaping at the edges.
  private trapTab = (e: KeyboardEvent): void => {
    if (e.key !== "Tab" || !this.overlay) return;
    const els = this.focusables(this.overlay);
    if (els.length === 0) return;
    const [first, last] = [els[0]!, els[els.length - 1]!];
    const active = this.shadow.activeElement;
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  };

  private readQuote(): PageQuote | null {
    return readQuote(document.getSelection(), { widgetHost: this.root, ...(this.config.mask ? { mask: this.config.mask } : {}) });
  }

  private showBusy(): void {
    if (this.busyEl) return;
    const el = document.createElement("div");
    el.className = "bs-busy";
    el.setAttribute("role", "status");
    el.textContent = "Taking a screenshot…";
    this.busyEl = el;
    this.shadow.appendChild(el);
  }

  private hideBusy(): void {
    this.busyEl?.remove();
    this.busyEl = null;
  }

  private reset(): void {
    // Not while a report is sending: the outcome would be thrown away, and the visitor would
    // believe they had canceled a report that was filed. Sending always ends: the ticket fetch and
    // the submit each have a deadline, and a rejected ticket is retried once.
    if (this.sending) return;
    this.captureGen++;
    clearTimeout(this.busyTimer);
    this.hideBusy();
    this.stopPlacing?.();
    this.stopPlacing = null;
    this.captureFailed = null;
    this.capturedViewport = null;
    this.busy = false;
    this.exitModal();
    if (this.overlay) { this.overlay.removeEventListener("keydown", this.trapTab); this.overlay.remove(); this.overlay = null; }
    this.captured = null;
    this.pin = null;
    this.quote = null;
    this.pendingQuote = null;
    this.popoverEl = null;
    this.popover = null;
    this.rail.setVisible(true);
    this.quoteButton?.suspend(false);
    if (this.shownForReport) { this.shownForReport = false; this.root.style.display = "none"; }
    // After the rail is visible again, or focus() lands on a display:none element and is dropped.
    this.launcher?.focus();
    this.launcher = null;
  }
}
