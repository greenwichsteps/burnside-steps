import { apiFor, esc, mount, onSessionEnded } from "./dom";
import { renderPanel, renderIntegrations, renderScreenshots, renderProjectPage } from "./panel";
import type { PanelHost } from "./panel-host";
import type { Connection } from "./connections";
import { confirmLeave, leaveThen } from "./leave-guard";
import { projectIdProblem } from "./validate";
import { say } from "./status";
import { COPY as SIGN_IN, finishLinearSignIn, returnScreen, takeLinearReturn } from "./linear-oauth";

/**
 * The sidebar shell, shared by both hosts.
 *
 * Not a tablist: activating an item replaces the whole page, which is navigation, and a tablist
 * that navigates makes a screen reader promise a panel switch the page does not deliver. So these
 * are plain buttons in a <nav>, every one in the tab order, the current one marked
 * `aria-current="page"` (the kit's selected-state hook) and the others carrying no aria-current at
 * all. Every control is a real, named, focusable button, and focus is never dropped to <body>
 * after a navigation.
 *
 * Two focus rules, for two kinds of navigation:
 *   - from the sidebar, focus returns to the item that was activated, rebuilt by the re-render, so a
 *     keyboard user stays where they were in the sidebar;
 *   - from inside the page (a project's name, New project, Save or Delete that leaves the page),
 *     `navigate()` moves focus to the new page's title, because the control they pressed is gone
 *     and the page they landed on is the thing to announce.
 */

let usage: { used: number; max: number } | null = null;

/** What a screen shows while it loads. */
const LOADING = `<p class="ds-note" role="status">Loading…</p>`;

/** The plan box's count. Only Projects counts projects, so only it sets one. */
export function setUsage(u: { used: number; max: number } | null): void { usage = u; }

/** The plan line's count, for a first screen other than Projects. A failed read leaves no line. */
async function primeUsage(host: PanelHost): Promise<void> {
  const api = apiFor(host.apiBase);
  const [p, e] = await Promise.all([api("/projects"), api("/entitlements")]);
  if (p.status !== 200 || e.status !== 200 || !Array.isArray(p.body.projects)) return;
  setUsage({ used: p.body.projects.length, max: typeof e.body.maxProjects === "number" ? e.body.maxProjects : Infinity });
}

// The shared items are keyed by view name, the host's by element id; both resolve to one id.
const SHARED: [view: string, id: string, label: string][] = [
  ["projects", "nav-p", "Projects"],
  ["integrations", "nav-i", "Integrations"],
  ["screenshots", "nav-s", "Screenshots"],
];

const item = (id: string, label: string, current: boolean) =>
  `<button type="button" class="ds-sidenav__item" id="${id}"${current ? ` aria-current="page"` : ""}>${label}</button>`;

export function shell(host: PanelHost, active: string, inner: string): string {
  const activeId = SHARED.find(([view]) => view === active)?.[1] ?? active;
  const items = [
    ...SHARED.map(([, id, label]) => item(id, label, id === activeId)),
    ...host.tabs.map((t) => item(esc(t.id), esc(t.label), t.id === activeId)),
  ].join("");
  // Only a host with a plan to name supplies a usageLine; self-host supplies none.
  const usageHtml = usage && host.usageLine ? `<p class="ds-note" id="nav-usage">${esc(host.usageLine(usage))}</p>` : "";
  const email = host.account ? `<p class="ds-note">${esc(host.account.email)}</p>` : "";
  return `<div class="ds-app">
  <aside class="ds-app__sidebar">
    <div class="ds-app__bar">
      <button type="button" class="app-brand" id="nav-home" aria-label="Burnside Steps, Projects"><img class="app-brand__wm app-brand__wm--on-light" src="/identity/burnside/wordmark-short-light.svg" alt="" width="127" height="22"><img class="app-brand__wm app-brand__wm--on-dark" src="/identity/burnside/wordmark-short-dark.svg" alt="" width="127" height="22"></button>
      <button type="button" class="ds-btn ds-btn--secondary ds-btn--sm ds-app__menu-toggle" id="nav-menu" aria-expanded="false" aria-controls="app-menu">Menu</button>
    </div>
    <div class="ds-app__menu" id="app-menu">
      <nav class="ds-sidenav" aria-label="Dashboard">${items}</nav>
      <div class="ds-app__sidebar-foot">
        <div class="app-plan ds-stack ds-stack--tight">${usageHtml}${host.navExtra?.() ?? ""}</div>
        <div class="app-account ds-stack ds-stack--tight">${email}<button type="button" class="ds-sidenav__item" id="nav-out">Sign out</button></div>
      </div>
    </div>
  </aside>
  <main class="ds-app__main ds-stack ds-stack--loose" id="ds-panel" aria-labelledby="page-title">${inner}</main>
</div>`;
}

