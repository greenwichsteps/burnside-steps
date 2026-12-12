import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The project page's fields and its save. Covers: every field present, the id only on create,
// delete only on edit, prefill of the stored values and destination kind, write-only destination
// tokens (the page has no token field; a key is connected as a connection and only its id is
// sent), the exact save payload, the theme rules (default magenta sends no theme; an unentitled
// save passes a stored theme through), and the key drop when leaving key mode.

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../project-page");
}

function stubApi(routes: Record<string, unknown>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200 });
  }));
  return calls;
}

const PROJECT = {
  id: "acme",
  name: "Acme",
  origins: ["https://acme.test"],
  mode: "on",
  destination: { kind: "github", owner: "acme", repo: "web", labels: ["bug"] },
};

afterEach(() => vi.unstubAllGlobals());

const SELF_HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (projectId: string, mode?: string) => `<script data-project="${projectId}"${mode ? ` data-mode="${mode}"` : ""}></script>` };
/** A host with a screen to upgrade on, which it names in its upgrade hint. */
const UPGRADE_HOST = { ...SELF_HOST, tabs: [{ id: "nav-b", label: "Billing", path: "billing", render: () => {} }], upgradeHint: "go Pro on the Billing screen", plans: { limited: "the free plan", full: "Pro" } };

describe("renderProjectPage: fields", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("renders every field the editor is expected to have", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    for (const id of ["name", "origin-0", "destKind-linear", "destKind-github", "destKind-gitlab", "teamId",
                      "linearProjectId", "ghRepo", "ghLabels", "ghAssignees", "glProject", "glHost",
                      "glLabels", "glAssignees", "mode-on", "mode-query", "mode-manual", "mode-key",
                      "accessKey", "keyParam", "tags", "accent", "save"]) {
      expect(document.getElementById(id), `#${id} missing`).not.toBeNull();
    }
  });

  it("asks for a project id only when creating", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, null);
    expect(document.getElementById("id")).not.toBeNull();

    await renderProjectPage(SELF_HOST, "acme");
    expect(document.getElementById("id")).toBeNull();
  });

  it("offers delete only when editing an existing project", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, null);
    expect(document.getElementById("del")).toBeNull();

    await renderProjectPage(SELF_HOST, "acme");
    expect(document.getElementById("del")).not.toBeNull();
  });

  it("pre-fills the stored values", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect((document.getElementById("name") as HTMLInputElement).value).toBe("Acme");
    expect((document.getElementById("origin-0") as HTMLInputElement).value).toBe("https://acme.test");
    expect((document.getElementById("ghRepo") as HTMLInputElement).value).toBe("acme/web");
  });

  it("selects the stored destination kind", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect((document.getElementById("destKind-github") as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById("destKind-linear") as HTMLInputElement).checked, "two kinds are checked").toBe(false);
  });
});

