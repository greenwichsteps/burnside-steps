import { describe, it, expect, vi, afterEach } from "vitest";
import { SCREENS, type Fixtures } from "./browser/fixtures";

// `.ds-help` is the kit's field hint: 14px muted text that belongs to ONE field. A section
// explanation, an intro, a status line or a consequence sentence set in it reads as a hint to a
// field that is not there, and a hint outside its `.ds-field` loses the field-layout rules
// (`.ds-field--inline > .ds-help`, the invalid-state color). Those take `.ds-note` (secondary text),
// `.ds-lede` (under a page title) or a plain paragraph.
//
// The rule, measured: every `.ds-help` has a `.ds-field` ancestor. This renders each screen the
// browser suite's fixtures describe (the same data, in jsdom) and measures that. Screens a host
// adds through its tabs are outside this sweep.
const HOST = {
  apiBase: "/admin/api",
  tabs: [{ id: "nav-b", label: "Billing", path: "billing", render: () => {} }],
  signOut: () => {},
  upgradeHint: "go Pro on the Billing screen",
  buildSnippet: (p: string) => `<script data-project="${p}"></script>`,
};

/** What each fixture scenario renders, as the browser harness does (admin/test/browser/harness.ts). */
type Mod = typeof import("../panel");
const RENDER: Record<string, (m: Mod, host: never) => unknown> = {
  "sign in": () => import("../auth-screens").then((m) => m.renderLogin(() => {})),
  "unreachable": () => import("../auth-screens").then((m) => m.renderUnreachable(() => {})),
  "wizard: secret": (_m, h) => import("../wizard").then((m) => m.renderSecret(h)),
  "wizard: secret, node": (_m, h) => import("../wizard").then((m) => m.renderSecret(h, true)),
  "wizard: claim": (_m, h) => import("../wizard").then((m) => m.renderClaim(h)),
  "projects": (m, h) => m.renderPanel(h),
  "projects-at-cap": (m, h) => m.renderPanel(h),
  "projects-over-cap": (m, h) => m.renderPanel(h),
  "projects: first run, new account": (m, h) => m.renderPanel(h),
  "projects: tracker missing": (m, h) => m.renderPanel(h),
  "projects: first run, step 3": (m, h) => m.renderPanel(h),
  "projects: first run, step 3, open": (m, h) => m.renderPanel(h),
  "project-new": (m, h) => m.renderProjectPage(h, null),
  "project-edit-linear": (m, h) => m.renderProjectPage(h, "marketing-site"),
  "project-edit-linear-fallback": (m, h) => m.renderProjectPage(h, "marketing-site"),
  "project-edit-badge-unlocked": (m, h) => m.renderProjectPage(h, "beta-portal"),
  "project-edit-key": (m, h) => m.renderProjectPage(h, "beta-portal"),
  "project-edit-invalid": (m, h) => m.renderProjectPage(h, "marketing-site"),
  "project page: unsaved changes": (m, h) => m.renderProjectPage(h, "marketing-site"),
  "project page: connect another": (m, h) => m.renderProjectPage(h, "marketing-site"),
  "project page: tracker not connected": (m, h) => m.renderProjectPage(h, "docs"),
  "project-created": (m, h) => m.renderProjectPage(h, "new-site", { justCreated: true }),
  "integrations: none connected": (m, h) => m.renderIntegrations(h),
  "integrations: linear connected": (m, h) => m.renderIntegrations(h),
  "integrations: env key": (m, h) => m.renderIntegrations(h),
  "integrations: two keys": (m, h) => m.renderIntegrations(h),
  "integrations: Connect Linear": (m, h) => m.renderIntegrations(h),
  // The click is the fixture's `after`, which this jsdom render does not run, so the form stays folded.
  "integrations: Connect Linear, key form open": (m, h) => m.renderIntegrations(h),
  "integrations: signed in and revoked": (m, h) => m.renderIntegrations(h),
  "project page: sign-in revoked": (m, h) => m.renderProjectPage(h, "signed-in-site"),
  "screenshots": (m, h) => m.renderScreenshots(h),
  "screenshots: empty": (m, h) => m.renderScreenshots(h),
};

