/**
 * The scenarios the panel's browser suite renders, one per screen: what the relay's admin API
 * answers, and what an operator does after the render. The screen names are the harness's; the
 * suite checks the two lists agree, so a screen added to one cannot go unrendered.
 */
import type { Page } from "playwright-core";

export type Reply = { status: number; body: unknown };
export type Fixtures = (path: string, method: string) => Reply;
/**
 * `ready` is the state the scenario is named for, waited on after the render and `after`. A screen
 * that never reaches it fails its case: without this, a fixture or API shape that drifted would
 * render a plainer screen (no teams, no key, no cap sentence) and every check would pass on it.
 */
export type Screen = { fixtures: Fixtures; after?: (page: Page) => Promise<void>; ready: (page: Page) => Promise<void> };

/** How long a screen has to reach its state. Every fixture answers at once, so this is generous. */
const READY_MS = 5_000;
/**
 * Builders for `ready`: each waits for one thing on the page and throws, naming it, if it never
 * comes.
 */
export const until = {
  /** The first element matching `sel` is visible, and contains `text` when given. */
  visible: (sel: string, text?: string) => async (page: Page) => {
    const loc = text === undefined ? page.locator(sel) : page.locator(sel).filter({ hasText: text });
    await loc.first().waitFor({ state: "visible", timeout: READY_MS }).catch(() => { throw new Error(`never showed ${sel}${text === undefined ? "" : ` containing "${text}"`}`); });
  },
  /**
   * An element matching `sel` is in the page, shown or not, and contains `text`: for an item in the
   * closed phone menu.
   */
  present: (sel: string, text: string) => async (page: Page) => {
    await page.waitForFunction(([s, t]) => [...document.querySelectorAll(s as string)].some((e) => (e.textContent ?? "").includes(t as string)), [sel, text] as const, { timeout: READY_MS })
      .catch(() => { throw new Error(`never had ${sel} containing "${text}"`); });
  },
  /** Exactly `n` elements match `sel`. */
  count: (sel: string, n: number) => async (page: Page) => {
    await page.waitForFunction(([s, k]) => document.querySelectorAll(s as string).length === k, [sel, n] as const, { timeout: READY_MS })
      .catch(async () => { throw new Error(`expected ${n} of ${sel}, found ${await page.locator(sel).count()}`); });
  },
  /** The input matching `sel` holds `value`. */
  value: (sel: string, value: string) => async (page: Page) => {
    await page.waitForFunction(([s, v]) => (document.querySelector(s) as HTMLInputElement | null)?.value === v, [sel, value] as const, { timeout: READY_MS })
      .catch(() => { throw new Error(`${sel} never held "${value}"`); });
  },
  all: (...steps: ((page: Page) => Promise<void>)[]) => async (page: Page) => { for (const step of steps) await step(page); },
};

/** Exactly 80 characters: a long address is what a list row and a site-address row must wrap. */
const LONG_ORIGIN = "https://feedback-collection.staging.customer-portal.acme-corporation-ltd.example";
if (LONG_ORIGIN.length !== 80) throw new Error(`LONG_ORIGIN is ${LONG_ORIGIN.length} characters, not 80`);

const TEAMS = {
  teams: [
    { id: "team-eng", name: "Engineering", key: "ENG", projects: [{ id: "proj-web", name: "Website" }, { id: "proj-app", name: "Mobile app" }] },
    { id: "team-des", name: "Design", key: "DES", projects: [] },
  ],
  truncated: false,
};

/** A fixed date more than 30 days before any run, so the label is the same on every day it runs. */
const FIRST_FEEDBACK = Date.UTC(2026, 0, 5, 12);
const LINEAR_PROJECT = {
  id: "marketing-site", name: "Marketing site", lastFeedbackAt: FIRST_FEEDBACK, origins: ["https://www.example.com"], mode: "on",
  destination: { kind: "linear", teamId: "team-eng", projectId: "proj-web" },
  tags: [{ id: "bug", name: "Bug", color: "#d1242f" }, { id: "idea", name: "Idea", color: "#8250df" }, { id: "other", name: "Other", color: "#888888" }],
};
const GITHUB_PROJECT = {
  id: "docs", name: "Documentation portal", origins: [LONG_ORIGIN, "https://docs.example.com", "https://staging.docs.example.com"], mode: "query",
  destination: { kind: "github", owner: "acme", repo: "docs", labels: ["feedback"], assignees: [] },
  tags: [{ id: "bug", name: "Bug" }],
};
const KEY_PROJECT = {
  id: "beta-portal", name: "Beta portal", origins: ["https://beta.example.com"], mode: "on",
  accessKey: "k3y-0123456789abcdef-xyz", keyParam: "preview",
  destination: { kind: "linear", teamId: "team-eng" },
  tags: [
    { id: "bug", name: "Bug", color: "#d1242f" }, { id: "idea", name: "Idea", color: "#8250df" },
    { id: "copy", name: "Copy", color: "#1a7f37" }, { id: "layout", name: "Layout", color: "#0969da" },
    { id: "other", name: "Other", color: "#888888" },
  ],
  theme: { accent: "#0969da" },
};
const NEW_PROJECT = {
  id: "new-site", name: "New site", origins: ["https://new.example.com"], mode: "on",
  destination: { kind: "linear", teamId: "team-eng" }, tags: [{ id: "bug", name: "Bug" }, { id: "idea", name: "Idea" }, { id: "other", name: "Other" }],
};