/**
 * The phone menu: below 720px the sidebar is one row, the brand and Menu, and the rest
 * opens under it, over the page (the kit's .ds-app__menu, shown while the sidebar has .is-open).
 * Menu says whether it's open; Esc closes it and puts focus back on Menu; choosing a screen closes
 * it, as does a press on the page under it. Above 720px Menu is hidden and the class does nothing.
 */
function setMenu(open: boolean): void {
  document.querySelector(".ds-app__sidebar")?.classList.toggle("is-open", open);
  document.getElementById("nav-menu")?.setAttribute("aria-expanded", String(open));
}

function wireMenu(): void {
  const toggle = document.getElementById("nav-menu");
  const sidebar = document.querySelector<HTMLElement>(".ds-app__sidebar");
  if (!toggle || !sidebar) return;
  toggle.onclick = () => setMenu(toggle.getAttribute("aria-expanded") !== "true");
  sidebar.onkeydown = (e) => {
    if (e.key !== "Escape" || toggle.getAttribute("aria-expanded") !== "true") return;
    setMenu(false);
    toggle.focus();
  };
  const main = document.getElementById("ds-panel");
  if (main) main.addEventListener("click", () => setMenu(false));
}

export function wireShell(host: PanelHost): void {
  wireMenu();
  const routes: [id: string, run: () => unknown][] = [
    ["nav-home", () => renderPanel(host)],
    ["nav-p", () => renderPanel(host)],
    ["nav-i", () => renderIntegrations(host)],
    // Shared rather than host-injected: both hosts have exactly this screen against exactly this
    // API. panel-host.ts routes DIVERGENCE through host.tabs, and there is none here. A relay with
    // no object storage still gets the item, and it says storage is off, which is a fact the
    // operator wants; an item's absence would not be an access control anyway.
    ["nav-s", () => renderScreenshots(host)],
    ...host.tabs.map((t): [string, () => unknown] => [t.id, () => t.render(host)]),
  ];
  for (const [id, run] of routes) {
    const el = document.getElementById(id);
    if (!el) continue;
    // Activating an item re-renders the whole shell, which destroys the control the user was
    // standing on and drops focus to <body>. Put it back on the same item in the rebuilt DOM.
    el.onclick = async () => {
      // A page holding unsaved edits asks first. Keep editing leaves everything as it was.
      if (!(await confirmLeave(el))) return;
      // A choice closes the phone menu, so "Loading…" shows on the page it opens.
      setMenu(false);
      // The screen loads before it draws, so the click would change nothing until it arrived. Show
      // where it's going at once: the item is current, and the page says it's loading.
      document.querySelectorAll(".ds-sidenav__item[aria-current]").forEach((i) => i.removeAttribute("aria-current"));
      el.setAttribute("aria-current", "page");
      const panel = document.getElementById("ds-panel");
      if (panel) panel.innerHTML = LOADING;
      await run();
      // On a phone the item is in the closed menu and can't take focus: the menu button can.
      const back = document.getElementById(id);
      back?.focus();
      if (back && document.activeElement !== back) document.getElementById("nav-menu")?.focus();
    };
  }
  // A button in a screen's text carrying a nav item's id in `data-nav` goes to that item: the
  // Integrations link on Projects, and the upgrade screen a host's upgradeHint names in the cap
  // note and the notes under locked settings.
  for (const b of document.querySelectorAll<HTMLElement>("[data-nav]")) {
    const route = routes.find(([rid]) => rid === b.dataset.nav);
    if (route) b.onclick = () => navigate(route[1]);
  }
  host.wireNavExtra?.();
  // Self-host's signOut ends the session and then reloads, so the browser's own prompt
  // would come after the logout. Ask first; signOut stays synchronous when there is nothing to ask.
  const out = document.getElementById("nav-out")!;
  out.onclick = () => leaveThen(out, () => host.signOut());
}