/** One element each screen shows only once it has rendered what it is named for. */
const READY: Record<string, string> = {
  "sign in": "#pw", "unreachable": "#retry", "wizard: secret": ".cmdstep", "wizard: secret, node": ".cmdstep", "wizard: claim": "#setupToken", "projects": ".ds-list__row", "projects-at-cap": "#cap-help",
  "projects-over-cap": "#cap-help", "projects: first run, new account": "#first-run", "projects: tracker missing": "#tracker-gone",
  "projects: first run, step 3": "#first-run code", "projects: first run, step 3, open": "#first-run code", "project-new": "#id", "project-edit-linear": "select#teamId", "project-edit-linear-fallback": "input#teamId",
  "project-edit-badge-unlocked": "#showBadge", "project-edit-key": "#accessKey", "project-edit-invalid": "#origin-0", "project page: unsaved changes": "#name", "project page: connect another": "#linear-connection", "project page: tracker not connected": "#pc-github-token", "project-created": "#installSnippet code",
  "integrations: none connected": "#linear-connect", "integrations: linear connected": "#linear-check", "integrations: env key": "#linear-status", "integrations: two keys": "#linear-bbbbbbbbbb-status",
  "integrations: Connect Linear": "#linear-oauth", "integrations: Connect Linear, key form open": "#linear-keyform", "integrations: signed in and revoked": "#linear-rrrrrrrrrr-reconnect", "project page: sign-in revoked": "#linear-reconnect",
  "screenshots": 'button[id^="shotdel_"]', "screenshots: empty": "h2.ds-empty__title",
};

/** Every `.ds-help` outside a `.ds-field`, named by its text. */
const strayHelp = (root: ParentNode): string[] =>
  [...root.querySelectorAll(".ds-help")].filter((e) => !e.closest(".ds-field")).map((e) => `"${(e.textContent ?? "").trim().slice(0, 60)}"`);

async function render(name: string, fixtures: Fixtures): Promise<Document> {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const r = fixtures(String(url), init?.method ?? "GET");
    return new Response(JSON.stringify(r.body), { status: r.status });
  }));
  const panel = await import("../panel");
  await RENDER[name]!(panel, HOST as never);
  // Let the screen's own follow-up requests (Linear's teams, for the project list and page) land
  // before measuring.
  await new Promise((r) => setTimeout(r, 20));
  return document;
}

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("a .ds-help is a field hint, inside its .ds-field", () => {
  it("renders every screen the browser suite renders", () => {
    expect(Object.keys(RENDER).sort(), "a screen was added to the fixtures without a render here").toEqual(Object.keys(SCREENS).sort());
  });

  // Control: the check can see a stray one. Without it, `[]` below could mean the selector is wrong.
  it("control: finds a hint outside a field and passes one inside", () => {
    document.body.innerHTML = `<p class="ds-help">loose</p><div class="ds-field"><p class="ds-help">held</p></div>`;
    expect(strayHelp(document)).toEqual(['"loose"']);
  });

  for (const name of Object.keys(RENDER)) {
    it(`${name}: no .ds-help outside a field`, async () => {
      const doc = await render(name, SCREENS[name]!.fixtures);
      // Positive first: an error-state render has no hints and would pass the check below vacuously.
      expect(doc.querySelector(READY[name] ?? "[data-never]"), `control: ${name} did not reach its state`).not.toBeNull();
      expect(strayHelp(doc)).toEqual([]);
    });
  }

  // Reached only by the operator's click or a state no fixture shows.
  it("the Rename form's hint sits in its field", async () => {
    const doc = await render("integrations: two keys", SCREENS["integrations: two keys"]!.fixtures);
    doc.getElementById("linear-bbbbbbbbbb-rename")!.click();
    expect(doc.querySelector("#linear-bbbbbbbbbb-name-hint.ds-help"), "control: the Rename form opened with its hint").not.toBeNull();
    expect(strayHelp(doc)).toEqual([]);
  });

  it("first run offers the import with a note, not a hint", async () => {
    const base = SCREENS["projects: first run, new account"]!.fixtures;
    // Step 2 is the open one once a tracker is connected and no project exists.
    const doc = await render("projects: first run, new account", (p, m) => {
      const path = p.split("?")[0];
      if (path === "/admin/api/onboarding") return { status: 200, body: { linearConfigured: true, projectCount: 0, importAvailable: true } };
      if (path === "/admin/api/integrations") return { status: 200, body: { linear: { connections: [{ id: "default", last4: "a1b2", projects: [] }] }, github: { connections: [] }, gitlab: { connections: [] } } };
      return base(p, m);
    });
    expect(doc.getElementById("fr-import"), "control: the import offer is not shown").not.toBeNull();
    expect(strayHelp(doc)).toEqual([]);
  });

  it("the confirmation a destructive button opens states its consequence as a note", async () => {
    vi.resetModules();
    const { confirmThen } = await import("../confirm");
    document.body.innerHTML = `<div id="row"><button id="del">Delete</button></div>`;
    confirmThen("del", { consequence: "This cannot be undone.", confirmLabel: "Yes", failure: "no", run: async () => 200, done: () => {} });
    document.getElementById("del")!.click();
    const sentence = document.getElementById("del-consequence");
    expect(sentence?.textContent, "control: the consequence is not shown").toBe("This cannot be undone.");
    expect(strayHelp(document)).toEqual([]);
  });

  it("a field's own error hint is made inside its field", async () => {
    vi.resetModules();
    const { markInvalid } = await import("../status");
    document.body.innerHTML = `<div class="ds-field"><input id="f"></div>`;
    expect(markInvalid(document.getElementById("f")!, "bad")).toBe(true);
    expect(document.querySelectorAll(".ds-help").length, "control: no hint was made").toBe(1);
    expect(strayHelp(document)).toEqual([]);
  });
});

