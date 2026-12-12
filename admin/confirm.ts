import { fail } from "./status";

/**
 * A destructive action, asked twice.
 *
 * Acting on the FIRST click and discarding the response would make a 403 and a success
 * indistinguishable: the thing either went or silently did not. The question also says what will
 * be lost.
 *
 * Two clicks: the bar is "did you mean this", not "prove it", and the consequence sentence is the
 * part that matters.
 *
 * The confirmation replaces a region in place (`within`, by default the trigger's own row). By
 * default that region holds the trigger, so the danger control can't be clicked through by muscle
 * memory: the button that was under the cursor is no longer there. A caller that passes a separate
 * `within` keeps its trigger on screen.
 *
 * Focus. Opening destroys the trigger when the region is its row, which would drop focus to
 * <body>; it goes to "Keep it", the safe choice, so a keyboard user lands inside the question
 * rather than at the top of the page. Keeping restores the region, re-arms it, and puts focus back
 * on the trigger, re-queried by id because the restored one is a new node. A trigger that cannot
 * take focus once the question is answered names the control to land on instead with `keepFocus`,
 * an element id.
 *
 * `failure` may be a function, read when the refusal arrives, for a caller whose message depends on
 * the relay's answer (Replace key).
 */
export function confirmThen(
  triggerId: string,
  opts: { consequence: string; confirmLabel: string; keepLabel?: string; failure: string | (() => string); run: () => Promise<number>; done: () => void; within?: HTMLElement; keepFocus?: string },
): void {
  const trigger = document.getElementById(triggerId);
  if (!trigger) return;
  const row = opts.within ?? trigger.parentElement!;
  const original = row.innerHTML;
  trigger.addEventListener("click", () => {
    // A trigger outside the region the question opens in (Screenshots' Delete) would stay
    // live beside "Delete it"; it's hidden while the question is open, as every other one is replaced.
    const outside = !row.contains(trigger);
    if (outside) trigger.hidden = true;
    // Its own stack, so the question is spaced from its buttons wherever it opens; buttons at their
    // own width (.app-actions), and Keep it a real button beside the red one, not loose text.
    row.innerHTML = `<div class="ds-stack"><p id="${triggerId}-consequence">${opts.consequence}</p>
      <div class="app-actions">
        <button class="ds-btn ds-btn--danger" id="${triggerId}-confirm" aria-describedby="${triggerId}-consequence">${opts.confirmLabel}</button>
        <button class="ds-btn ds-btn--secondary" id="${triggerId}-keep" aria-describedby="${triggerId}-consequence">${opts.keepLabel ?? "Keep it"}</button>
      </div>
      <div id="${triggerId}-msg" role="status"></div></div>`;
    const keep = document.getElementById(`${triggerId}-keep`)!;
    keep.onclick = () => {
      row.innerHTML = original;
      if (outside) trigger.hidden = false;
      confirmThen(triggerId, opts);
      document.getElementById(opts.keepFocus ?? triggerId)?.focus();
    };
    keep.focus();
    const go = document.getElementById(`${triggerId}-confirm`) as HTMLButtonElement;
    go.onclick = async () => {
      go.disabled = true;
      const status = await opts.run();
      if (status === 200) return opts.done();
      // The response is READ: discarding it would make a refusal look like a success.
      go.disabled = false;
      // Disabling the focused button above drops focus to <body>; a refusal names no field, so
      // focus goes back to the button that retries.
      fail(document.getElementById(`${triggerId}-msg`)!, typeof opts.failure === "function" ? opts.failure() : opts.failure, { control: go });
    };
  }, { once: true });
}