const extra = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: `site-${i + 1}`, name: `Site ${i + 1}`, origins: [`https://site${i + 1}.example.com`], destination: { kind: "gitlab", projectId: `acme/site-${i + 1}` },
}));

/** GET /integrations as the relay answers it: each tracker's list of connections. */
type Key = { id: string; kind?: "oauth" | "key"; needsReconnect?: boolean; name?: string; last4: string; addedAt?: number; viewer?: string; fromEnv?: boolean; envFallback?: boolean; projects: string[] };
const keys = (o: Partial<Record<"linear" | "github" | "gitlab", Key[]>> = {}) => ({ linear: { connections: o.linear ?? [] }, github: { connections: o.github ?? [] }, gitlab: { connections: o.gitlab ?? [] } });
/** The same, from a relay with a Linear app configured, so Connect Linear is offered. */
const withSignIn = (o: Parameters<typeof keys>[0] = {}) => ({ ...keys(o), linearOAuth: true });
/** A Linear sign-in, and one whose access Linear has since revoked. */
const SIGNED_IN: Key = { id: "oooooooooo", kind: "oauth", name: "Acme workspace", last4: "zz99", viewer: "Jane Doe", addedAt: 1_795_000_000_000, projects: ["signed-in-site"] };
const REVOKED: Key = { id: "rrrrrrrrrr", kind: "oauth", needsReconnect: true, name: "Client workspace with a long name", last4: "yy88", viewer: "Someone With A Rather Long Name", addedAt: 1_795_000_000_000, projects: [] };
/** A project filing through the revoked sign-in. */
const REVOKED_PROJECT = { ...NEW_PROJECT, id: "signed-in-site", name: "Signed-in site", destination: { kind: "linear", teamId: "team-eng", connection: REVOKED.id } };
const NONE = keys();

/**
 * A tracker is connected unless a scenario says otherwise, so a list of projects is not also a
 * first run.
 */
const CONNECTED = keys({ linear: [{ id: "default", last4: "a1b2", projects: [] }] });

/**
 * One relay admin API, varied by the scenario's data. Unknown paths are a 404 the screen must
 * survive. Its plan is capped at 3 projects with theming and badge removal off unless a scenario
 * turns them on, so the cap and the locked controls are laid out; a self-hosted relay answers an
 * uncapped plan with both allowed.
 */
function api(o: { projects: unknown[]; theming?: boolean; teams?: Reply; integrations?: unknown; shots?: unknown; removeBranding?: boolean }): Fixtures {
  return (path) => {
    const p = path.split("?")[0]!;
    if (p === "/admin/api/projects") return { status: 200, body: { projects: o.projects } };
    if (p === "/admin/api/entitlements") return { status: 200, body: { maxProjects: 3, theming: o.theming ?? false, removeBranding: o.removeBranding ?? false } };
    if (p === "/admin/api/integrations/linear/default/teams") return o.teams ?? { status: 200, body: TEAMS };
    if (p === "/admin/api/integrations") return { status: 200, body: o.integrations ?? (o.projects.length ? CONNECTED : NONE) };
    if (p === "/admin/api/onboarding") return { status: 200, body: { linearConfigured: false, projectCount: o.projects.length, importAvailable: false } };
    if (p === "/admin/api/shots") return { status: 200, body: o.shots ?? { shots: [], truncated: false } };
    return { status: 404, body: { error: "not found" } };
  };
}

const two = api({ projects: [LINEAR_PROJECT, GITHUB_PROJECT] });

/** Screens that make no request: whatever is asked, nothing answers. */
const silent: Fixtures = () => ({ status: 404, body: { error: "not found" } });