/**
 * The screen in the URL's hash, so a refresh or a bookmark lands back on it: "" for
 * Projects, a shared screen's view name, a host tab's `path`, or what the caller passes (a project
 * page passes "projects/<id>"). A hash rather than a path, so neither host's server has to know
 * the dashboard's routes. It replaces the current entry rather than adding one: Back leaves the
 * dashboard, and never walks back through screens past the unsaved-edits guard.
 */
function writeScreen(host: PanelHost, active: string, path?: string): void {
  const view = SHARED.find(([v, id]) => v === active || id === active)?.[0];
  const hash = path ?? (view ? (view === "projects" ? "" : view) : host.tabs.find((t) => t.id === active)?.path ?? "");
  const url = `${location.pathname}${location.search}${hash ? `#${hash}` : ""}`;
  if (url !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, "", url);
}

export function mountShell(host: PanelHost, active: string, inner: string, path?: string): void {
  mount(shell(host, active, inner));
  writeScreen(host, active, path);
  wireShell(host);
  // The tab and history name the screen, and a screen reader announces it on arrival, rather than
  // one title for every screen.
  const heading = document.getElementById("page-title")?.textContent?.trim();
  document.title = heading ? `${heading} | Burnside Steps` : "Dashboard | Burnside Steps";
}

/**
 * The first screen after sign-in: the one the URL's hash names, else Projects.
 * Unless the hash is Linear sending the browser back from a sign-in, which is finished first.
 */
export async function renderStart(host: PanelHost): Promise<void> {
  // From here on, a request that finds the session gone goes back to sign-in.
  onSessionEnded(() => location.reload());
  const back = takeLinearReturn();
  if (back) return returnFromLinear(host, back);
  let hash = "";
  try { hash = decodeURIComponent(location.hash.slice(1)); } catch { /* a malformed hash is no hash */ }
  // Only Projects counts projects, so landing anywhere else (a link to a host's tab, a refresh on
  // Integrations) would show no plan line until Projects was opened.
  if (hash && host.usageLine && !usage) await primeUsage(host);
  if (hash === "integrations") return renderIntegrations(host);
  if (hash === "screenshots") return renderScreenshots(host);
  const tab = host.tabs.find((t) => t.path === hash);
  if (hash && tab) return void (await tab.render(host));
  if (hash === "projects/new") return renderProjectPage(host, null);
  // Only the shape a project id can have (validate.ts); the project page then opens it only if the
  // project list confirms it exists.
  const project = /^projects\/(.+)$/.exec(hash)?.[1];
  if (project && projectIdProblem(project) === null) return renderProjectPage(host, project, { fromUrl: true });
  return renderPanel(host);
}

/**
 * Finish (or report) a Linear sign-in, then open the screen it started from: the one kept
 * in sessionStorage, else the one finish answers, else Integrations, and only one of the three
 * shapes. A new connection is focused (Integrations) or chosen (a project page); a failure is said
 * on that screen's sign-in region.
 */