// Role, not only class: the visible defect is instructions set as fine print. The kit styles
// `.ds-note` exactly like `.ds-help` (14px muted), so swapping one class for the other leaves an
// instruction or a step intro as fine print. These are the sentences an operator must read to act,
// and they are plain body text: neither class.
describe("instructions and intros are body text", () => {
  const plain = (el: Element | null, what: string) => {
    expect(el, `control: ${what} not found`).not.toBeNull();
    const cls = el!.closest("p, ol")!.className;
    expect(cls, `${what} is fine print`).not.toMatch(/ds-note|ds-help/);
  };
  const byText = (doc: Document, text: string) => [...doc.querySelectorAll("p")].find((p) => (p.textContent ?? "").includes(text)) ?? null;

  it("first run: the project step repeats no intro, and the snippet instruction is body text", async () => {
    const connected = { linear: { connections: [{ id: "default", last4: "a1b2", projects: [] }] }, github: { connections: [] }, gitlab: { connections: [] } };
    const step2 = await render("projects: first run, new account", (p, m) => {
      const path = p.split("?")[0];
      if (path === "/admin/api/integrations") return { status: 200, body: connected };
      return SCREENS["projects: first run, new account"]!.fixtures(p, m);
    });
    // The project step has no intro of its own: the page's lede says what a project is.
    expect(byText(step2, "A project is one site"), "the project step repeats the lede").toBeNull();
    expect(step2.getElementById("fr-create"), "control: the project step didn't render").not.toBeNull();
    const step3 = await render("projects: first run, step 3", SCREENS["projects: first run, step 3"]!.fixtures);
    plain(byText(step3, "Paste this line into the HTML of every page"), "the snippet instruction");
  });

  it("integrations: the key steps and the permissions line", async () => {
    const doc = await render("integrations: none connected", SCREENS["integrations: none connected"]!.fixtures);
    plain(doc.querySelector("#sec-linear-title")!.closest("section")!.querySelector(".ds-settings__body ol"), "the key steps");
    const body = doc.querySelector("#sec-linear-title")!.closest("section")!.querySelector(".ds-settings__body")!;
    plain(body.querySelector("ol + p"), "the permissions line");
  });

  it("project page: the share instruction", async () => {
    const doc = await render("project-edit-key", SCREENS["project-edit-key"]!.fixtures);
    plain(byText(doc, "Add this to the end of any page address"), "the share instruction");
  });

  it("the cap notice and the destructive confirmation", async () => {
    const cap = await render("projects-at-cap", SCREENS["projects-at-cap"]!.fixtures);
    plain(cap.getElementById("cap-help"), "the cap notice");
    vi.resetModules();
    const { confirmThen } = await import("../confirm");
    document.body.innerHTML = `<div id="row"><button id="del">Delete</button></div>`;
    confirmThen("del", { consequence: "This cannot be undone.", confirmLabel: "Yes", failure: "no", run: async () => 200, done: () => {} });
    document.getElementById("del")!.click();
    plain(document.getElementById("del-consequence"), "the confirmation's consequence");
    expect(document.getElementById("del-confirm")!.getAttribute("aria-describedby"), "the link to the consequence").toBe("del-consequence");
  });
});
