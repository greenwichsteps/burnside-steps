import { apiFor, esc } from "./dom";
import { errorMessage } from "./messages";
import { fail } from "./status";
import { confirmLeave, setLeaveGuard } from "./leave-guard";
import { projectIdProblem } from "./validate";
import type { PanelHost } from "./panel-host";
import type { Connection } from "./connections";

/**
 * Connect Linear by signing in, the panel's half.
 *
 * 1. Connect Linear (or Reconnect) posts `start` with the screen to come back to. The relay answers
 *    Linear's authorize URL and sets a Strict state cookie; the panel keeps the return screen in
 *    sessionStorage too and goes to the URL.
 * 2. Linear sends the browser back through the relay's callback, which redirects to the panel's
 *    root with `#linear=<code>&state=<state>`, or `#linear-error=denied` when the person declined.
 * 3. `takeLinearReturn` reads that fragment before the hash routing does (renderStart, shell.ts),
 *    clears it at once, and the panel posts `finish` on its own origin, where the Strict cookie is
 *    sent. The code and state are only ever data: read with URLSearchParams, sent as JSON, never put
 *    into HTML or a URL.
 */

export const COPY = {
  connect: "Connect Linear",
  paste: "Paste an API key instead",
  signedIn: (viewer: string) => `Signed in as ${viewer}`,
  needsReconnect: "Linear access was removed. Reconnect to keep filing.",
  reconnect: "Reconnect",
  declined: "Linear wasn't connected.",
  failed: "Couldn't connect Linear. Try again, or paste an API key instead.",
  // Said on a project page a sign-in returned to, where focus goes to the Connection select.
  connected: (who?: string) => (who ? `Connected Linear as ${who}.` : "Connected Linear."),
  // Above the two ways in, and under each.
  choose: "Choose how Burnside Steps reaches Linear.",
  connectHelp: "Sign in to Linear and approve access. Issues are filed under your name.",
  pasteHelp: "Use a personal API key from Linear instead, for example one from a shared account so issues aren't filed under your name.",
};

/** Where the return screen waits across the trip to Linear. */
const RETURN_KEY = "burnside.linear-return";
/** Where a new project's typed fields wait across the same trip. */
const DRAFT_KEY = "burnside.linear-draft";

/**
 * The screens a sign-in may return to, as the relay's `start` accepts them: Integrations, a new
 * project, or a project whose id passes the project-id rule. Nothing else is ever opened.
 */
export function isReturnScreen(v: unknown): v is string {
  if (v === "integrations" || v === "projects/new") return true;
  return typeof v === "string" && v.startsWith("projects/") && projectIdProblem(v.slice("projects/".length)) === null;
}

/** sessionStorage throws in some private modes; a sign-in then falls back to the relay's answer. */
function store(ret: string): void {
  try { sessionStorage.setItem(RETURN_KEY, ret); } catch { /* private mode: finish answers it instead */ }
}
function takeStored(key = RETURN_KEY): string | null {
  let v: string | null = null;
  try { v = sessionStorage.getItem(key); } catch { /* unreadable reads as missing */ }
  try { sessionStorage.removeItem(key); } catch { /* nothing to clear */ }
  return v;
}

