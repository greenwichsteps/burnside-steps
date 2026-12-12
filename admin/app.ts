import { api } from "./dom";
import { renderLogin, renderUnreachable } from "./auth-screens";
import { renderStart } from "./panel";
import { renderSecret, renderClaim } from "./wizard";
import { resolveStep, buildSnippet } from "./wizard-state";
import type { PanelHost } from "./panel-host";
import { tabs } from "./tabs";
import { signOut } from "./sign-out";

// The admin follows the OS's light or dark setting. The kit's dark theme keys off
// data-theme rather than a media query, so linking dark.css alone does nothing. Not the kit's
// initTheme: it reads localStorage unguarded, which throws in Safari with all cookies blocked and
// would stop the panel from booting. Guarded too: without matchMedia it stays light.
const dark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
const applyTheme = () => document.documentElement.setAttribute("data-theme", dark?.matches ? "dark" : "light");
applyTheme();
dark?.addEventListener("change", applyTheme);

// Sign-out POSTs to the same "/admin/api" base as the `api` imported above, and reloads only once
// the session is gone (sign-out.ts). The relay supplies no extra tab and no plan line.
const host: PanelHost = {
  apiBase: "/admin/api",
  signOut: () => void signOut(document.getElementById("nav-out")),
  tabs,
  buildSnippet: (projectId, mode, consent) => buildSnippet(location.origin, projectId, mode, consent),
};

async function boot(): Promise<void> {
  /**
   * `status: 0` is apiFor's sentinel for "the request never got an answer": offline, DNS,
   * aborted. It is checked before `body` is read.
   *
   * Reading `body` alone would mislead rather than merely fail. An empty body makes resolveStep see
   * `setup: false` and return "secret", so an operator whose connection dropped would be shown the
   * FIRST-RUN wizard and told to run `wrangler secret put ADMIN_SETUP_TOKEN` against a relay that
   * is already set up. That is confidently wrong, and doing what it says rotates a working
   * deployment's token for nothing.
   */
  const { status, body: s } = await api("/session");
  if (status === 0) return renderUnreachable(() => boot());
  // An error answer isn't "not set up": read as one, it would send a working relay's operator to
  // the first-run steps, telling them to rotate a setup token for nothing.
  if (status >= 500) return renderUnreachable(() => boot(), true);
  const step = resolveStep({ setupReady: !!s.setupReady, setup: !!s.setup, authed: !!s.authed });
  if (step === "secret") return renderSecret(host, s.runtime === "node");
  if (step === "claim") return renderClaim(host, s.runtime === "node");
  // Signing in replaces the screen outside navigate(), so the new page's title takes focus here.
  if (step === "login") return renderLogin(() => void boot().then(() => document.getElementById("page-title")?.focus()));
  // Signed in. The first run (tracker, project, snippet) is the Projects page's business.
  // The screen the URL names, so a refresh lands where it was.
  renderStart(host);
}

boot();
