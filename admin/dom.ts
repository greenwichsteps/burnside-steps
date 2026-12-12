/**
 * What happens when a signed-in request finds the session gone (a 401 "unauthorized": it
 * expired, or a sign-out elsewhere ended it). Armed by renderStart once someone is signed in, never
 * before, so the sign-in screens can't loop on it. A wrong password is 401 "invalid", not this.
 * Fires once; the default is a reload, which lands on sign-in.
 */
let sessionEnded: (() => void) | null = null;
export const onSessionEnded = (f: (() => void) | null): void => { sessionEnded = f; };

// This never rejects. A thrown fetch (offline, aborted, DNS) would reject, and NO caller has a
// rejection path, so a boot() that awaited it bare would leave the dashboard permanently blank: no
// message, no retry, no fall back to sign-in.
//
// `status: 0` is the sentinel for "the request never got an answer". Every caller branches on
// status, so this turns a hung page into whatever that caller does for a failure, at every call
// site at once rather than one at a time.
export const apiFor = (base: string) => async (path: string, init?: RequestInit) => {
  try {
    const r = await fetch(`${base}${path}`, { headers: { "Content-Type": "application/json" }, ...init });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401 && body?.error === "unauthorized" && sessionEnded) {
      const f = sessionEnded;
      sessionEnded = null;
      f();
    }
    return { status: r.status, body };
  } catch {
    // `body` is `any`, as r.json() gives it on an answer, so every caller reads both the same way.
    return { status: 0, body: {} as any };
  }
};

// Bound to the self-host base, for the callers and specs that use it directly.
export const api = apiFor("/admin/api");

export const app = document.getElementById("app")!;
// Every screen is the page's whole layout, so it goes in #app bare: .ds-container would cap its
// width and pad it a second time.
export const mount = (html: string): void => { app.innerHTML = html; };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/**
 * A handler that ignores presses while its request is out, so a double click or a second
 * Enter sends one request. A flag rather than `disabled`: disabling the focused button would drop
 * keyboard focus to <body>.
 */
export function oneAtATime<A extends unknown[]>(run: (...args: A) => Promise<unknown>): (...args: A) => Promise<void> {
  let busy = false;
  return async (...args: A) => {
    if (busy) return;
    busy = true;
    try { await run(...args); } finally { busy = false; }
  };
}

async function copyToClipboard(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked; ignore */ }
}

// Wires every [data-copy] button under `root`: click copies its data-copy value
// and flashes the button text to "Copied" for 1.5s. Shared by the project page's
// Install snippet and its share hint, the first run and the wizard, which can render more than one
// copy button at once.
export function wireCopyButtons(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>("[data-copy]").forEach((b) => (b.onclick = () => {
    copyToClipboard(b.dataset.copy!); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500);
  }));
}