describe("renderProjectPage: destination tokens are write-only", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  // The load-bearing test. Tokens must never be echoed back into the DOM: a
  // stored secret reaching the browser is a leak.
  it("never renders a stored destination token into the page", async () => {
    stubApi({ "/projects": { projects: [{ ...PROJECT, destination: { ...PROJECT.destination, token: "ghp_supersecret" } }] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");

    expect((document.getElementById("ghRepo") as HTMLInputElement).value, "control: the project carrying the token rendered").toBe("acme/web");
    // No field could hold it (the page has no token fields), and no markup carries it.
    expect(document.querySelectorAll('input[type="password"]').length).toBe(0);
    expect(document.body.innerHTML).not.toContain("ghp_supersecret");
  });
});

describe("renderProjectPage: save handler", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("PUTs the payload assembled from the form fields", async () => {
    // The post-save re-render goes through renderPanel, whose rows name each project's
    // destination (describeDestination), so the fixture carries a teamId even though it plays no
    // part in what the save handler PUTs.
    const calls = stubApi({ "/projects": { projects: [{ ...PROJECT, teamId: "team-1" }] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");

    // The save handler's onclick is async; invoking it directly (rather than
    // .click()) gives us its promise to await, so the PUT has landed in
    // `calls` before we inspect it. TS types onclick's parameter as
    // PointerEvent, so one is constructed (jsdom has the constructor).
    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));

    const put = calls.find((c) => c.init?.method === "PUT");
    expect(put?.url).toContain("/admin/api/projects/acme");
    expect(JSON.parse(String(put?.init?.body))).toEqual({
      id: "acme",
      name: "Acme",
      origins: ["https://acme.test"],
      destination: { kind: "github", owner: "acme", repo: "web", labels: ["bug"], assignees: [] },
      mode: "on",
      tags: [],
    });
  });

  // The other two trackers, exactly. The save is a full replace, so a field this payload drops
  // (Linear's project, GitLab's host, labels or assignees) is deleted from storage.
  it("PUTs a Linear project's payload exactly, project id included", async () => {
    const linear = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "linear", teamId: "T1", projectId: "P1" } };
    const calls = stubApi({ "/projects": { projects: [linear] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));
    const put = calls.find((c) => c.init?.method === "PUT");
    expect(JSON.parse(String(put?.init?.body))).toEqual({
      id: "acme", name: "Acme", origins: ["https://acme.test"],
      destination: { kind: "linear", teamId: "T1", projectId: "P1" },
      mode: "on", tags: [],
    });
  });

  it("PUTs a GitLab project's payload exactly, host, labels and assignees included", async () => {
    const gitlab = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on",
      destination: { kind: "gitlab", projectId: "acme/web", host: "gitlab.acme.test", labels: ["bug", "ux"], assignees: ["7", "9"] } };
    const calls = stubApi({ "/projects": { projects: [gitlab] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));
    const put = calls.find((c) => c.init?.method === "PUT");
    expect(JSON.parse(String(put?.init?.body))).toEqual({
      id: "acme", name: "Acme", origins: ["https://acme.test"],
      destination: { kind: "gitlab", projectId: "acme/web", host: "gitlab.acme.test", labels: ["bug", "ux"], assignees: ["7", "9"] },
      mode: "on", tags: [],
    });
  });

  // The save never sends a token, empty or otherwise, or the server would overwrite the stored
  // secret. Omitting it is what lets the relay keep the stored token (and turn it into a connection).
  it("never sends a token, preserving the stored one", async () => {
    const withToken = { ...PROJECT, teamId: "team-1", destination: { ...PROJECT.destination, token: "ghp_supersecret" } };
    const calls = stubApi({ "/projects": { projects: [withToken] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");

    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));

    const put = calls.find((c) => c.init?.method === "PUT");
    const body = JSON.parse(String(put?.init?.body));
    expect(body.destination.owner, "control: the destination was sent").toBe("acme");
    expect(body.destination).not.toHaveProperty("token");
    expect(String(put?.init?.body)).not.toContain("ghp_supersecret");
  });

  // An <input type="color"> always holds a value; it has no empty state. So
  // "the operator didn't touch the accent picker" cannot be read off the DOM
  // as blank. The signal instead is the picker sitting at the default magenta
  // (#FF4D9D), the same value the widget already falls back to when no theme
  // is stored, so omitting the key on save is indistinguishable from the
  // operator actively choosing the default, and neither should write a theme.
  it("omits theme from the save payload when the accent is left at the default", async () => {
    const calls = stubApi({ "/projects": { projects: [{ ...PROJECT, teamId: "team-1" }] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect((document.getElementById("accent") as HTMLInputElement).value).toBe("#ff4d9d");

    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));

    const put = calls.find((c) => c.init?.method === "PUT");
    const putBody = JSON.parse(String(put?.init?.body));
    expect(putBody).not.toHaveProperty("theme");
  });

  it("includes theme in the save payload when the accent is changed from the default", async () => {
    const calls = stubApi({ "/projects": { projects: [{ ...PROJECT, teamId: "team-1" }] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    (document.getElementById("accent") as HTMLInputElement).value = "#0a2540";

    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));

    const put = calls.find((c) => c.init?.method === "PUT");
    const putBody = JSON.parse(String(put?.init?.body));
    expect(putBody.theme).toEqual({ accent: "#0a2540" });
  });

  // The save is a full replace server-side, so any field this payload omits is
  // deleted from storage, not left alone (relay/src/admin-api.ts storeShape).
  // The accent control is disabled when unentitled and its picker only shows a
  // fallback the operator never chose, so an unrelated edit on a project
  // without theming must not omit theme just because canTheme is false: that
  // would silently delete a stored theme that takes effect again once theming is
  // entitled (relay/test/widget-config-theme.spec.ts "preserves a stored theme
  // across an unentitled read"). The stored theme is carried through unchanged
  // instead.
  it("preserves an existing stored theme in the save payload when theming is not entitled", async () => {
    const calls = stubApi({
      "/projects": { projects: [{ ...PROJECT, teamId: "team-1", theme: { accent: "#0a2540" } }] },
      "/entitlements": { theming: false },
    });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");

    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));

    const put = calls.find((c) => c.init?.method === "PUT");
    const putBody = JSON.parse(String(put?.init?.body));
    expect(putBody.theme).toEqual({ accent: "#0a2540" });
  });
});

describe("accent theming control", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("renders an accent input", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect(document.getElementById("accent")).not.toBeNull();
  });

  it("pre-fills a stored accent", async () => {
    stubApi({ "/projects": { projects: [{ ...PROJECT, theme: { accent: "#0a2540" } }] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect((document.getElementById("accent") as HTMLInputElement).value).toBe("#0a2540");
  });

  it("disables the control when theming is not entitled", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: false } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect((document.getElementById("accent") as HTMLInputElement).disabled).toBe(true);
  });

  // Scoped to the color section's own note, not the whole document: the sidebar's permanent
  // "Projects" item (rendered by shell() on every screen) also contains the substring "Pro", so a
  // `document.body.textContent` assertion would pass even if the Pro note were deleted. Exact match,
  // and the control is described by it, so dropping either fails the test.
  it("says the widget color is part of Pro, and how to get it, when theming is not entitled", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: false } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(UPGRADE_HOST, "acme");
    const section = document.getElementById("accent")!.closest(".ds-settings__section")!;
    const notes = Array.from(section.querySelectorAll(".ds-settings__body .ds-note")).map((el) => el.textContent);
    // The note also says how to get it, in the host's own words.
    const pro = "Widget color is part of Pro. To change it, go Pro on the Billing screen.";
    expect(notes).toEqual([pro]);
    const by = document.getElementById("accent")!.getAttribute("aria-describedby") ?? "";
    // The field's own hint comes first, then the Pro note.
    const hint = "The default is pink.";
    expect(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(" ")).toBe(`${hint} ${pro}`);
  });

  it("says nothing about Pro when theming is entitled", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    const section = document.getElementById("accent")!.closest(".ds-settings__section");
    expect(section, "control: the color section rendered").toBeTruthy();
    expect(section!.querySelectorAll(".ds-settings__body .ds-note")).toHaveLength(0);
  });

  it("enables the control when theming is entitled", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    expect((document.getElementById("accent") as HTMLInputElement).disabled).toBe(false);
  });
});

