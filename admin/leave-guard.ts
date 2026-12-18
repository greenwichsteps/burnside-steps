/**
 * One place that asks before the panel throws away work.
 *
 * A page with something to lose registers a function that says whether it is holding unsaved
 * edits (`setLeaveGuard`). Everything that leaves the page in-app asks `confirmLeave` first: the
 * sidebar (shell.ts wireShell) and navigate(). Closing or reloading the tab cannot be asked in our
 * own words, so while a guard is set a `beforeunload` listener lets the browser ask in its own.
 *
 * The question is a native <dialog> opened with showModal(), so the browser contains focus in it
 * and Escape closes it. Escape and "Keep editing" are the same answer. The element is made once and
 * reused; it lives on <body>, outside #app, so a re-render never destroys it mid-question.
 */

let guard: (() => boolean) | null = null;

const dirty = (): boolean => {
  try { return !!guard?.(); } catch { return false; }
};

// While a guard is set, not only while dirty: the listener asks the guard at the moment of the
// event, so it can never be stale. Removed with the guard.
const onBeforeUnload = (e: BeforeUnloadEvent): void => {
  if (dirty()) { e.preventDefault(); e.returnValue = ""; }
};

export function setLeaveGuard(fn: (() => boolean) | null): void {
  if (guard) window.removeEventListener("beforeunload", onBeforeUnload);
  guard = fn;
  if (guard) window.addEventListener("beforeunload", onBeforeUnload);
}

let dlg: HTMLDialogElement | null = null;

function dialogEl(): HTMLDialogElement {
  if (dlg?.isConnected) return dlg;
  dlg = document.createElement("dialog");
  dlg.className = "ds-modal";
  dlg.setAttribute("aria-labelledby", "leave-title");
  dlg.setAttribute("aria-describedby", "leave-text");
  dlg.innerHTML = `<h2 id="leave-title">Leave without saving?</h2>
    <p id="leave-text">Your changes to this project haven't been saved.</p>
    <div class="ds-cluster ds-cluster--fill">
      <button type="button" class="ds-btn ds-btn--secondary" id="leave-keep" autofocus>Keep editing</button>
      <button type="button" class="ds-btn ds-btn--danger" id="leave-go">Leave without saving</button>
    </div>`;
  document.body.append(dlg);
  return dlg;
}

/** Where focus goes back to when the answer is "keep editing": the control that tried to leave,
 *  never <body>. `from` is that control; failing that, the active element, else the title. */
function returnTarget(from?: Element | null): HTMLElement | null {
  const a = from ?? document.activeElement;
  if (a instanceof HTMLElement && a !== document.body) return a;
  return document.getElementById("page-title");
}

let asking = false;

/**
 * Resolves true when the caller may carry on leaving: nothing to lose, or the operator chose to
 * leave. False when they chose to keep editing; focus is then back on `from`. Leaving clears the
 * guard, because the page that set it is going away.
 */
export async function confirmLeave(from?: Element | null): Promise<boolean> {
  if (!guard) return true;
  if (!dirty()) { setLeaveGuard(null); return true; }
  if (asking) return false;
  const back = returnTarget(from);
  const d = dialogEl();
  asking = true;
  const leave = await new Promise<boolean>((resolve) => {
    let answer = false;
    d.querySelector<HTMLElement>("#leave-keep")!.onclick = () => d.close();
    d.querySelector<HTMLElement>("#leave-go")!.onclick = () => { answer = true; d.close(); };
    d.addEventListener("close", () => resolve(answer), { once: true });
    d.showModal();
    d.querySelector<HTMLElement>("#leave-keep")!.focus();
  });
  asking = false;
  if (leave) setLeaveGuard(null);
  else back?.focus();
  return leave;
}

/**
 * `confirmLeave`, for a caller that must stay synchronous when there is nothing to ask (sign out:
 * PanelHost.signOut is not async, and a test presses it and reads the result at once). Nothing to
 * lose: `proceed` runs before this returns. Otherwise it runs only if the operator chooses to leave,
 * and by then the guard, beforeunload listener included, is gone, so a sign-out that reloads the
 * page does not ask a second time after the session has already ended.
 */
export function leaveThen(from: Element | null, proceed: () => void): void {
  if (!guard) return proceed();
  if (!dirty()) { setLeaveGuard(null); return proceed(); }
  void confirmLeave(from).then((ok) => { if (ok) proceed(); });
}