/** True only when the draft was written, so the caller knows nothing will be lost. */
function storeDraft(draft: unknown): boolean {
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); return true; } catch { return false; }
}
function dropDraft(): void {
  try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* nothing to clear */ }
}
/** The draft, read once and removed whatever screen the sign-in returns to. Only an object counts. */
function takeDraft(): Record<string, unknown> | null {
  const raw = takeStored(DRAFT_KEY);
  try {
    const v: unknown = raw === null ? null : JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

/**
 * Start a sign-in. Asks first when the page holds unsaved edits, since going to Linear leaves the
 * panel. A refusal says why in `msg`, keeping focus on `control`, and goes nowhere.
 *
 * `reconnect` is the sign-in a Reconnect button stands on: the relay puts the new tokens on
 * that connection (same workspace) rather than adding one. `draft` reads a new project's form: when
 * it can be kept in sessionStorage nothing is lost by leaving, so there is no question; when it
 * cannot (private mode) the question is asked. A start the relay refuses keeps no draft,
 * and the page stays guarded.
 */
export async function startLinearSignIn(host: PanelHost, ret: string, msg: HTMLElement, control: HTMLElement, opts: { reconnect?: string; draft?: () => unknown } = {}): Promise<void> {
  const drafted = opts.draft ? storeDraft(opts.draft()) : false;
  // A draft left by a sign-in that never came back must not be restored after this one.
  if (!drafted) dropDraft();
  if (!drafted && !(await confirmLeave(control))) return;
  const sent = { return: ret, ...(opts.reconnect ? { reconnect: opts.reconnect } : {}) };
  const { status, body } = await apiFor(host.apiBase)("/integrations/linear/oauth/start", { method: "POST", body: JSON.stringify(sent) });
  const url = status === 200 && typeof body?.url === "string" ? body.url : "";
  let ok = false;
  try { ok = new URL(url).protocol === "https:"; } catch { /* not a URL */ }
  if (!ok) {
    dropDraft();
    return fail(msg, errorMessage(body?.error, status), { control });
  }
  store(isReturnScreen(body.return) ? body.return : ret);
  // The draft holds the edits, so the browser's own leave question would only be in the way.
  if (drafted) setLeaveGuard(null);
  location.assign(url);
}

/** What the fragment Linear sent the browser back with says. */
export type LinearReturn =
  | { kind: "code"; code: string; state: string; stored: string | null; draft: Record<string, unknown> | null }
  | { kind: "error"; reason: "denied" | "failed"; stored: string | null; draft: Record<string, unknown> | null };

/**
 * Reads `#linear=...` / `#linear-error=...` and clears the fragment (keeping path and query) before
 * anything renders. Null when the fragment is an ordinary screen. A code without both values is
 * a failed sign-in: nothing is posted.
 */
export function takeLinearReturn(): LinearReturn | null {
  const q = new URLSearchParams(location.hash.slice(1));
  if (!q.has("linear") && !q.has("linear-error")) return null;
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  const stored = takeStored();
  // Read and removed on every return; the caller restores it on projects/new alone.
  const draft = takeDraft();
  if (q.has("linear")) {
    const code = q.get("linear") ?? "";
    const state = q.get("state") ?? "";
    // A code without its state is never posted. It returns as a failed sign-in, not as nothing, so
    // the screen it left from comes back with its draft.
    return code && state ? { kind: "code", code, state, stored, draft } : { kind: "error", reason: "failed", stored, draft };
  }
  return { kind: "error", reason: q.get("linear-error") === "denied" ? "denied" : "failed", stored, draft };
}

/** The first of the candidates that is a return screen, else Integrations. */
export const returnScreen = (...candidates: unknown[]): string => (candidates.find(isReturnScreen) as string | undefined) ?? "integrations";

/** Post `finish`. On failure, the sentence for the relay's error code, or `COPY.failed` without one. */
export async function finishLinearSignIn(host: PanelHost, code: string, state: string): Promise<
  { ok: true; connection: Connection; ret: unknown } | { ok: false; message: string; ret?: undefined }
> {
  const { status, body } = await apiFor(host.apiBase)("/integrations/linear/oauth/finish", { method: "POST", body: JSON.stringify({ code, state }) });
  if (status === 200 && typeof body?.connection?.id === "string") return { ok: true, connection: body.connection, ret: body.return };
  return { ok: false, message: typeof body?.error === "string" ? errorMessage(body.error, status) : COPY.failed };
}

/**
 * Connect Linear, then Paste a key instead, above the key form (which `keyForm` is, hidden until
 * Paste a key instead is pressed). Ids carry the connect form's prefix.
 */
export function oauthFormHtml(prefix: string, keyForm: string): string {
  // Each way in on its own line with what it means under it, so a line is never read as
  // belonging to the other button.
  return `<p>${COPY.choose}</p>
    <div class="ds-stack ds-stack--tight"><div><button type="button" class="ds-btn ds-btn--accent" id="${prefix}linear-oauth" aria-describedby="${prefix}linear-oauth-help">${COPY.connect}</button></div><p class="ds-note" id="${prefix}linear-oauth-help">${esc(COPY.connectHelp)}</p></div>
    <div class="ds-stack ds-stack--tight"><div><button type="button" class="ds-btn ds-btn--secondary" id="${prefix}linear-paste" aria-expanded="false" aria-controls="${prefix}linear-keyform" aria-describedby="${prefix}linear-paste-help">${COPY.paste}</button></div><p class="ds-note" id="${prefix}linear-paste-help">${esc(COPY.pasteHelp)}</p></div>
    <div id="${prefix}linear-oauth-msg" role="status"></div>
    <div id="${prefix}linear-keyform" class="ds-stack" hidden>${keyForm}</div>`;
}

/** Wires what `oauthFormHtml` rendered: the sign-in, and the reveal of the key form. */
export function wireOAuthForm(host: PanelHost, prefix: string, ret: string, draft?: () => unknown): void {
  const go = document.getElementById(`${prefix}linear-oauth`);
  const paste = document.getElementById(`${prefix}linear-paste`);
  const keyForm = document.getElementById(`${prefix}linear-keyform`);
  if (!go || !paste || !keyForm) return;
  go.onclick = () => startLinearSignIn(host, ret, document.getElementById(`${prefix}linear-oauth-msg`)!, go, { draft });
  paste.onclick = () => {
    keyForm.hidden = false;
    paste.setAttribute("aria-expanded", "true");
    // With the key form open its Connect is the main button: Connect Linear steps back
    // to an outlined one, so the section never has two.
    go.classList.replace("ds-btn--accent", "ds-btn--secondary");
    document.getElementById(`${prefix}linear-token`)?.focus();
  };
}
