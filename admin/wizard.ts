import { api, app, esc, oneAtATime, wireCopyButtons } from "./dom";
import { errorMessage } from "./messages";
import { FIELDS, fail } from "./status";
import { navigate, renderStart } from "./shell";
import type { PanelHost } from "./panel-host";

const STEPS: { key: string; label: string }[] = [
  { key: "secret", label: "Set the secret" },
  { key: "claim", label: "Set your password" },
];

let poll: ReturnType<typeof setTimeout> | undefined;
let onVisibility: (() => void) | undefined;
let onFocus: (() => void) | undefined;
function stopPolling() {
  if (poll) { clearTimeout(poll); poll = undefined; }
  // The listeners go too, or navigating away leaves something behind that can restart the
  // timer on the next tab switch, on a screen that is no longer rendered.
  if (onVisibility) { document.removeEventListener("visibilitychange", onVisibility); onVisibility = undefined; }
  if (onFocus) { window.removeEventListener("focus", onFocus); onFocus = undefined; }
}

/**
 * Backoff. The first gap is 3s, each one after that is 1.5x the last, and none is longer than 30s.
 * A VISIBLE tab left on this screen (a second monitor, a window beside the terminal) is the case
 * pausing-while-hidden cannot reach: without backoff it would poll every 3s, forever. At the
 * ceiling that is 120 requests an hour rather than 1,200, reached after about a minute and a half.
 *
 * Backoff alone would make the screen slower to notice exactly when it matters, so coming back
 * resets it: becoming visible, or the window regaining focus, checks at once and starts again from
 * 3s. Focus is the half that covers a terminal beside the browser, where the tab never goes hidden
 * and the visibility event never fires, but clicking back into the page does.
 */
const POLL_FIRST_MS = 3_000;
const POLL_GROWTH = 1.5;
const POLL_CEILING_MS = 30_000;

/**
 * Polls only while the tab is being looked at.
 *
 * The screen this serves shows two commands to run in a terminal and says "Watching for the
 * secret...", so the tab being hidden is not an edge case, it is the expected state for most of
 * the wait. Polling it then cannot tell the operator anything, and `stopPolling` fires only on
 * navigation or success, so an INCOMPLETE setup left open would issue about 1,200 requests an hour
 * indefinitely, each one a Worker invocation plus an uncached KV read through getCredentials.
 *
 * Becoming visible checks IMMEDIATELY rather than waiting out the interval, because coming back
 * from the terminal is exactly the moment a fresh answer is worth having.
 *
 * NOT capped: stopping after N attempts would need the screen to say it has stopped. The backoff
 * above bounds the rate instead, and "Check now" is the manual escape.
 */
function startPolling(check: () => void) {
  stopPolling();
  let delay = POLL_FIRST_MS;
  let lastCheck = -Infinity;
  const run = () => { lastCheck = Date.now(); check(); };
  const schedule = () => {
    poll = setTimeout(() => {
      poll = undefined;
      run();
      delay = Math.min(delay * POLL_GROWTH, POLL_CEILING_MS);
      schedule();
    }, delay);
  };
  const pause = () => { if (poll) { clearTimeout(poll); poll = undefined; } };
  // Switching back to the tab can fire both events. The second still resets the backoff, but does
  // not send a second request in the same moment.
  const comeBack = () => {
    pause();
    delay = POLL_FIRST_MS;
    if (Date.now() - lastCheck >= POLL_FIRST_MS) run();
    schedule();
  };
  onVisibility = () => { if (document.visibilityState === "hidden") pause(); else comeBack(); };
  onFocus = () => { if (document.visibilityState !== "hidden") comeBack(); };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onFocus);
  if (document.visibilityState !== "hidden") schedule();
}

function railShell(active: string, bodyHtml: string): string {
  const ai = STEPS.findIndex((s) => s.key === active);
  const rail = STEPS.map((s, i) => {
    const state = i < ai ? "done" : i === ai ? "active" : "soon";
    const dot = state === "done" ? "✓" : String(i + 1);
    return `<div class="rk ${state}"><span class="dot ${state}">${dot}</span><span class="lbl">${esc(s.label)}</span></div>`;
  }).join("");
  // `<header>` and `<main>` rather than two more divs: with its content outside any landmark, a
  // screen-reader user landing on the first-run setup flow would have no way to skip to it and no
  // structure to move through. Both selectors here and in the kit are class-based, so the tags
  // carry no layout.
  return `<div class="mk"><header class="brandbar"><img class="wm ds-only-light" src="/identity/burnside/wordmark-short-light.svg" alt="Burnside Steps"><img class="wm ds-only-dark" src="/identity/burnside/wordmark-short-dark.svg" alt="Burnside Steps"><span class="tag">First-run setup</span></header>
    <main class="ds-shell"><div class="ds-shell__side rail">${rail}</div><div class="ds-shell__main">${bodyHtml}</div></main></div>`;
}

/**
 * Step 2 differs by where the relay runs: Wrangler stores a Cloudflare Worker's secret, and
 * a Node relay reads it from its environment when it starts, which the docs fill from a .env file
 * (Compose's env_file, or `set -a; . ./.env` without Docker). The commands are the ones
 * docs/self-host-cloudflare.mdx gives: Wrangler runs through pnpm from the repository root, the
 * folder a Cloudflare relay is deployed from.
 */