// Choosing another mode is how an operator leaves key mode, so the save drops the key, and the
// editor says so first. Otherwise the hidden field's value would go out with every save: the
// project would stay keyed (effectiveMode() reads a stored key as key mode) and a bad hidden key
// would fail the save with nothing on screen to fix.
describe("renderProjectPage: leaving key mode", () => {
  beforeEach(() => { document.body.innerHTML = ""; });
  const KEY = "k".repeat(16);
  // A project that has a stored access key while its `mode` says "on".
  const KEYED = { ...PROJECT, teamId: "team-1", mode: "on", accessKey: KEY, keyParam: "invite" };

  async function open(project: object) {
    const calls = stubApi({ "/projects": { projects: [project] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    return calls;
  }
  // A real radio click checks it and dispatches `change`, as a person choosing it would.
  const choose = (mode: string) => (document.getElementById(`mode-${mode}`) as HTMLInputElement).click();
  const note = () => document.getElementById("keyDropNote")!.textContent!.trim();
  async function saved(calls: Array<{ url: string; init?: RequestInit }>) {
    await document.getElementById("save")!.onclick?.(new PointerEvent("click"));
    return JSON.parse(String(calls.find((c) => c.init?.method === "PUT")?.init?.body));
  }

  it("keeps a saved key while the project stays in key mode, and says nothing", async () => {
    const calls = await open(KEYED);
    expect((document.getElementById("mode-key") as HTMLInputElement).checked).toBe(true);
    expect(note()).toBe("");
    const body = await saved(calls);
    expect(body.accessKey).toBe(KEY);
    expect(body.mode).toBe("key");
  });

  it("warns before the save, then drops the key, when a keyed project moves to another mode", async () => {
    const calls = await open(KEYED);
    choose("on");
    expect(note(), "leaving key mode said nothing about the key").not.toBe("");
    expect(document.getElementById("keyDropNote")!.getAttribute("role"), "the warning is not announced").toBe("status");
    const body = await saved(calls);
    expect(body).not.toHaveProperty("accessKey");
    expect(String(calls.find((c) => c.init?.method === "PUT")?.init?.body)).not.toContain(KEY);
    expect(body.mode).toBe("on");
    // Still sent: format.ts strips it from report URLs in every mode.
    expect(body.keyParam).toBe("invite");
  });

  it("takes the warning back when the operator returns to key mode", async () => {
    await open(KEYED);
    choose("manual");
    expect(note()).not.toBe("");
    choose("key");
    expect(note()).toBe("");
  });

  it("never warns for a key that was never saved, and does not send it from another mode", async () => {
    const calls = await open({ ...PROJECT, teamId: "team-1" });
    choose("key");
    (document.getElementById("accessKey") as HTMLInputElement).value = "short";
    choose("on");
    expect(note(), "no saved key means no links to break").toBe("");
    const body = await saved(calls);
    expect(body).not.toHaveProperty("accessKey");
  });

  it("sends a key typed in key mode", async () => {
    const calls = await open({ ...PROJECT, teamId: "team-1" });
    choose("key");
    (document.getElementById("accessKey") as HTMLInputElement).value = KEY;
    const body = await saved(calls);
    expect(body.accessKey).toBe(KEY);
  });
});

// Who sees the widget, and the consent box, travel in the snippet on the operator's site. Saving
// changes the snippet here and nothing there, so the page says so.
describe("renderProjectPage: a change that needs the snippet pasted again", () => {
  beforeEach(() => { document.body.innerHTML = ""; });
  const note = () => document.getElementById("repasteNote")!.textContent!.trim();
  async function open() {
    stubApi({ "/projects": { projects: [{ ...PROJECT, teamId: "team-1" }] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
  }

  it("says so while the mode differs from the saved one, and stops when it's put back", async () => {
    await open();
    expect(note(), "control: nothing changed yet").toBe("");
    (document.getElementById("mode-manual") as HTMLInputElement).click();
    expect(note()).toMatch(/copy it again/);
    expect(document.getElementById("repasteNote")!.getAttribute("role")).toBe("status");
    (document.getElementById("mode-on") as HTMLInputElement).click();
    expect(note()).toBe("");
  });

  it("says so for the consent box too", async () => {
    await open();
    (document.getElementById("requireConsent") as HTMLInputElement).click();
    expect(note()).toMatch(/copy it again/);
  });

  it("an edit that doesn't touch the snippet says nothing", async () => {
    await open();
    const name = document.getElementById("name") as HTMLInputElement;
    name.value = "Acme web"; name.dispatchEvent(new Event("input"));
    expect(note()).toBe("");
  });
});

// Each screen names itself in the tab and in history.
describe("the page title follows the screen", () => {
  beforeEach(() => { document.body.innerHTML = ""; document.title = ""; });
  it("is the screen's heading, then Burnside Steps", async () => {
    stubApi({ "/projects": { projects: [{ ...PROJECT, teamId: "team-1" }] } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(SELF_HOST, "acme");
    const heading = document.getElementById("page-title")!.textContent!.trim();
    expect(heading.length).toBeGreaterThan(0);
    expect(document.title).toBe(`${heading} | Burnside Steps`);
  });
});
