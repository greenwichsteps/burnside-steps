import type { Pin } from "./geometry";
import type { TagDef } from "./types";
import type { FailureReason } from "./submit";
import { cut } from "./console-buffer";

/** What a failed send says, and what its button says, per reason. A table rather than a
 *  conditional chain so that no reason can fall through to another's copy. A null button is a
 *  failure that sending again can't fix: Send reads Submit and is grayed out, since a pressable
 *  Submit would be useless while implying it isn't. */
const FAILURE_COPY: Record<FailureReason, readonly [message: string, button: string | null]> = {
  "maybe-filed": ["We couldn't confirm this was submitted. It may already have been filed.", "Submit again"],
  // No "Please try again later.": Submit is grayed out for good here, so the sentence would promise
  // something the form can't do.
  permanent: ["This site's feedback isn't reaching its destination.", null],
  "rate-limited": ["Too many reports were submitted just now. Wait a minute, then submit again.", "Submit again"],
  "too-large": ["This report is too large for this site to accept.", null],
  rejected: ["This site couldn't accept your feedback.", null],
  transient: ["Couldn't submit. Try again.", "Submit again"],
};

/** Submit's content for one of its labels; Submitting… leads with the spinner. */
function sendLabel(text: string, spinning = false): Node[] {
  const label = document.createTextNode(text);
  if (!spinning) return [label];
  const spin = document.createElement("span");
  spin.className = "bs-send-spin";
  return [spin, label];
}

const TITLE_MAX = 120;
/** How many characters from the limit the counter appears. 24 of 120, so it is silent for a
 *  normal title and present for the ones that are about to be cut. */
const TITLE_COUNT_FROM = 24;
/** Cap for the description's auto-grow. Beyond this it scrolls, so Send stays on screen. */
const DESC_MAX_H = 160;
/** Widest the large view's backing canvas is drawn. It is displayed smaller; this bounds memory for a
 *  capture taken on a large, high-density display. */
const VIEWER_MAX_W = 1920;
/** The thumbnail's backing canvas, 2x its 64x45 box. */
const THUMB_W = 128;
const THUMB_H = 90;
export interface PopoverValues {
  title: string; description: string; reporterName: string; tags: string[];
  /** The selected text, while it is still shown. Absent once the reporter removes it. */
  quote?: string;
}
export interface PopoverOptions {
  screenshot?: HTMLCanvasElement;
  pin?: Pin;
  reporterName?: string;
  showBranding?: boolean;
  tags: TagDef[];
  /**
   * The page text the reporter selected, shown as a quote they cannot edit, above an empty
   * Details box.
   */
  quote?: string;
  /** The screenshot couldn't be taken; the form says so above the fields. */
  screenshotFailed?: boolean;
  /** Called when the form's size changes, so the widget can keep it on screen. */
  onResize?: () => void;
  onSubmit: (v: PopoverValues) => void;
  onCancel: () => void;
}

/** Says "submitted", to match Submit. */
const SCREENSHOT_FAILED = "The screenshot couldn't be taken. Your report will be submitted without it.";

/** Enter that confirms a Japanese, Chinese or Korean input candidate is not a send. Safari
 *  delivers it after compositionend, so keyCode 229 is checked as well as isComposing. */
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

// The popover mounts inside the widget's shadow root, which scopes ids -- so a fixed one cannot
// collide with anything on the host page, and aria-describedby resolves within that root.
const STATUS_ID = "bs-status";
/** Same reasoning as STATUS_ID above: scoped by the shadow root, so a fixed id is safe. */
const TITLE_COUNT_ID = "bs-title-count";