const SAVE_SECRET = {
  cloudflare: { cmd: "pnpm --dir relay exec wrangler secret put ADMIN_SETUP_TOKEN", prompt: true,
    note: "Paste the value when Wrangler, Cloudflare's command-line tool, asks for it. Setup stays locked until the secret exists." },
  node: { cmd: "ADMIN_SETUP_TOKEN=<the value from step 1>", prompt: false,
    note: "Add this line to the relay's .env file, with the value from step 1, then restart the relay. With Docker, run docker compose up -d. Setup stays locked until the relay has the value." },
};

export function renderSecret(host: PanelHost, node = false): void {
  stopPolling();
  const gen = "openssl rand -hex 32";
  const save = SAVE_SECRET[node ? "node" : "cloudflare"];
  const put = save.cmd;
  app.innerHTML = railShell("secret", `
    <h1 class="stitle">Set the setup secret</h1>
    <p class="ssub">Burnside Steps needs a secret that only you know before anyone can set up this panel. ${node ? "Do these two steps on the machine that runs the relay" : "Run these two commands in a terminal, in the folder you deployed from"}, then come back. This page notices when it's done.</p>
    <div class="cmdstep"><div class="cmdlbl"><span class="n">1</span>Generate a strong value <span class="rec">recommended</span></div>
      <div class="ds-code"><button class="ds-btn ds-btn--sm ds-code__copy" data-copy="${esc(gen)}">Copy</button><code class="ln"><span class="pr">$ </span>${esc(gen)}</code></div>
      <p class="cmdnote">Copy the output. You'll paste it below and again on the next screen.</p></div>
    <div class="cmdstep"><div class="cmdlbl"><span class="n">2</span>Save it as the setup secret</div>
      <div class="ds-code"><button class="ds-btn ds-btn--sm ds-code__copy" data-copy="${esc(put)}">Copy</button><code class="ln">${save.prompt ? `<span class="pr">$ </span>` : ""}${esc(put)}</code></div>
      <p class="cmdnote">${esc(save.note)}</p></div>
    <div class="status"><span class="pulse"></span><span class="w">Watching for the secret…</span><button class="ds-link" id="checknow">Check now</button></div>
    <p class="ds-note" id="check-msg" role="status"></p>`);
  wireCopyButtons(app);
  // An answer that arrives after the claim step is showing is ignored: a second check in flight
  // would otherwise redraw the claim step and empty what had been typed.
  const check = async () => {
    const { body } = await api("/session");
    if (!document.getElementById("checknow")) return;
    if (!body.setupReady) return false;
    stopPolling();
    renderClaim(host, node);
    // The secret step is gone, and focus with it: the claim step's first field takes it.
    document.getElementById("setupToken")?.focus();
    return true;
  };
  // Pressed by hand, it says when there's nothing yet.
  document.getElementById("checknow")!.onclick = async () => {
    const msg = document.getElementById("check-msg");
    if ((await check()) === false && msg?.isConnected) msg.textContent = "The secret isn't set yet. Run the two commands above, then check again.";
  };
  startPolling(check);
}

export function renderClaim(host: PanelHost, node = false): void {
  stopPolling();
  app.innerHTML = railShell("claim", `
    <h1 class="stitle">Set your password</h1>
    <p class="ssub">Enter the setup secret you just saved, then choose the password you'll use to sign in here. This proves you're the one who deployed this relay.</p>
    <label class="ds-label" for="setupToken">Setup token</label><input class="ds-input" id="setupToken" type="password" autocomplete="off" aria-describedby="setupToken-help"><p class="ds-note" id="setupToken-help">The value you saved as ADMIN_SETUP_TOKEN.</p>
    <label class="ds-label" for="pw">Password</label><input class="ds-input" id="pw" type="password" autocomplete="new-password" aria-describedby="pw-help"><p class="ds-note" id="pw-help">You'll sign in to this page with it from now on. At least 8 characters.</p>
    <div id="msg" role="status"></div>
    <div class="ds-cluster btnrow"><button id="go" class="ds-btn ds-btn--accent">Save and continue</button></div>`);
  document.getElementById("go")!.onclick = oneAtATime(async () => {
    const setupToken = (document.getElementById("setupToken") as HTMLInputElement).value;
    const pw = (document.getElementById("pw") as HTMLInputElement).value;
    const { status, body } = await api("/setup", { method: "POST", body: JSON.stringify({ setupToken, password: pw }) });
    // navigate() focuses the page title after the render, which would otherwise drop focus to
    // <body>. renderStart rather than renderPanel: it arms the session-ended handler.
    if (status === 200) return navigate(() => renderStart(host));
    if (status === 403 && /disabled/i.test(String(body.error || ""))) return renderSecret(host, node);
    const msg = document.getElementById("msg");
    if (msg) fail(msg, errorMessage(body.error, status), { token: body.error, fields: FIELDS.claim, control: document.getElementById("go") });
  });
}
