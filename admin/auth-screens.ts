import { api, mount, oneAtATime } from "./dom";
import { errorMessage } from "./messages";
import { fail } from "./status";

/**
 * The sign-in and could-not-reach screens' layout: the mark in a page-level header, top left, and
 * the column (title, intro, card) in `main`, centered.
 *
 * The mark is an image and not a link, and there is no footer: an operator looking at a relay they
 * run already knows whose site it is, and sending them to burnsidesteps.com from it points the
 * wrong way.
 *
 * Mounted bare in #app, not inside a page-width .ds-container, which would put the "top left" mark
 * a hundred pixels in from the corner on a wide screen and pad the box a second time on a phone.
 */
function authShell(inner: string): string {
  return `<div class="ds-auth">
    <header class="auth__header"><img class="ds-auth__mark ds-only-light" src="/identity/burnside/wordmark-short-light.svg" alt="Burnside Steps" width="150" height="26"><img class="ds-auth__mark ds-only-dark" src="/identity/burnside/wordmark-short-dark.svg" alt="Burnside Steps" width="150" height="26"></header>
    <main class="ds-auth__box ds-stack">${inner}</main>
  </div>`;
}

/**
 * Where a locked-out operator is sent. There is no self-service reset, deliberately: one password
 * gates a panel with no account system behind it, so the way back is through the relay's own
 * storage, which only whoever runs it can reach. The page holds both procedures, for Workers and
 * for Node.
 */
const RESET_DOCS = "https://docs.burnsidesteps.com/maintenance#resetting-the-admin-password";

/** `onSignedIn` is boot, which this module cannot import: boot imports this one. */
export function renderLogin(onSignedIn: () => void): void {
  document.title = "Sign in | Burnside Steps"; // the way every in-dashboard screen names itself
  mount(authShell(`<h1 class="ds-h1">Sign in</h1>
    <p class="ds-lede">Sign in to manage this relay's projects and integrations.</p>
    <div class="ds-card ds-stack"><div><label class="ds-label" for="pw">Admin password</label><input class="ds-input" id="pw" type="password" autocomplete="current-password"></div>
     <div id="msg" role="status"></div><div class="ds-cluster ds-cluster--between"><button id="go" class="ds-btn ds-btn--accent">Sign in</button><a class="ds-link auth__forgot" href="${RESET_DOCS}">Forgot your password?</a></div></div>`));
  const submit = oneAtATime(async () => {
    const pw = (document.getElementById("pw") as HTMLInputElement).value;
    const { status, body } = await api("/login", { method: "POST", body: JSON.stringify({ password: pw }) });
    if (status === 200) return onSignedIn();
    /**
     * Announcing the failure is not the same as leaving the operator able to act on it. Left on
     * `<body>`, focus would make a keyboard user tab down through the whole document to reach the
     * field they had just been told was wrong, on the first screen of the product, where the
     * recovery is always this one field.
     *
     * The field rather than the message: `#msg` is a live region, so it announces on its own, and
     * moving focus onto it would make some screen readers read it twice. The widget does the same:
     * an empty title writes to a live region AND focuses the title input.
     *
     * This screen has one field and Enter submits from it, so every failure lands there. The rule
     * for the other sinks, including the ones with no field, lives in admin/status.ts.
     */
    fail(document.getElementById("msg")!, errorMessage(body.error, status), { field: document.getElementById("pw") });
  });
  document.getElementById("go")!.onclick = () => void submit();
  (document.getElementById("pw") as HTMLInputElement).onkeydown = (e) => { if (e.key === "Enter") void submit(); };
}

/**
 * Not the first-run wizard: a relay that doesn't answer may still be a working deployment.
 * `failed`: the relay answered with an error rather than not at all.
 */
export function renderUnreachable(retry: () => unknown, failed = false): void {
  const head = failed
    ? `<h1 class="ds-h1">Something went wrong on the relay</h1>
    <p class="ds-lede">The relay couldn't answer just now. Nothing has been changed. Try again in a moment.</p>`
    : `<h1 class="ds-h1">Couldn't reach the relay</h1>
    <p class="ds-lede">This page didn't get an answer from the relay. That's usually a dropped connection. Nothing has been changed.</p>`;
  mount(authShell(`${head}
    <div class="ds-card"><button id="retry" class="ds-btn ds-btn--accent">Try again</button></div>`));
  // A retry that is still unreachable re-renders this screen, destroying the pressed
  // button, so focus goes to its replacement. A retry that succeeds leaves no #retry to focus.
  document.getElementById("retry")!.onclick = async () => { await retry(); document.getElementById("retry")?.focus(); };
}