export class Popover {
  readonly el: HTMLElement;
  private titleEl: HTMLTextAreaElement;
  /** A send is in flight. Send stays focusable (aria-disabled, not disabled) so focus is
   *  not dropped to the host page, and presses are ignored here instead. */
  private sending = false;
  private descEl: HTMLTextAreaElement;
  private nameEl!: HTMLInputElement;
  private sendEl: HTMLButtonElement;
  private statusEl: HTMLElement;
  private noticeEl: HTMLElement;
  private tagWrap!: HTMLElement;
  /** The selected text while it is shown; null once removed or when there was none. */
  private quote: string | null = null;
  private tags: TagDef[];
  private selected = new Set<string>();
  private onSubmit: (v: PopoverValues) => void;
  private onCancel: () => void;
  private viewer: HTMLElement | null = null;
  /** The open viewer's own dismiss path (removes it, restores inert, returns focus), or null. */
  private closeViewer: (() => void) | null = null;
  /** The "Discard this report?" row while it is shown, with how to dismiss it. */
  private confirm: { el: HTMLElement; keep: () => void } | null = null;
  /** The report went through: nothing typed is left to lose. */
  private done = false;

  constructor(opts: PopoverOptions) {
    this.onSubmit = opts.onSubmit;
    this.onCancel = opts.onCancel;
    this.tags = opts.tags;

    const el = document.createElement("div");
    el.className = "bs-popover";
    el.appendChild(this.closeButton());
    if (opts.screenshot) el.appendChild(this.thumbnail(opts.screenshot, opts.pin));

    const body = document.createElement("div");
    body.className = "bs-pop-body";
    // A textarea that grows to three lines rather than a one-line input, which shows about a
    // quarter of a long title. Still one line of text: Enter sends, and a pasted line break becomes a
    // space, since a title with a line break in it is not a title any tracker shows.
    const title = document.createElement("textarea");
    title.className = "bs-title";
    title.rows = 1;
    title.maxLength = TITLE_MAX;
    title.placeholder = "What's the issue?";
    title.setAttribute("aria-label", "Title");
    title.dir = "auto";

    /**
     * The field stops at 120 characters, and without this nothing would say so: the reporter
     * would not know that what they typed had been cut.
     *
     * Silent until the limit is close. A counter on every short title is noise, and this is the
     * first field someone touches. `aria-describedby` rather than a live region: this updates on
     * every keystroke, and announcing that would make the field unusable with a screen reader.
     */
    const count = document.createElement("div");
    count.className = "bs-title-count";
    count.id = TITLE_COUNT_ID;
    title.setAttribute("aria-describedby", count.id);
    const updateCount = () => {
      const left = TITLE_MAX - title.value.length;
      count.textContent = left <= TITLE_COUNT_FROM ? `${left} left` : "";
    };
    title.addEventListener("input", updateCount);

    title.addEventListener("input", () => this.clearTitleInvalid());
    const growTitle = () => {
      if (/[\r\n]/.test(title.value)) title.value = title.value.replace(/[\r\n]+/g, " ");
      title.style.height = "auto";
      title.style.height = `${title.scrollHeight}px`;
    };
    title.addEventListener("input", growTitle);
    title.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !composing(e)) { e.preventDefault(); this.submit(); }
    });
    const desc = document.createElement("textarea");
    desc.className = "bs-desc";
    desc.maxLength = 5000;
    // Which edges have more text past them, for the fade that says the box scrolls.
    const edges = () => {
      desc.classList.toggle("bs-more-above", desc.scrollTop > 1);
      desc.classList.toggle("bs-more-below", desc.scrollTop + desc.clientHeight < desc.scrollHeight - 1);
    };
    /**
     * Two rows for a 5000-character field with `resize: none` are not enough without auto-grow:
     * a 126-character description needs a scrollHeight of 57 against a clientHeight of 40, with
     * the top visible line sheared mid-glyph.
     *
     * Height is cleared before reading scrollHeight so the box SHRINKS as well as grows; without
     * that, scrollHeight never reports less than the height already set and a deleted paragraph
     * leaves the card tall. Capped rather than unbounded, or a long description pushes Send off a
     * short viewport, and `overflow-y: auto` in the stylesheet makes the tail reachable past the cap.
     */
    const grow = () => {
      desc.style.height = "auto";
      desc.style.height = `${Math.min(desc.scrollHeight, DESC_MAX_H)}px`;
      edges();
    };
    desc.addEventListener("input", grow);
    desc.addEventListener("scroll", edges, { passive: true });
    desc.rows = 2;
    desc.placeholder = "Add detail (optional)…";
    desc.setAttribute("aria-label", "Description");
    desc.dir = "auto";
    const status = document.createElement("div");
    status.className = "bs-status";
    status.id = STATUS_ID;
    // role="alert" and nothing else. Its implicit live value is assertive; adding an explicit
    // aria-live="polite" alongside looks like belt and braces and is the opposite -- the explicit
    // value wins, and the one message meant to interrupt gets queued instead.
    status.setAttribute("role", "alert");
    // The success announcement lives in its OWN region. The one above is role="alert" (assertive),
    // right for a failure and wrong for "Feedback submitted", which must not interrupt. role="status"
    // is implicitly polite; like the alert it exists empty from construction so the later text is
    // announced as a change. `bs-vh` hides it while the button's own "Submitted" says the same.
    const notice = document.createElement("div");
    notice.className = "bs-notice bs-vh";
    notice.setAttribute("role", "status");
    const quoted = opts.quote ? this.quoteBlock(opts.quote, desc, grow) : null;
    const failedNote = opts.screenshotFailed ? (() => {
      const n = document.createElement("p");
      n.className = "bs-shot-failed";
      n.textContent = SCREENSHOT_FAILED;
      return [n];
    })() : [];
    body.append(...failedNote, title, count, ...(quoted ? [quoted.block] : []), desc, ...(quoted ? [quoted.rewrite] : []), status, notice);
    el.appendChild(body);

    const foot = document.createElement("div");
    foot.className = "bs-pop-foot";
    const left = document.createElement("div");
    left.className = "bs-pop-left";
    left.append(this.tagControl(), this.nameControl(opts.reporterName));
    const send = document.createElement("button");
    send.type = "button";
    send.className = "bs-send";
    // Submit, Submitting…, Submitted: one verb throughout.
    send.textContent = "Submit";
    send.addEventListener("click", () => this.submit());
    foot.append(left, send);
    el.appendChild(foot);

    // The credit's text is fixed. Whether it shows is `showBranding`, which follows the
    // widget-config's `removeBranding`: the operator turns it off on the project page.
    if (opts.showBranding) {
      const credit = document.createElement("div");
      credit.className = "bs-pop-credit";
      credit.textContent = "Powered by Burnside Steps";
      el.appendChild(credit);
    }

    this.el = el;
    this.titleEl = title;
    this.descEl = desc;
    this.sendEl = send;
    this.statusEl = status;
    this.noticeEl = notice;
    setTimeout(() => { title.focus(); this.reserveSendWidth(); }, 0);
    // A web font that arrives later (a page that loads the widget's own face) changes the widths.
    document.fonts?.ready.then(() => this.reserveSendWidth()).catch(() => {});
    // The description grows, a failure adds a line, the title wraps: each moves the form's
    // bottom edge, and the widget has to place it again or Send ends up below the screen.
    if (opts.onResize && typeof ResizeObserver !== "undefined") {
      let last = 0;
      new ResizeObserver(() => {
        const h = el.offsetHeight;
        if (h !== last) { last = h; opts.onResize!(); }
      }).observe(el);
    }
  }

  /**
   * Sizes Submit to its widest label, measured in the font this page actually renders, so a send
   * or a failure never widens it and re-wraps the tags beside it. The stylesheet's 9em floor is
   * enough in the common system fonts; a wider fallback, as many Linux systems render, needs more.
   * Each label is swapped in and measured within one task, so none is ever painted.
   */
  private reserveSendWidth(): void {
    const send = this.sendEl;
    if (!send.isConnected) return;
    const shown = [...send.childNodes];
    send.style.minWidth = "";
    let widest = 0;
    for (const label of [sendLabel("Submit"), sendLabel("Submitting…", true), sendLabel("Submit again"), sendLabel("Submitted")]) {
      send.replaceChildren(...label);
      widest = Math.max(widest, parseFloat(getComputedStyle(send).width) || 0);
    }
    send.replaceChildren(...shown);
    // Rounded up, so every label fits within it and the button's width never moves.
    if (widest > 0) send.style.minWidth = `${Math.ceil(widest)}px`;
  }

  private closeButton(): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "bs-pop-close";
    b.setAttribute("aria-label", "Close");
    b.textContent = "✕";
    b.addEventListener("click", () => this.requestClose());
    return b;
  }

  /**
   * Closing a form with typed text asks first. Escape and ✕ both come here, so a stray Escape
   * cannot throw a written report away without a word. With nothing typed, or once the report is
   * submitted, it closes at once. Asked a second time (Escape again), it backs out of the question
   * and keeps the report, the way Escape cancels any confirmation.
   */
  requestClose(): void {
    if (this.confirm) { this.confirm.keep(); return; }
    const typed = !this.done && (this.titleEl.value.trim() !== "" || this.descEl.value.trim() !== "");
    if (!typed) { this.onCancel(); return; }
    const root = this.el.getRootNode() as ShadowRoot | Document;
    const before = root.activeElement as HTMLElement | null;
    const row = document.createElement("div");
    row.className = "bs-confirm";
    row.setAttribute("role", "alertdialog");
    row.setAttribute("aria-label", "Discard this report?");
    const q = document.createElement("span");
    q.className = "bs-confirm-q";
    q.textContent = "Discard this report?";
    const keep = document.createElement("button");
    keep.type = "button";
    keep.className = "bs-confirm-keep";
    keep.textContent = "Keep writing";
    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "bs-confirm-discard";
    discard.textContent = "Discard";
    const dismiss = () => { row.remove(); this.confirm = null; (before && before.isConnected ? before : this.titleEl).focus(); };
    keep.addEventListener("click", dismiss);
    discard.addEventListener("click", () => { row.remove(); this.confirm = null; this.onCancel(); });
    row.append(q, keep, discard);
    this.el.insertBefore(row, this.el.querySelector(".bs-pop-foot"));
    this.confirm = { el: row, keep: dismiss };
    // The safe answer holds focus: Enter straight after a stray Escape keeps the report.
    keep.focus();
  }

  /**
   * A button, not a picture: the preview is the only way to check what is about to be sent, and a
   * thumbnail is too small to check anything. It opens a large view of the SAME capture.
   * Nothing is recaptured; the view draws from the canvas the annotator already holds.
   */
  private thumbnail(canvas: HTMLCanvasElement, pin?: Pin): HTMLElement {
    const thumb = document.createElement("button");
    thumb.type = "button";
    thumb.className = "bs-pop-thumb";
    thumb.setAttribute("aria-label", "View screenshot");
    const c = document.createElement("canvas");
    c.width = THUMB_W;
    c.height = THUMB_H;
    // Cover-fit: the box has its own aspect ratio, so drawing the whole capture into it would
    // stretch the picture. A window of the capture with the box's ratio is drawn instead, centered
    // on the pin (or the middle) and held inside the image, so the pin is always in view. The dot
    // is then positioned within that window, not within the whole capture.
    const w = Math.max(1, canvas.width), h = Math.max(1, canvas.height);
    const boxRatio = THUMB_W / THUMB_H;
    const visW = Math.min(1, boxRatio / (w / h));
    const visH = Math.min(1, (w / h) / boxRatio);
    const startOf = (center: number, vis: number) => Math.min(Math.max(center - vis / 2, 0), 1 - vis);
    const sx = startOf(pin?.xPct ?? 0.5, visW), sy = startOf(pin?.yPct ?? 0.5, visH);
    try {
      const ctx = c.getContext("2d");
      if (ctx) ctx.drawImage(canvas, sx * w, sy * h, visW * w, visH * h, 0, 0, c.width, c.height);
    } catch { /* jsdom has no 2d context */ }
    thumb.appendChild(c);
    if (pin) thumb.appendChild(this.pinDot("bs-pop-thumb-pin", { xPct: (pin.xPct - sx) / visW, yPct: (pin.yPct - sy) / visH }));
    thumb.addEventListener("click", () => this.openViewer(thumb, canvas, pin));
    return thumb;
  }

  private pinDot(cls: string, pin: Pin): HTMLElement {
    const dot = document.createElement("span");
    dot.className = cls;
    dot.style.left = `${pin.xPct * 100}%`;
    dot.style.top = `${pin.yPct * 100}%`;
    return dot;
  }

  /**
   * The large view. Mounted INSIDE the popover, so tearing the popover or its overlay down takes the
   * view with it, and nothing can be left orphaned in the shadow root.
   *
   * It does not add a keydown handler of its own beside the widget's. The widget closes everything
   * on a document-level Escape and traps Tab on the overlay; both would act on events from in here,
   * so this handler runs first, at the element, and stops those two keys from traveling on.
   * Escape then closes only the view, and Tab goes nowhere, which is correct while the view has a
   * single control. Focus is moved into it on open and handed back to the thumbnail on close.
   */
  private openViewer(opener: HTMLElement, canvas: HTMLCanvasElement, pin?: Pin): void {
    if (this.viewer) return;
    const view = document.createElement("div");
    view.className = "bs-viewer";
    view.setAttribute("role", "dialog");
    view.setAttribute("aria-label", "View screenshot");
    // So a click on the scrim or the picture lands focus here rather than on <body>, where Escape
    // would reach the widget's document handler and close the whole popover.
    view.tabIndex = -1;

    const frame = document.createElement("div");
    frame.className = "bs-viewer-frame";
    const ratio = canvas.width > 0 && canvas.height > 0 ? canvas.width / canvas.height : 16 / 10;
    frame.style.setProperty("--viewer-ratio", String(ratio));
    const big = document.createElement("canvas");
    const scale = Math.min(1, VIEWER_MAX_W / Math.max(1, canvas.width));
    big.width = Math.max(1, Math.round(canvas.width * scale));
    big.height = Math.max(1, Math.round(canvas.height * scale));
    try {
      const ctx = big.getContext("2d");
      if (ctx) ctx.drawImage(canvas, 0, 0, big.width, big.height);
    } catch { /* jsdom has no 2d context */ }
    frame.appendChild(big);
    if (pin) frame.appendChild(this.pinDot("bs-viewer-pin", pin));

    const close = document.createElement("button");
    close.type = "button";
    close.className = "bs-viewer-close";
    close.setAttribute("aria-label", "Close screenshot");
    close.textContent = "\u2715";
    // Everything else in the popover, and its siblings in the overlay (the annotator surface), goes
    // inert while the view is open, the way widget.ts's enterModal does for the page: a screen
    // reader's virtual cursor can otherwise reach the fields behind it, and activating one moves
    // focus out of the view. Only what this call changed is restored, so something already inert
    // stays that way.
    const inerted: Element[] = [];
    const behind = [...this.el.children, ...(this.el.parentElement?.children ?? [])];
    for (const node of behind) {
      if (node === view || node === this.el || node.hasAttribute("inert")) continue;
      node.setAttribute("inert", "");
      inerted.push(node);
    }
    view.setAttribute("aria-modal", "true");
    const dismiss = () => {
      view.remove();
      this.viewer = null;
      for (const node of inerted) node.removeAttribute("inert");
      this.closeViewer = null;
      opener.focus();
    };
    this.closeViewer = dismiss;
    close.addEventListener("click", dismiss);
    view.addEventListener("click", (e) => { if (e.target === view) dismiss(); });
    view.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismiss(); }
      else if (e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close.focus(); }
    });

    view.append(frame, close);
    this.el.appendChild(view);
    this.viewer = view;
    close.focus();
  }

  private tagControl(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "bs-tag";
    if (this.tags.length === 0) { this.tagWrap = wrap; return wrap; }
    const add = document.createElement("button");
    add.type = "button";
    add.className = "bs-tag-add";
    add.textContent = "＋ Tag";
    // Focus follows to the first tag: the pressed button is replaced, and focus would otherwise
    // fall to the page with nothing said about the tags that appeared.
    add.addEventListener("click", () => { this.expandTags(); this.tagWrap.querySelector<HTMLElement>(".bs-tag-chip")?.focus(); });
    wrap.appendChild(add);
    this.tagWrap = wrap;
    return wrap;
  }

  private expandTags(): void {
    this.tagWrap.replaceChildren();
    for (const t of this.tags) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "bs-tag-chip";
      chip.dataset.tag = t.id;
      // Selected is more than a color change: without aria-pressed a screen reader reads
      // "Bug, button" either way.
      chip.setAttribute("aria-pressed", "false");
      if (t.color) {
        const swatch = document.createElement("span");
        swatch.className = "bs-tag-swatch";
        swatch.style.backgroundColor = t.color;
        chip.appendChild(swatch);
      }
      chip.appendChild(document.createTextNode(t.name));
      chip.addEventListener("click", () => this.toggleTag(t.id));
      this.tagWrap.appendChild(chip);
    }
  }

  private toggleTag(id: string): void {
    if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id);
    for (const chip of this.tagWrap.querySelectorAll<HTMLElement>(".bs-tag-chip")) {
      const on = this.selected.has(chip.dataset.tag!);
      chip.classList.toggle("on", on);
      chip.setAttribute("aria-pressed", String(on));
    }
  }

  private nameControl(remembered?: string): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "bs-pop-namewrap";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bs-pop-name";
    const input = document.createElement("input");
    input.className = "bs-name";
    input.maxLength = 100;
    input.placeholder = "Your name";
    input.setAttribute("aria-label", "Your name");
    input.dir = "auto";
    input.style.display = "none";
    if (remembered) input.value = remembered;

    const render = () => {
      const v = input.value.trim();
      btn.replaceChildren();
      if (v) {
        const b = document.createElement("b");
        b.textContent = v;
        btn.append(document.createTextNode("as "), b);
      } else {
        btn.textContent = "＋ Your name";
      }
    };
    render();
    let beforeEdit = input.value;
    btn.addEventListener("click", () => { beforeEdit = input.value; btn.style.display = "none"; input.style.display = ""; input.focus(); });
    // Escape here backs out of the name only. Otherwise it would reach the widget's own Escape and
    // close the whole report, title and description with it.
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      input.value = beforeEdit;
      input.blur();
      btn.focus();
    });
    input.addEventListener("blur", () => { input.style.display = "none"; btn.style.display = ""; render(); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !composing(e)) { e.preventDefault(); input.blur(); } });
    wrap.append(btn, input);
    this.nameEl = input;
    return wrap;
  }

  // The red placeholder cannot be the entire signal: it is not announced, is invisible to a screen
  // reader, and disappears on the first keystroke.
  private markTitleInvalid(message: string): void {
    this.titleEl.classList.add("bs-invalid");
    this.titleEl.setAttribute("aria-invalid", "true");
    this.titleEl.setAttribute("aria-describedby", STATUS_ID);
    this.statusEl.textContent = message;
    this.titleEl.focus();
  }

  // Gated on the field actually being marked invalid, so typing after a FAILED SEND does not wipe
  // that message: a send failure is not a field validation failure, and the two share this region.
  private clearTitleInvalid(): void {
    if (this.titleEl.getAttribute("aria-invalid") !== "true") return;
    this.titleEl.classList.remove("bs-invalid");
    this.titleEl.removeAttribute("aria-invalid");
    // Back to the character count, which the error replaced; removing the attribute would leave
    // the count undescribed for the rest of the report.
    this.titleEl.setAttribute("aria-describedby", TITLE_COUNT_ID);
    this.statusEl.textContent = "";
  }

  private submit(): void {
    if (this.sendEl.disabled || this.sending) return;
    const title = this.titleEl.value.trim();
    if (!title) { this.markTitleInvalid("Add a title before submitting."); return; }
    this.onSubmit({
      title,
      description: this.descEl.value.trim(),
      reporterName: this.nameEl.value.trim(),
      tags: [...this.selected],
      ...(this.quote !== null ? { quote: this.quote } : {}),
    });
  }

  /**
   * The selected text as a quote the reporter cannot edit, so the issue always shows exactly what
   * was on the page. A × removes it, for a selection made by mistake. "Suggest a rewrite" copies it
   * into Details, for the copy edit, without touching the original. Every value goes in as text.
   */
  private quoteBlock(text: string, desc: HTMLTextAreaElement, grow: () => void): { block: HTMLElement; rewrite: HTMLElement } {
    this.quote = text;
    const block = document.createElement("div");
    block.className = "bs-quoted";
    block.setAttribute("role", "group");
    block.setAttribute("aria-label", "Selected text");
    const quote = document.createElement("blockquote");
    quote.className = "bs-quoted-text";
    quote.textContent = text;
    quote.dir = "auto";
    // A long selection scrolls inside the quote; a scrolling region has to be reachable by keyboard.
    quote.tabIndex = 0;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "bs-quoted-remove";
    remove.setAttribute("aria-label", "Remove the selected text");
    remove.textContent = "✕";
    block.append(quote, remove);

    const rewrite = document.createElement("button");
    rewrite.type = "button";
    rewrite.className = "bs-rewrite";
    rewrite.textContent = "Suggest a rewrite";
    rewrite.onclick = () => {
      const before = desc.value.trim();
      desc.value = cut(before ? `${before}\n\n${text}` : text, desc.maxLength);
      grow();
      // Used once: a second press would paste the text again under the reporter's edit. Focus is
      // already moving to Details, so removing the pressed button strands nothing.
      desc.focus();
      rewrite.remove();
    };
    // The button that had focus goes with the block, so focus lands on the field it leaves behind.
    remove.onclick = () => {
      this.quote = null;
      block.remove();
      rewrite.remove();
      desc.focus();
    };
    return { block, rewrite };
  }

  setSending(): void {
    this.sending = true;
    this.sendEl.setAttribute("aria-disabled", "true");
    this.el.classList.add("bs-sending");
    this.statusEl.textContent = "";
    this.sendEl.replaceChildren(...sendLabel("Submitting…", true));
  }

  /**
   * Says why a send failed, from `reason`: one of the six FailureReasons in submit.ts, where
   * failureReason decides which one applies. Each has its own sentence, so a 429 and a 403 do not
   * both read "Couldn't submit. Try again."
   *
   * "maybe-filed" is the relay not knowing whether the report was filed. The reporter is told so,
   * and the button says "Submit again" rather than "Retry", because retry means the first one
   * failed and here we do not know that. Send stays available. The reporter has no access to the
   * operator's tracker (which is why the success state shows no issue link), so taking the button
   * away would leave them with a report they cannot confirm and cannot re-send. A duplicate issue
   * is an annoyance for the operator; a bug report that was actually lost is the product failing at
   * the one thing it does.
   *
   * "permanent" is the relay saying retrying cannot work: a revoked token, a repo that is gone, a
   * destination that will refuse this forever. It must not say "Try again", which is a promise, and
   * must not say only "Couldn't submit", which a reporter reads as their own connection and answers
   * by retrying. It names the site as the place the problem is, without exposing which credential
   * of the operator's is broken to a stranger.
   *
   * A failure that resending cannot fix never instructs a retry, and grays Send out: the button
   * stays on the card, but a pressable Submit would be useless while implying it wasn't. The text
   * stays in the form, and closing it is the way out. A rate limit says to wait first.
   */
  setError(reason: FailureReason = "transient"): void {
    this.sending = false;
    this.sendEl.removeAttribute("aria-disabled");
    this.el.classList.remove("bs-sending");
    const [message, button] = FAILURE_COPY[reason];
    this.statusEl.textContent = message;
    const root = this.el.getRootNode() as ShadowRoot | Document;
    const inField = root.activeElement === this.titleEl || root.activeElement === this.descEl;
    if (button === null) {
      // A failure that sending again can't fix grays Send out rather than leaving it pressable.
      // It reads Submit, so it says what it is.
      // Focus goes to the card, as on success: a disabled button can't hold it.
      this.sendEl.replaceChildren(document.createTextNode("Submit"));
      this.sendEl.disabled = true;
      if (!inField) { this.el.tabIndex = -1; this.el.focus(); }
      return;
    }
    this.sendEl.disabled = false;
    this.sendEl.replaceChildren(document.createTextNode(button));
    // Focus stays in the form through the send (Send is aria-disabled, not disabled), but a press
    // that came from the mouse or a screen reader may have left it on the card; Send is where the
    // next action is.
    if (!inField) this.sendEl.focus();
  }

  // Success: the popover stays as it is, Send reads "Submitted", and the fields lock. The widget
  // closes it a moment later. No issue link, because the reporter usually can't access the
  // operator's tracker.
  //
  // `screenshotDropped` covers the ways the image can go missing from an otherwise
  // successful report: "size" is the browser failing to encode it under the cap or the
  // relay refusing it as oversized; "storage" is the relay declining screenshots because of the
  // site's storage, which has nothing to do with the image's size and must not be described
  // as such; "other" is any other refusal. Either way the written feedback WAS filed, so this
  // stays a success state and only the notice changes. Saying nothing would be a small lie the
  // reporter cannot check.
  setDone(dryRun = false, screenshotDropped: false | "size" | "storage" | "other" = false): void {
    // The thumbnail stays clickable while sending, so the large view can be open here. It goes
    // first, through its own dismiss, or it would hide the notice and the disable loop below would
    // lock its close button while focus is pulled out of a modal.
    this.closeViewer?.();
    this.confirm?.el.remove();
    this.confirm = null;
    this.done = true;
    this.sending = false;
    this.sendEl.removeAttribute("aria-disabled");
    this.el.classList.remove("bs-sending");
    this.statusEl.textContent = "";
    this.sendEl.replaceChildren(document.createTextNode("Submitted"));
    for (const c of this.el.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>("input, textarea, button")) {
      if (!c.classList.contains("bs-pop-close") && !c.classList.contains("bs-pop-thumb")) c.disabled = true;
    }

    // A demo that claims delivery is a lie the visitor cannot check, so say plainly
    // that nothing left the browser. dryRun wins over the screenshot note: when nothing
    // was filed at all, what happened to the screenshot is beside the point.
    const text = dryRun
      ? "Demo only. Nothing was filed."
      : screenshotDropped === "size"
        ? "Submitted without the screenshot: it was too large to attach."
        : screenshotDropped === "storage"
          ? "Submitted without the screenshot: this site can't store more screenshots right now."
          : screenshotDropped === "other"
            ? "Submitted without the screenshot."
          : "Feedback submitted";
    // Only the plain success is hidden: the button already says it. The other notices are
    // information the button does not carry, so they are drawn.
    this.noticeEl.classList.toggle("bs-vh", text === "Feedback submitted");
    this.noticeEl.textContent = text;

    // A disabled button cannot be relied on to keep focus (some browsers drop it to <body>, which
    // is the host page), so focus goes to the popover root, which is programmatically focusable.
    this.el.tabIndex = -1;
    this.el.focus();
  }
}