async function returnFromLinear(host: PanelHost, back: NonNullable<ReturnType<typeof takeLinearReturn>>): Promise<void> {
  let ret: unknown;
  let connection: Connection | undefined;
  let message: string | undefined;
  if (back.kind === "code") {
    const r = await finishLinearSignIn(host, back.code, back.state);
    if (r.ok) { connection = r.connection; ret = r.ret; } else message = r.message;
  } else message = back.reason === "denied" ? SIGN_IN.declined : SIGN_IN.failed;
  const screen = returnScreen(back.stored, ret);
  if (screen === "integrations") await renderIntegrations(host, { returned: connection });
  // A new project's typed fields come back with it, after a refusal too. The project page
  // applies a draft to a new project only, and takeLinearReturn has already removed it, so it is
  // never restored anywhere else.
  else await renderProjectPage(host, screen === "projects/new" ? null : screen.slice("projects/".length), { fromUrl: screen !== "projects/new", linearConnection: connection, ...(back.draft ? { draft: back.draft } : {}) });
  if (message) {
    // On a project page, focus goes where the success path puts it, the Connection select, so the
    // sentence is heard beside the control it concerns; when the select is absent or not on show
    // (the project files elsewhere), on the region that says why.
    if (screen !== "integrations") focusFirstShown("linear-connection", "linear-signin-msg");
    // A tick after the render, so a screen reader hears the region change rather than a page of text.
    await new Promise((done) => setTimeout(done, 0));
    const region = document.getElementById("linear-signin-msg");
    if (region) say(region, "danger", message);
  } else if (connection && screen === "integrations") {
    (document.getElementById(`linear-${connection.id}-status`) ?? document.getElementById("linear-status") ?? document.getElementById("page-title"))?.focus();
  } else if (connection) {
    // A project page: focus on the select now showing the new connection, then the sentence a tick
    // later, into a region already on the page, so the focus move does not talk over it.
    (document.getElementById("linear-connection") ?? document.getElementById("page-title"))?.focus();
    await new Promise((done) => setTimeout(done, 0));
    const region = document.getElementById("linear-signin-msg");
    if (region) say(region, "success", SIGN_IN.connected(connection.viewer || connection.name || undefined));
  }
}

/** Focus the first of `ids` that takes it: one absent or hidden (display:none) does not. */
function focusFirstShown(...ids: string[]): void {
  for (const id of ids) {
    const el = document.getElementById(id);
    el?.focus();
    if (el && document.activeElement === el) return;
  }
}

/** In-page navigation: render the next screen, then put focus on its title (see the rules above). */
export async function navigate(run: () => unknown): Promise<void> {
  // Taken before the question opens, since the dialog takes focus: it is what "keep
  // editing" puts focus back on.
  if (!(await confirmLeave(document.activeElement))) return;
  await run();
  document.getElementById("page-title")?.focus();
}

/**
 * Screens load before they draw, so two clicks in a row race: the slower render would draw last,
 * over the screen the user asked for second. Each screen takes a ticket when it starts loading and
 * draws only if no screen has started since. Check before drawing anything, and return: the code
 * after a draw looks its controls up by id, and would find the newer screen's.
 */
let screenSeq = 0;
export const screenTicket = (): number => ++screenSeq;
export const isStale = (ticket: number): boolean => ticket !== screenSeq;

/**
 * A screen whose data didn't load says so, with a way to try again, instead of drawing as if there
 * were nothing (no projects, a blank form).
 */
export function renderLoadFailed(host: PanelHost, active: string, title: string, retry: () => unknown, path?: string): void {
  mountShell(host, active, `${pagehead(esc(title))}<div class="ds-stack"><p class="ds-message ds-message--danger" id="load-failed">Couldn't load this page. Check your connection, then try again.</p><div><button type="button" class="ds-btn ds-btn--secondary" id="load-retry">Try again</button></div></div>`, path);
  document.getElementById("load-retry")!.onclick = () => void navigate(retry);
}

/** The page header every in-shell screen opens with. `title` and `lede` are HTML. */
export function pagehead(title: string, lede?: string, actions?: string): string {
  return `<header class="ds-pagehead"><div><h1 class="ds-pagehead__title" id="page-title" tabindex="-1">${title}</h1>${lede ? `<p class="ds-lede">${lede}</p>` : ""}</div>${actions ? `<div class="ds-pagehead__actions">${actions}</div>` : ""}</header>`;
}
