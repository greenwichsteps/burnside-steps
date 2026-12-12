/**
 * The page side of the self-host panel's browser suite, bundled by esbuild into one IIFE and served
 * as /harness.js. It renders one screen over a host shaped like app.ts's (the same tabs, the same
 * snippet builder), against whatever the fixtures answer, and does not boot: app.ts would route
 * through the session and the wizard first. It is NOT identical to self-host's host. It also sets
 * usageLine, upgradeHint and plans, which self-host does not supply, so the plan box and the limit
 * notes stay in the layout and axe sweeps; self-host's own host is pinned in shell.spec.ts.
 *
 * `window.__render(screen)` resolves once that screen's render promise has. Interaction after the
 * render (opening a menu, typing into a field) is the suite's, done through Playwright, so it goes
 * through real hit-testing and real events.
 */
import { renderLogin, renderUnreachable } from "../../auth-screens";
import { renderSecret, renderClaim } from "../../wizard";
import { renderPanel, renderIntegrations, renderScreenshots, renderProjectPage } from "../../panel";
import { setUsage } from "../../shell";
import { say } from "../../status";
import { tabs } from "../../tabs";
import { buildSnippet } from "../../wizard-state";
import type { PanelHost } from "../../panel-host";

const host: PanelHost = {
  apiBase: "/admin/api",
  signOut: () => {},
  tabs,
  // A host with a plan supplies the plan box and the upgrade clause; self-host supplies neither.
  // The suite keeps them so their layout is driven in a real browser.
  upgradeHint: `go Pro on the <button type="button" class="ds-link linklike" data-nav="nav-b">Billing screen</button>`,
  plans: { limited: "the free plan", full: "Pro" },
  usageLine: (u) => (Number.isFinite(u.max) ? `${u.used} of ${u.max} projects` : "Unlimited projects"),
  buildSnippet: (projectId, mode, consent) => buildSnippet(location.origin, projectId, mode, consent),
};

const SCREENS: Record<string, () => unknown> = {
  // Outside the shell: nothing is called, so no session or login request is made.
  "sign in": () => renderLogin(() => {}),
  "unreachable": () => renderUnreachable(() => {}),
  // The first-run setup wizard, outside the shell. Its poll answers 404 and stays put.
  "wizard: secret": () => renderSecret(host),
  "wizard: secret, node": () => renderSecret(host, true),
  "wizard: claim": () => renderClaim(host),
  "projects": () => renderPanel(host),
  "projects-at-cap": () => renderPanel(host),
  "projects-over-cap": () => renderPanel(host),
  "projects: first run, new account": () => renderPanel(host),
  "projects: tracker missing": () => renderPanel(host),
  "projects: first run, step 3": () => renderPanel(host),
  "projects: first run, step 3, open": () => renderPanel(host).then(() => { document.querySelector<HTMLDetailsElement>("#first-run details")!.open = true; }),
  "project-new": () => renderProjectPage(host, null),
  "project-edit-linear": () => renderProjectPage(host, "marketing-site"),
  "project-edit-linear-fallback": () => renderProjectPage(host, "marketing-site"),
  "project-edit-badge-unlocked": () => renderProjectPage(host, "beta-portal"),
  "project-edit-key": () => renderProjectPage(host, "beta-portal"),
  "project-edit-invalid": () => renderProjectPage(host, "marketing-site"),
  // The page is dirty and a sidebar item has been pressed (the fixture's `after`).
  "project page: unsaved changes": () => renderProjectPage(host, "marketing-site"),
  // The connect form open under the Connection select (the fixture's `after`).
  "project page: connect another": () => renderProjectPage(host, "marketing-site"),
  "project page: tracker not connected": () => renderProjectPage(host, "docs"),
  // What a successful Create lands on: the page for the new project, Install first, and the
  // sentence the save writes into the message region (project-page.ts's save handler).
  "project-created": async () => {
    await renderProjectPage(host, "new-site", { justCreated: true });
    say(document.getElementById("created-msg")!, "success", "Project created. Add the snippet below to your site.");
  },
  "integrations: none connected": () => renderIntegrations(host),
  "integrations: linear connected": () => renderIntegrations(host),
  "integrations: env key": () => renderIntegrations(host),
  "integrations: two keys": () => renderIntegrations(host),
  "integrations: Connect Linear": () => renderIntegrations(host),
  "integrations: Connect Linear, key form open": () => renderIntegrations(host),
  "integrations: signed in and revoked": () => renderIntegrations(host),
  "project page: sign-in revoked": () => renderProjectPage(host, "signed-in-site"),
  "screenshots": () => renderScreenshots(host),
  "screenshots: empty": () => renderScreenshots(host),
};

declare global { interface Window { __render: (screen: string) => Promise<void>; __screens: string[] } }

window.__screens = Object.keys(SCREENS);
window.__render = async (screen: string) => {
  const run = SCREENS[screen];
  if (!run) throw new Error(`harness: no screen named ${screen}`);
  // Each screen is rendered directly, not through renderStart, which reads the project count for
  // the plan box when the first screen isn't Projects. So the count is set here, as renderStart would.
  if (!screen.startsWith("projects") && screen !== "sign in" && screen !== "unreachable") setUsage({ used: 2, max: 3 });
  await run();
};
