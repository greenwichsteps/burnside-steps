import { loadFraction, saveFraction, topFromFraction, fractionFromTop, clampFraction } from "./rail-position";

/**
 * The icons are built as elements, not assigned as markup. On a page enforcing Trusted Types
 * (`require-trusted-types-for 'script'`) an innerHTML assignment throws, and inside mount() that
 * means no widget, and window.BurnsideSteps never defined, so a site's own open() link throws too.
 */
const SVG_NS = "http://www.w3.org/2000/svg";
type Shape = [tag: "path" | "circle", attrs: Record<string, string>];
function icon(attrs: Record<string, string>, shapes: Shape[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", ...attrs })) svg.setAttribute(k, v);
  for (const [tag, a] of shapes) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(a)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}
const CAMERA = () => icon({ fill: "none", stroke: "currentColor", "stroke-width": "2" }, [
  ["path", { d: "M4 8h3l1.5-2h7L17 8h3v11H4z" }],
  ["circle", { cx: "12", cy: "13", r: "3.2" }],
]);
const GRIP = () => icon({ fill: "currentColor" },
  [[9, 7], [15, 7], [9, 12], [15, 12], [9, 17], [15, 17]].map(([cx, cy]): Shape => ["circle", { cx: String(cx), cy: String(cy), r: "1.3" }]));

// Visual-only hover/focus tooltip (aria-hidden — the button's aria-label carries the a11y name).
function tooltip(text: string): HTMLElement {
  const t = document.createElement("span");
  t.className = "bs-tooltip";
  t.setAttribute("aria-hidden", "true");
  t.textContent = text;
  return t;
}

export interface RailOptions {
  onScreenshot: () => void;
  projectId: string;
  /** The camera button is hovered or focused: a press is likely, so start loading. */
  onIntent?: () => void;
}

export class Rail {
  readonly el: HTMLElement;
  private projectId: string;
  /**
   * The stored fraction, held in memory: storage is read once at construction and written when
   * the visitor moves the rail. There is no resize listener on the CUSTOMER's window, since the
   * position is CSS the browser keeps right on its own. See applyStoredPosition.
   */
  private fraction: number;
  private readonly handle: HTMLElement;

  constructor(opts: RailOptions) {
    this.projectId = opts.projectId;
    this.fraction = loadFraction(opts.projectId);
    const rail = document.createElement("div");
    rail.className = "bs-rail";

    // A vertical slider, the ARIA pattern for "move this along one axis", which screen readers
    // already announce and operate. The name says what it controls rather than a gesture only a
    // pointer can make: "Drag to move" would be named for exactly the people who cannot operate it.
    const handle = document.createElement("div");
    handle.className = "bs-drag-handle";
    handle.setAttribute("role", "slider");
    handle.tabIndex = 0;
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", "Position of the feedback widget");
    handle.setAttribute("aria-valuemin", "0");
    handle.setAttribute("aria-valuemax", "100");
    handle.appendChild(GRIP());
    rail.appendChild(handle);
    this.handle = handle;
    this.describePosition();

    const shot = document.createElement("button");
    shot.type = "button";
    shot.className = "bs-primary";
    shot.setAttribute("aria-label", "Send feedback with screenshot");
    shot.appendChild(CAMERA());
    shot.appendChild(tooltip("Send feedback with screenshot"));
    // Shown on touch screens only (styles.ts), where the tooltip can't appear. Hidden from screen
    // readers: the button's name already says it.
    const caption = document.createElement("span");
    caption.className = "bs-rail-label";
    caption.setAttribute("aria-hidden", "true");
    caption.textContent = "Feedback";
    shot.appendChild(caption);
    shot.addEventListener("click", () => opts.onScreenshot());
    shot.addEventListener("pointerenter", () => opts.onIntent?.());
    shot.addEventListener("focus", () => opts.onIntent?.());
    rail.appendChild(shot);

    this.el = rail;
    this.attachDrag(handle);
    this.attachKeys(handle);
  }

  /**
   * Apply the persisted vertical position, as CSS the browser resolves rather than a pixel value
   * computed here: `top: f*100%` of the viewport, pulled back up by `f*100%` of the rail's own
   * height, which is f * (viewport - rail) -- the same shape as the stylesheet's centered default,
   * `top: 50%; translateY(-50%)`, generalized from 0.5 to f.
   *
   * Nothing is measured, because mount() calls this while the root is still display:none: a
   * measured `offsetHeight` would be 0, every restore would land f * rail-height too low (651
   * instead of 550 in an 800px viewport), and a resize while hidden would do the same. With nothing
   * measured there is nothing to measure at the wrong moment, and no resize listener is needed.
   *
   * In a viewport shorter than the rail, the rail overflows, the way the centered default does.
   */
  applyStoredPosition(): void {
    // Not clamped here: every write to `fraction` already is (loadFraction, the keys, and the
    // drag via fractionFromTop), and a clamp nothing can reach is not a guard.
    const f = this.fraction;
    this.el.style.top = `${f * 100}%`;
    this.el.style.transform = `translateY(${-f * 100}%)`;
  }

  setVisible(v: boolean): void {
    this.el.style.display = v ? "" : "none";
  }

  /**
   * What the slider reports. A vertical slider's ArrowUp RAISES the value, so aria-valuenow counts
   * up from the bottom, opposite to the stored fraction (0 = top); the text is what a screen reader
   * speaks, and says where the rail is in words rather than as that number.
   */
  private describePosition(): void {
    const f = this.fraction;
    this.handle.setAttribute("aria-valuenow", String(Math.round((1 - f) * 100)));
    this.handle.setAttribute("aria-valuetext",
      f === 0 ? "Top of the screen" : f === 1 ? "Bottom of the screen" : `${Math.round(f * 100)}% of the way down the screen`);
  }

  /** Keyboard half of the handle: the same fraction, clamping and persistence as the drag. */
  private attachKeys(handle: HTMLElement): void {
    const STEP = 0.05;
    const PAGE = 0.2;
    handle.addEventListener("keydown", (e: KeyboardEvent) => {
      const next =
        e.key === "ArrowUp" || e.key === "ArrowRight" ? this.fraction - STEP
        : e.key === "ArrowDown" || e.key === "ArrowLeft" ? this.fraction + STEP
        : e.key === "PageUp" ? this.fraction - PAGE
        : e.key === "PageDown" ? this.fraction + PAGE
        : e.key === "Home" ? 0
        : e.key === "End" ? 1
        : null;
      if (next === null) return;
      // Handled keys stop here: an arrow or Page key on the customer's page would otherwise also
      // scroll it underneath the rail. Anything else, Tab included, is left alone.
      e.preventDefault();
      this.fraction = clampFraction(next);
      this.applyStoredPosition();
      saveFraction(this.projectId, this.fraction);
      this.describePosition();
    });
  }

  private attachDrag(handle: HTMLElement): void {
    let startY = 0;
    let startTop = 0;
    const maxTop = () => Math.max(0, window.innerHeight - this.el.offsetHeight);

    const onMove = (e: PointerEvent) => {
      const next = Math.min(maxTop(), Math.max(0, startTop + (e.clientY - startY)));
      this.el.style.top = `${next}px`;
      this.el.style.transform = "none";
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      const top = parseFloat(this.el.style.top) || 0;
      // The field is the truth from here on; storage is only how it survives a reload.
      this.fraction = fractionFromTop(top, window.innerHeight, this.el.offsetHeight);
      saveFraction(this.projectId, this.fraction);
      // Back to the CSS form, so the dragged position survives resizes and hiding like any other.
      this.applyStoredPosition();
      this.describePosition();
    };

    handle.addEventListener("pointerdown", (e: PointerEvent) => {
      e.preventDefault();
      startY = e.clientY;
      // Measured here, which is safe where measuring in applyStoredPosition is not: a rail that is
      // being dragged is on screen, so offsetHeight is its real height. `style.top` is a
      // percentage between drags, so it is not a pixel starting point.
      startTop = topFromFraction(this.fraction, window.innerHeight, this.el.offsetHeight);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }
}