export const SCREENS: Record<string, Screen> = {
  // The two screens outside the shell. `ready` is the whole screen: title, intro, the control it
  // exists for.
  "sign in": { fixtures: silent, ready: until.all(until.visible(".ds-auth > main h1", "Sign in"), until.visible(".ds-auth > main .ds-lede", "Sign in to manage this relay"), until.visible(".ds-auth > header img[alt='Burnside Steps']:visible"), until.visible("#pw"), until.visible("#go", "Sign in"), until.visible(".auth__forgot", "Forgot your password?"), until.count("a[href^='https://burnsidesteps.com']", 0)) },
  "unreachable": { fixtures: silent, ready: until.all(until.visible(".ds-auth > main h1", "Couldn't reach the relay"), until.visible(".ds-auth > main .ds-lede", "This page didn't get an answer from the relay"), until.visible("#retry", "Try again"), until.count(".ds-auth a", 0)) },
  // The setup wizard's two screens; on a phone the secret step is the one at risk of being cut off.
  "wizard: secret": { fixtures: silent, ready: until.all(until.visible(".stitle", "Set the setup secret"), until.count(".cmdstep .ds-code__copy", 2)) },
  "wizard: secret, node": { fixtures: silent, ready: until.all(until.visible(".stitle", "Set the setup secret"), until.visible(".cmdstep", "ADMIN_SETUP_TOKEN=")) },
  "wizard: claim": { fixtures: silent, ready: until.all(until.visible(".stitle", "Set your password"), until.visible("#setupToken"), until.visible("#go")) },
  "projects": { fixtures: two, ready: until.all(until.count(".ds-list__row", 2), until.visible(".ds-note", "Linear · Engineering / Website"), until.visible(".ds-note", "and 2 more"), until.visible(".ds-list__row:first-child .ds-badge--success", "Last feedback on Jan 5, 2026"), until.visible(".ds-list__row:last-child .ds-badge:not(.ds-badge--success)", "Waiting for first feedback")) },
  "projects-at-cap": { fixtures: api({ projects: [LINEAR_PROJECT, GITHUB_PROJECT, ...extra(1)] }), ready: until.all(until.count(".ds-list__row", 3), until.visible("#cap-help", "You're using all 3 projects"), until.visible("#new[disabled]")) },
  "projects-over-cap": { fixtures: api({ projects: [LINEAR_PROJECT, GITHUB_PROJECT, ...extra(3)] }), ready: until.all(until.count(".ds-list__row", 5), until.visible("#cap-help", "You have 5 projects and the free plan covers 3")) },
  "projects: first run, new account": {
    fixtures: api({ projects: [], integrations: NONE }),
    ready: until.all(until.visible("#first-run-title", "Get set up"), until.count("#first-run h3[id^=\"fr-step-\"]", 3), until.visible("#fr-step-1"), until.visible("#fr-linear-connect", "Connect"), until.count("#first-run .ds-code", 0), until.count(".ds-empty", 0), until.visible("#new:not([disabled])")),
  },
  "projects: tracker missing": {
    fixtures: api({ projects: [LINEAR_PROJECT], integrations: NONE }),
    // Projects whose only tracker is gone get one line, not the Get set up card.
    ready: until.all(until.visible("#tracker-gone", "Linear isn't connected"), until.count("#first-run", 0), until.count("ul.ds-list[aria-label=Projects] > .ds-list__row", 1)),
  },
  "projects: first run, step 3": {
    fixtures: api({ projects: [NEW_PROJECT], integrations: CONNECTED }),
    // Folded to the heading and a count once a tracker and a project exist.
    ready: until.all(until.visible("#first-run summary #first-run-title", "Get set up"), until.visible("#first-run summary .ds-badge", "2 of 3 done"), until.count("#first-run details[open]", 0), until.count("#first-run .ds-badge--success", 2), until.count("#fr-linear-connect", 0), until.count(".ds-list__row", 1)),
  },
  // The same, opened: the harness opens the fold after rendering, as a click would.
  "projects: first run, step 3, open": {
    fixtures: api({ projects: [NEW_PROJECT], integrations: CONNECTED }),
    ready: until.all(until.visible("#first-run-title", "Get set up"), until.count("#first-run .ds-badge--success", 2), until.visible("#first-run code", "data-project=\"new-site\""), until.visible("#first-run .ds-badge:not(.ds-badge--success)", "Waiting for first feedback"), until.count("#fr-linear-connect", 0), until.count(".ds-list__row", 1)),
  },
  "project-new": { fixtures: api({ projects: [], integrations: CONNECTED }), ready: until.all(until.visible("#page-title", "New project"), until.visible("#id"), until.count("select#teamId option[value=\"team-eng\"]", 1)) },
  "project-edit-linear": { fixtures: two, ready: until.all(until.visible("#page-title", "Marketing site"), until.visible(".ds-pagehead .ds-badge--success", "Last feedback on Jan 5, 2026"), until.value("select#teamId", "team-eng"), until.value("select#linearProjectId", "proj-web")) },
  "project-edit-linear-fallback": { fixtures: api({ projects: [LINEAR_PROJECT], teams: { status: 502, body: { error: "linear teams unavailable" } } }), ready: until.all(until.visible("#dest-linear .ds-message--danger", "Linear didn't send back your teams"), until.value("input#teamId", "team-eng")) },
  // A self-hosted relay answers removeBranding: true; api() defaults to false, so every other
  // project page here measures the LOCKED switch. This one measures the unlocked box.
  "project-edit-badge-unlocked": { fixtures: api({ projects: [KEY_PROJECT], theming: true, removeBranding: true }), ready: until.all(until.visible("#showBadge:not([disabled])"), until.count("#showBadge-help", 0), until.count("#showBadge-locked", 0)) },
  "project-edit-key": { fixtures: api({ projects: [KEY_PROJECT], theming: true }), ready: until.all(until.visible("#accessKey"), until.value("#accessKey", KEY_PROJECT.accessKey), until.visible("#shareHint code", "?preview="), until.count(".tag-row", 5), until.visible("#accent:not([disabled])")) },
  "project-edit-invalid": {
    fixtures: two,
    // The operator types an address without its scheme, leaves the field, and comes back to it:
    // the field is checked from the second keystroke on (project-page.ts), so the hint is the error.
    after: async (page) => {
      const input = page.locator("#origin-0");
      await input.fill("");
      await input.pressSequentially("acme.test");
      await input.blur();
      await input.pressSequentially("/");
      await page.locator("#origin-0[aria-invalid='true']").waitFor();
    },
    ready: until.all(until.visible("#origin-0[aria-invalid='true']"), until.visible("#origins > .ds-field:first-child [data-field-hint]", "Start each site address with https://")),
  },
  // An edit that has not been saved, then a press on the sidebar: the question is open over the page.
  "project page: unsaved changes": {
    fixtures: two,
    after: async (page) => {
      await page.locator("#name").fill("Marketing site, edited");
      // On a phone Integrations is in the menu.
      if (await page.locator("#nav-menu").isVisible()) await page.locator("#nav-menu").click();
      await page.locator("#nav-i").click();
      await page.locator("dialog.ds-modal[open]").waitFor();
    },
    ready: until.all(until.visible("dialog.ds-modal[open] h2", "Leave without saving?"), until.visible("dialog.ds-modal[open] button", "Keep editing"), until.visible("dialog.ds-modal[open] .ds-btn--danger", "Leave without saving"), until.value("#name", "Marketing site, edited")),
  },
  // "Connect another Linear account…" chosen: the connect form opens under the select.
  "project page: connect another": {
    fixtures: two,
    after: async (page) => { await page.locator("#linear-connection").selectOption("new"); },
    ready: until.all(until.value("#linear-connection", "new"), until.visible("#linear-connect-inline #pc-linear-token"), until.visible("#pc-linear-connect", "Connect"), until.value("select#teamId", "team-eng")),
  },
  // A GitHub project with no GitHub key: the connect form stands where the select would.
  "project page: tracker not connected": {
    fixtures: two,
    ready: until.all(until.visible("#page-title", "Documentation portal"), until.visible("#dest-github #pc-github-token"), until.count("#github-connection", 0), until.value("#ghRepo", "acme/docs")),
  },
  "project-created": { fixtures: api({ projects: [LINEAR_PROJECT, NEW_PROJECT] }), ready: until.all(until.visible("#created-msg:not(:empty)", "Project created"), until.visible("#installSnippet code", "data-project=\"new-site\"")) },
  // Integrations, the three states a tracker section can be in. Each names a thing only that state
  // shows.
  "integrations: none connected": {
    fixtures: api({ projects: [], integrations: NONE }),
    ready: until.all(until.count(".ds-settings__section", 3), until.count(".ds-settings__section ol", 3), until.count("input[type=password]", 3), until.visible("#linear-connect", "Connect")),
  },
  "integrations: linear connected": {
    fixtures: api({ projects: [LINEAR_PROJECT, GITHUB_PROJECT], integrations: keys({ linear: [{ id: "default", last4: "a1b2", viewer: "Jane Doe", addedAt: 1_795_000_000_000, projects: ["marketing-site"] }], github: [{ id: "default", last4: "9z8y", projects: [] }] }) }),
    ready: until.all(until.count(".ds-badge", 2), until.visible("#linear-status", "Connected to Linear as Jane Doe since"), until.visible("#github-status", "the API key ending 9z8y"), until.visible("#linear-check"), until.visible("#linear-disconnect"), until.count("input[type=password]", 1)),
  },
  "integrations: env key": {
    fixtures: api({ projects: [], integrations: keys({ linear: [{ id: "default", last4: "a1b2", fromEnv: true, projects: [] }] }) }),
    ready: until.all(until.visible("#linear-status", "the API key ending a1b2"), until.visible(".ds-note", "LINEAR_TOKEN"), until.count("#linear-disconnect", 0), until.visible("#linear-replace")),
  },
  // Two Linear keys: each is a row saying which projects file through it.
  "integrations: two keys": {
    fixtures: api({ projects: [LINEAR_PROJECT, GITHUB_PROJECT], integrations: keys({ linear: [
      { id: "default", name: "Acme", last4: "a1b2", viewer: "Jane Doe", addedAt: 1_795_000_000_000, projects: ["marketing-site"] },
      { id: "bbbbbbbbbb", name: "Client B", last4: "c3d4", addedAt: 1_795_000_000_000, projects: [] },
    ] }) }),
    ready: until.all(until.count('ul[aria-label="Linear connections"] > li', 2), until.visible(".ds-note", "Used by: Marketing site"), until.visible(".ds-note", "Not used by any project"), until.visible("#linear-bbbbbbbbbb-disconnect"), until.visible("#linear-add")),
  },
  // A relay with a Linear app and no Linear connection: Connect Linear first, the key form behind
  // Paste an API key instead.
  "integrations: Connect Linear": {
    fixtures: api({ projects: [], integrations: withSignIn() }),
    ready: until.all(until.visible("#linear-oauth", "Connect Linear"), until.visible("#linear-paste", "Paste an API key instead"), until.count("#linear-keyform[hidden]", 1), until.visible("#github-connect", "Connect")),
  },
  "integrations: Connect Linear, key form open": {
    fixtures: api({ projects: [], integrations: withSignIn() }),
    after: async (page) => { await page.locator("#linear-paste").click(); },
    ready: until.all(until.visible("#linear-oauth", "Connect Linear"), until.visible("#linear-token"), until.visible("#linear-connect", "Connect")),
  },
  // One working sign-in and one Linear revoked, as rows.
  "integrations: signed in and revoked": {
    fixtures: api({ projects: [REVOKED_PROJECT], integrations: withSignIn({ linear: [SIGNED_IN, REVOKED] }) }),
    ready: until.all(until.count('ul[aria-label="Linear connections"] > li', 2), until.visible(".ds-note", "Signed in as Jane Doe"), until.visible(".ds-message--danger", "Linear access was removed"), until.visible(`#linear-${SIGNED_IN.id}-reconnect`, "Reconnect"), until.visible(`#linear-${REVOKED.id}-reconnect`, "Reconnect"), until.count("[id$='-replace']", 0)),
  },
  // A project on the revoked sign-in: missing, with Reconnect.
  "project page: sign-in revoked": {
    fixtures: api({ projects: [REVOKED_PROJECT], integrations: withSignIn({ linear: [SIGNED_IN, REVOKED] }) }),
    ready: until.all(until.visible("#linear-connection[aria-invalid='true']"), until.visible("#linear-connection-hint", "Linear access was removed"), until.visible("#linear-reconnect", "Reconnect"), until.value("#linear-connection", REVOKED.id)),
  },
  "screenshots": {
    fixtures: api({
      projects: [LINEAR_PROJECT, GITHUB_PROJECT],
      shots: { truncated: false, shots: [
        { handle: "11111111-2222-3333-4444-555555555555", size: 40960, meta: { projectId: "marketing-site", submissionId: "SUB-7", submittedAt: 1_756_000_000_000 } },
        { handle: "66666666-7777-8888-9999-000000000000", size: 182_300 },
      ] },
    }),
    ready: until.all(until.count('button[id^="shotdel_"]', 2), until.count("#shot-project option", 3)),
  },
  "screenshots: empty": {
    fixtures: api({ projects: [LINEAR_PROJECT, GITHUB_PROJECT], shots: { truncated: false, shots: [] } }),
    ready: until.all(until.visible("h2.ds-empty__title", "No screenshots yet"), until.count('button[id^="shotdel_"]', 0)),
  },
};
