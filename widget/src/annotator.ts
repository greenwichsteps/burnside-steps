import { clamp01, normalizePin, type Pin } from "./geometry";

export interface AnnotatorOptions {
  canvas: HTMLCanvasElement;
  onPin: (pin: Pin) => void;
  onCancel: () => void;
}

// Arrow-key steps. 2% is fine enough to land on a control and coarse enough that crossing the
// screen is not fifty presses; Shift gives the coarse stride for getting across quickly.
const STEP = 0.02;
const STEP_COARSE = 0.1;
// Kept to three decimals so repeated additions do not drift into 0.5199999999999999.
const round = (n: number) => Math.round(n * 1000) / 1000;

export class Annotator {
  readonly el: HTMLElement;
  pinEl: HTMLElement | null = null;
  private surface: HTMLElement;
  private live: HTMLElement;
  private chip: HTMLElement;
  /** Set once the form opens: the pin is where the report says, so it no longer moves. */
  private locked = false;
  // Held as percentages rather than derived from a rect on each keypress: the rect is only
  // meaningful for pointer events, and the center default is where Enter-with-no-arrows places
  // the pin.
  private pin: Pin = { xPct: 0.5, yPct: 0.5 };
  private onPin: (pin: Pin) => void;

  constructor(opts: AnnotatorOptions) {
    this.onPin = opts.onPin;
    const el = document.createElement("div");
    el.className = "bs-annotator";

    const surface = document.createElement("div");
    surface.className = "bs-surface";
    surface.style.position = "absolute";
    surface.style.inset = "0";
    // Keyboard-accessible: placing a pin is the only path to the feedback popover, so the
    // surface must be focusable and operable without a pointer.
    surface.setAttribute("tabindex", "0");
    surface.setAttribute("role", "button");
    surface.setAttribute("aria-label", "Place the feedback pin. Click, or use the arrow keys to aim and Enter to place it. Hold Shift for larger steps.");

    // Position is this control's entire output and it is otherwise conveyed only by a dot on a
    // picture. role="status" and nothing else: its implicit live value is already polite, and an
    // explicit aria-live would override rather than reinforce it.
    const live = document.createElement("div");
    live.className = "bs-pin-live";
    live.setAttribute("role", "status");

    opts.canvas.classList.add("bs-frozen");
    surface.appendChild(opts.canvas);

    const frame = document.createElement("div");
    frame.className = "bs-frame";
    const chip = document.createElement("div");
    chip.className = "bs-chip";
    const prompt = document.createElement("span");
    prompt.textContent = "Click where the issue is";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "bs-cancel";
    cancel.textContent = "✕";
    // "✕" is the whole visible label, and it is the whole accessible name too unless one is
    // given: screen readers announce it as "multiplication x", or as nothing. The popover's own
    // close button carries a name for the same reason. Named for what it leaves rather than for
    // the glyph, because the reporter is mid-task and "close" alone does not say what happens to
    // the screenshot.
    cancel.setAttribute("aria-label", "Cancel this report");
    cancel.addEventListener("click", () => opts.onCancel());
    // The ✕ rides in the prompt's pill rather than in the top-right corner, where it would sit on
    // the page's own controls (an "About" link, a menu) and make that corner impossible to pin.
    chip.append(prompt, cancel);

    surface.addEventListener("click", (e) => {
      if (this.locked) return;
      const rect = surface.getBoundingClientRect();
      // Also seeds the keyboard position, so arrows adjust a clicked pin instead of jumping back
      // to the center. The two input methods drive one pin, not two.
      this.pin = normalizePin(e.clientX, e.clientY, rect);
      this.showPinAt(this.pin);
      opts.onPin(this.pin);
    });

    surface.addEventListener("keydown", (e) => {
      if (this.locked) return;
      const step = e.shiftKey ? STEP_COARSE : STEP;
      const move = (dx: number, dy: number) => {
        e.preventDefault();
        this.pin = { xPct: round(clamp01(this.pin.xPct + dx)), yPct: round(clamp01(this.pin.yPct + dy)) };
        this.showPinAt(this.pin);
        // Announced on every move, not only on commit: aiming is the part that needs feedback.
        this.live.textContent = `Pin at ${Math.round(this.pin.xPct * 100)}% across, ${Math.round(this.pin.yPct * 100)}% down`;
      };
      switch (e.key) {
        case "ArrowLeft": return move(-step, 0);
        case "ArrowRight": return move(step, 0);
        case "ArrowUp": return move(0, -step);
        case "ArrowDown": return move(0, step);
        // Placing is a separate, deliberate step. Committing on the first arrow would open the
        // popover before the pin had been aimed, and there is no way back to adjust it.
        case "Enter":
        case " ":
          e.preventDefault();
          this.showPinAt(this.pin);
          opts.onPin(this.pin);
      }
      // Every other key is left alone, so typing still reaches whatever wants it.
    });

    el.append(surface, frame, chip, live);
    this.el = el;
    this.surface = surface;
    this.live = live;
    this.chip = chip;
  }

  /**
   * Called once the form is open for this pin. The pin no longer moves: a click on the screenshot
   * (a natural "click outside to dismiss") would move it while the form's preview kept the old one,
   * so the visitor would check one image and send another. The prompt goes, since there is nothing
   * left to click. The surface leaves the Tab order, and so does this ✕, since the form has its
   * own: otherwise Tab passes through both on its way round the form.
   */
  lock(): void {
    this.locked = true;
    // The ✕ goes with it: it is inside the pill, and the form has its own.
    this.chip.remove();
    this.surface.tabIndex = -1;
    this.surface.removeAttribute("role");
    this.surface.removeAttribute("aria-label");
    this.surface.style.cursor = "default";
  }

  /** The surface is the dialog's first control and where a keyboard user has to start. Being
   *  focusable is not enough: something has to focus it. */
  focus(): void { this.surface.focus(); }

  /** Places the pin without a click: a quoted selection already says where it is. */
  place(pin: Pin): void {
    this.pin = pin;
    this.showPinAt(pin);
    this.onPin(pin);
  }

  private showPinAt(pin: Pin): void {
    if (!this.pinEl) {
      this.pinEl = document.createElement("div");
      this.pinEl.className = "bs-pin";
      this.surface.appendChild(this.pinEl);
    }
    this.pinEl.style.left = `${pin.xPct * 100}%`;
    this.pinEl.style.top = `${pin.yPct * 100}%`;
  }
}
