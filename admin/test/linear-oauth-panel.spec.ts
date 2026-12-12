import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { installDialogPolyfill } from "./dialog-polyfill";

// Connect Linear by signing in. The panel asks the relay to start a sign-in (which answers
// Linear's authorize URL), remembers which screen to come back to, and goes to Linear. Linear sends
// the browser back through the relay's callback with `#linear=<code>&state=<state>` (or
// `#linear-error=denied`) on the panel's root, and the panel finishes the sign-in on its own origin.
// Every assertion is scoped to the section, row or select it is about.

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, upgradeHint: "", buildSnippet: (p: string) => p };
const RETURN_KEY = "burnside.linear-return";

type Reply = { status?: number; body?: unknown };
type Call = { method: string; url: string; body?: string };
/** `METHOD path` routes, matched on the URL's end; every call is recorded for inspection. */
function stubRoutes(routes: Record<string, Reply | ((init?: RequestInit) => Reply)>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    const u = String(url);
    calls.push({ method, url: u, body: init?.body as string | undefined });
    const hit = Object.entries(routes).find(([k]) => { const [m, path] = k.split(" "); return m === method && u.endsWith(path!); });
    const r = typeof hit?.[1] === "function" ? hit[1](init) : hit?.[1] ?? {};
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  return calls;
}

/** `location` with an assign that records instead of leaving the page (jsdom's cannot be spied). */
function stubAssign() {
  const assign = vi.fn();
  vi.stubGlobal("location", { pathname: "/admin/", search: "", hash: "", href: "http://localhost/admin/", origin: "http://localhost", assign });
  return assign;
}

const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const section = (kind: string) => document.getElementById(`sec-${kind}-title`)!.closest("section")!;
const rows = (kind = "linear") => [...section(kind).querySelectorAll<HTMLElement>(`ul[aria-label$="connections"] > li`)];
const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.textContent!.trim());
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === "POST" && c.url.endsWith(path));
const none = { connections: [] };
const ADDED = Date.UTC(2026, 10, 24, 12);

const OAUTH = { id: "oooooooooo", kind: "oauth", name: "Acme", last4: "zz99", viewer: "Jane Doe", addedAt: ADDED, projects: [] as string[] };
const KEY = { id: "default", kind: "key", name: "Client B", last4: "wxyz", addedAt: ADDED, projects: [] as string[] };
const integrations = (linear: unknown[], oauth = true) => ({ body: { linear: { connections: linear }, github: none, gitlab: none, ...(oauth ? { linearOAuth: true } : {}) } });
const START = { body: { url: "https://linear.app/oauth/authorize?x=1", return: "integrations" } };

async function mountIntegrations() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const { renderIntegrations } = await import("../panel");
  await renderIntegrations(HOST as never);
}

const PROJECT = { id: "acme", name: "Acme site", origins: ["https://acme.test"], mode: "on", destination: { kind: "linear", teamId: "", connection: "default" } };

async function mountProject(id: string | null) {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const { renderProjectPage } = await import("../project-page");
  await renderProjectPage(HOST as never, id);
}

/** The panel's start-up, after sign-in, with the URL Linear sent the browser back to. */
async function start(hash: string) {
  history.replaceState(null, "", `/admin/?q=1${hash}`);
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const { renderStart } = await import("../panel");
  await renderStart(HOST as never);
  await flush();
}

beforeEach(() => { history.replaceState(null, "", "/admin/"); try { sessionStorage.clear(); } catch { /* */ } });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

describe("the Linear section, not connected", () => {
  it("with a Linear app configured, offers Connect Linear first and the key form only after Paste an API key instead", async () => {
    stubRoutes({ "GET /integrations": integrations([]), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    const lin = section("linear");
    const first = lin.querySelector<HTMLButtonElement>("button")!;
    expect(first.textContent).toBe("Connect Linear");
    expect(first.className).toContain("ds-btn--accent");
    const token = $<HTMLInputElement>("linear-token");
    expect(token.closest("[hidden]"), "the key field shows before Paste an API key instead").not.toBeNull();
    const paste = [...lin.querySelectorAll("button")].find((b) => b.textContent === "Paste an API key instead")!;
    paste.click();
    expect(token.closest("[hidden]"), "Paste an API key instead left the key field hidden").toBeNull();
    expect(document.activeElement).toBe(token);
    // Another tracker is untouched.
    expect(buttons(section("github"))).toEqual(["Connect"]);
  });

  it("without one, the section is the key form, shown, and no sign-in button", async () => {
    stubRoutes({ "GET /integrations": integrations([], false), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    const lin = section("linear");
    expect(buttons(lin)).toEqual(["Connect"]);
    expect($("linear-token").closest("[hidden]")).toBeNull();
    // The not-connected line names Linear ("Connect Linear so your projects ..."); any
    // other "Connect Linear" is the sign-in offer this rules out.
    expect(lin.textContent).toContain("Not connected. Connect Linear so your projects can file issues there.");
    expect(lin.textContent!.replace("Not connected. Connect Linear so your projects can file issues there.", "")).not.toContain("Connect Linear");
    expect(lin.textContent).not.toContain("Paste an API key instead");
  });

  it("Connect Linear posts start for Integrations, remembers the return screen, and goes to the URL", async () => {
    const assign = stubAssign();
    const calls = stubRoutes({ "GET /integrations": integrations([]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/start": START });
    await mountIntegrations();
    $("linear-oauth").click();
    await flush();
    expect(posts(calls, "/admin/api/integrations/linear/oauth/start").map((c) => JSON.parse(c.body!))).toEqual([{ return: "integrations" }]);
    expect(sessionStorage.getItem(RETURN_KEY)).toBe("integrations");
    expect(assign.mock.calls).toEqual([["https://linear.app/oauth/authorize?x=1"]]);
  });

  it("a start the relay refuses says why and goes nowhere", async () => {
    const assign = stubAssign();
    stubRoutes({ "GET /integrations": integrations([]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/start": { status: 400, body: { error: "invalid return" } } });
    await mountIntegrations();
    $("linear-oauth").click();
    await flush();
    expect($("linear-oauth-msg").textContent).toBe("Couldn't start the sign-in. Reload the page and try again.");
    expect(assign).not.toHaveBeenCalled();
  });

  it("sessionStorage throwing (private mode) still goes to Linear", async () => {
    const assign = stubAssign();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    stubRoutes({ "GET /integrations": integrations([]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/start": START });
    await mountIntegrations();
    $("linear-oauth").click();
    await flush();
    expect(assign).toHaveBeenCalledTimes(1);
  });
});

describe("a signed-in connection on Integrations", () => {
  it("one: Signed in as its person, Rename, Reconnect and Disconnect, no Replace key and no last four", async () => {
    stubRoutes({ "GET /integrations": integrations([OAUTH]), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    const lin = section("linear");
    expect(lin.textContent).toContain("Signed in as Jane Doe");
    expect(buttons(lin.querySelector("#linear-actions")!)).toEqual(["Rename", "Reconnect", "Disconnect"]);
    expect(lin.textContent).not.toContain("Replace API key");
    expect(lin.textContent).not.toContain("zz99");
    expect(lin.textContent).not.toContain("····");
  });

  it("a row of several: Signed in as its person where a key shows its last four", async () => {
    stubRoutes({ "GET /integrations": integrations([KEY, OAUTH]), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    const [keyRow, signIn] = rows();
    expect(signIn!.textContent).toContain("Signed in as Jane Doe");
    expect(signIn!.textContent).not.toContain("····");
    expect(signIn!.textContent).not.toContain("zz99");
    // A sign-in is disconnected in a row too.
    expect(buttons(signIn!.querySelector(`#linear-${OAUTH.id}-actions`)!)).toEqual(["Rename", "Reconnect", "Disconnect"]);
    // Control: the key's row still shows its last four and Replace key.
    expect(keyRow!.textContent).toContain("API key ····wxyz");
    expect(buttons(keyRow!)).toContain("Replace API key");
    expect(keyRow!.textContent).not.toContain("Signed in as");
  });

  it("a revoked one says so and offers Reconnect", async () => {
    stubRoutes({ "GET /integrations": integrations([KEY, { ...OAUTH, needsReconnect: true }]), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    const [keyRow, signIn] = rows();
    expect(signIn!.textContent).toContain("Linear access was removed. Reconnect to keep filing.");
    expect(buttons(signIn!)).toContain("Reconnect");
    expect(keyRow!.textContent).not.toContain("Linear access was removed");
  });

  it("a section whose only sign-in was revoked is not badged Connected", async () => {
    stubRoutes({ "GET /integrations": integrations([{ ...OAUTH, needsReconnect: true }]), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    expect(section("linear").querySelector(".ds-badge")).toBeNull();
    expect(section("linear").textContent).toContain("Linear access was removed. Reconnect to keep filing.");
  });

  it("Reconnect behaves as Connect Linear: it posts start and goes to the URL", async () => {
    const assign = stubAssign();
    const calls = stubRoutes({ "GET /integrations": integrations([OAUTH]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/start": START });
    await mountIntegrations();
    $("linear-reconnect").click();
    await flush();
    expect(posts(calls, "/oauth/start").map((c) => JSON.parse(c.body!))).toEqual([{ return: "integrations", reconnect: OAUTH.id }]);
    expect(assign).toHaveBeenCalledWith("https://linear.app/oauth/authorize?x=1");
  });

  it("Add another offers Connect Linear too", async () => {
    stubRoutes({ "GET /integrations": integrations([KEY]), "GET /projects": { body: { projects: [] } } });
    await mountIntegrations();
    $("linear-add").click();
    expect(buttons($("linear-add-form"))[0]).toBe("Connect Linear");
  });
});

describe("the project page", () => {
  const routes = (linear: unknown[], extra: Record<string, Reply> = {}) => ({
    "GET /integrations": integrations(linear),
    "GET /projects": { body: { projects: [PROJECT] } },
    "GET /entitlements": { body: { maxProjects: 3 } },
    ...extra,
  });

  it("the inline connect form offers Connect Linear above the key field, and returns to this project", async () => {
    const assign = stubAssign();
    // A project on no connection, with none to choose: the connect form shows in place of the select.
    const fresh = { ...PROJECT, destination: { kind: "linear", teamId: "" } };
    const calls = stubRoutes({ ...routes([], { "POST /integrations/linear/oauth/start": { body: { url: "https://linear.app/oauth/authorize?p=1", return: "projects/acme" } } }), "GET /projects": { body: { projects: [fresh] } } });
    await mountProject("acme");
    const box = $("linear-connection-box");
    expect(buttons(box)[0]).toBe("Connect Linear");
    expect($("pc-linear-token").closest("[hidden]")).not.toBeNull();
    $("pc-linear-oauth").click();
    await flush();
    expect(posts(calls, "/oauth/start").map((c) => JSON.parse(c.body!))).toEqual([{ return: "projects/acme" }]);
    expect(sessionStorage.getItem(RETURN_KEY)).toBe("projects/acme");
    expect(assign).toHaveBeenCalledWith("https://linear.app/oauth/authorize?p=1");
  });

  it("unsaved edits are asked about before leaving for Linear, and keeping them posts nothing", async () => {
    installDialogPolyfill();
    const assign = stubAssign();
    const fresh = { ...PROJECT, destination: { kind: "linear", teamId: "" } };
    const calls = stubRoutes({ ...routes([], { "POST /integrations/linear/oauth/start": START }), "GET /projects": { body: { projects: [fresh] } } });
    await mountProject("acme");
    const name = $<HTMLInputElement>("name");
    name.value = "Renamed";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    $("pc-linear-oauth").click();
    await flush();
    const dialog = document.querySelector("dialog")!;
    expect(dialog.hasAttribute("open"), "left for Linear without asking").toBe(true);
    $("leave-keep").click();
    await flush();
    expect(posts(calls, "/oauth/start")).toEqual([]);
    expect(assign).not.toHaveBeenCalled();
  });

  it("a revoked sign-in is offered Reconnect even when this relay no longer offers Connect Linear", async () => {
    const project = { ...PROJECT, destination: { ...PROJECT.destination, connection: OAUTH.id } };
    stubAssign();
    const calls = stubRoutes({ "GET /integrations": integrations([{ ...OAUTH, needsReconnect: true }], false), "GET /projects": { body: { projects: [project] } }, "GET /entitlements": { body: { maxProjects: 3 } },
      "POST /integrations/linear/oauth/start": { status: 404, body: { error: "not configured" } } });
    await mountProject("acme");
    $("linear-reconnect").click();
    await flush();
    expect(posts(calls, "/oauth/start").map((c) => JSON.parse(c.body!))).toEqual([{ return: "projects/acme", reconnect: OAUTH.id }]);
    expect($("linear-connection-msg").textContent).toBe("Signing in with Linear isn't available here. Paste an API key instead.");
  });

  it("a new project returns to projects/new", async () => {
    stubAssign();
    const calls = stubRoutes(routes([], { "POST /integrations/linear/oauth/start": { body: { url: "https://linear.app/x", return: "projects/new" } } }));
    await mountProject(null);
    $("pc-linear-oauth").click();
    await flush();
    expect(posts(calls, "/oauth/start").map((c) => JSON.parse(c.body!))).toEqual([{ return: "projects/new" }]);
  });

  // A sign-in Linear revoked cannot file, so a new project does not start on one when another works.
  describe("a new project's first choice", () => {
    const REVOKED = { ...OAUTH, needsReconnect: true };
    const OTHER = { ...KEY, id: "kkkkkkkkkk", name: "Client C" };
    it("passes over a revoked first connection to the first that works", async () => {
      const calls = stubRoutes(routes([REVOKED, OTHER]));
      await mountProject(null);
      expect($<HTMLSelectElement>("linear-connection").value).toBe(OTHER.id);
      expect(calls.some((c) => c.url.includes(`/${REVOKED.id}/teams`)), "asked a revoked sign-in for its teams").toBe(false);
    });
    it("passes over a revoked connection named default too", async () => {
      stubRoutes(routes([{ ...REVOKED, id: "default" }, OTHER]));
      await mountProject(null);
      expect($<HTMLSelectElement>("linear-connection").value).toBe(OTHER.id);
    });
    it("with every connection revoked, still starts on the first", async () => {
      stubRoutes(routes([REVOKED, { ...REVOKED, id: "pppppppppp", name: "Other" }]));
      await mountProject(null);
      const select = $<HTMLSelectElement>("linear-connection");
      expect(select.value).toBe(REVOKED.id);
      // Chosen by the page, not by the browser falling back to the first option of none chosen.
      expect([...select.options].filter((o) => o.defaultSelected).map((o) => o.value)).toEqual([REVOKED.id]);
    });
    it("control: a working first connection is chosen", async () => {
      stubRoutes(routes([OAUTH, OTHER]));
      await mountProject(null);
      expect($<HTMLSelectElement>("linear-connection").value).toBe(OAUTH.id);
    });
  });

  it("the select labels a sign-in by its person, never its last four", async () => {
    stubRoutes(routes([KEY, OAUTH]));
    await mountProject("acme");
    const labels = [...$<HTMLSelectElement>("linear-connection").options].map((o) => o.textContent);
    expect(labels).toContain("Acme (Signed in as Jane Doe)");
    expect(labels.join(" ")).not.toContain("zz99");
    expect(labels.join(" ")).not.toContain("····");
  });

  it("a project on a revoked sign-in reads as missing, with Reconnect", async () => {
    stubAssign();
    const project = { ...PROJECT, destination: { ...PROJECT.destination, connection: OAUTH.id } };
    const calls = stubRoutes({ ...routes([KEY, { ...OAUTH, needsReconnect: true }], { "POST /integrations/linear/oauth/start": { body: { url: "https://linear.app/r", return: "projects/acme" } } }), "GET /projects": { body: { projects: [project] } } });
    await mountProject("acme");
    const select = $<HTMLSelectElement>("linear-connection");
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.value).toBe(OAUTH.id);
    const hint = document.getElementById("linear-connection-hint")!.textContent;
    expect(hint).toBe("Linear access was removed. Reconnect to keep filing.");
    expect([...select.options].filter((o) => o.value === OAUTH.id), "the revoked connection is listed twice").toHaveLength(1);
    expect(calls.some((c) => c.url.includes(`/${OAUTH.id}/teams`)), "asked a revoked sign-in for its teams").toBe(false);
    $("linear-reconnect").click();
    await flush();
    expect(posts(calls, "/oauth/start").map((c) => JSON.parse(c.body!))).toEqual([{ return: "projects/acme", reconnect: OAUTH.id }]);
  });

  it("control: a project on a working sign-in is not missing and has no Reconnect", async () => {
    const project = { ...PROJECT, destination: { ...PROJECT.destination, connection: OAUTH.id } };
    stubRoutes({ ...routes([KEY, OAUTH]), "GET /projects": { body: { projects: [project] } } });
    await mountProject("acme");
    expect($("linear-connection").getAttribute("aria-invalid")).toBeNull();
    expect(document.getElementById("linear-reconnect")).toBeNull();
  });
});

describe("coming back from Linear", () => {
  const FINISHED = { body: { connection: OAUTH, return: "integrations" } };
  const back = (extra: Record<string, Reply> = {}) => ({
    "GET /integrations": integrations([OAUTH]),
    "GET /projects": { body: { projects: [PROJECT] } },
    "GET /entitlements": { body: { maxProjects: 3 } },
    "POST /integrations/linear/oauth/finish": FINISHED,
    ...extra,
  });

  it("finishes with the code and state, clears the fragment, and opens the stored screen", async () => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    const calls = stubRoutes(back());
    await start("#linear=c0de&state=s7a7e");
    expect(posts(calls, "/admin/api/integrations/linear/oauth/finish").map((c) => JSON.parse(c.body!))).toEqual([{ code: "c0de", state: "s7a7e" }]);
    expect(location.hash).toBe("#integrations");
    expect(location.href).not.toContain("c0de");
    expect(location.search, "the query was dropped").toBe("?q=1");
    expect(document.getElementById("page-title")!.textContent).toBe("Integrations");
    expect(sessionStorage.getItem(RETURN_KEY), "the return screen outlived its sign-in").toBeNull();
  });

  it("clears the fragment before anything else renders", async () => {
    let hashAtFinish = "unset";
    stubRoutes(back({ "POST /integrations/linear/oauth/finish": (() => { hashAtFinish = location.hash; return FINISHED; }) as never }));
    await start("#linear=c&state=s");
    expect(hashAtFinish).toBe("");
  });

  it("opens the project it left, with the new connection chosen in the Linear select", async () => {
    sessionStorage.setItem(RETURN_KEY, "projects/acme");
    stubRoutes(back({ "GET /integrations": integrations([KEY, OAUTH]) }));
    await start("#linear=c&state=s");
    expect(location.hash).toBe("#projects/acme");
    expect($<HTMLSelectElement>("linear-connection").value).toBe(OAUTH.id);
    expect($<HTMLInputElement>("destKind-linear").checked).toBe(true);
  });

  it("a project filing to another tracker comes back with Linear chosen as its tracker", async () => {
    sessionStorage.setItem(RETURN_KEY, "projects/acme");
    const onGitHub = { ...PROJECT, destination: { kind: "github", owner: "acme", repo: "web" } };
    stubRoutes(back({ "GET /integrations": integrations([KEY, OAUTH]), "GET /projects": { body: { projects: [onGitHub] } } }));
    await start("#linear=c&state=s");
    expect($<HTMLInputElement>("destKind-linear").checked).toBe(true);
    expect($("dest-linear").style.display, "the Linear block stayed hidden").toBe("");
    expect($<HTMLSelectElement>("linear-connection").value).toBe(OAUTH.id);
  });

  it("with no stored screen, opens the one finish answers", async () => {
    stubRoutes(back({ "GET /integrations": integrations([KEY, OAUTH]), "POST /integrations/linear/oauth/finish": { body: { connection: OAUTH, return: "projects/new" } } }));
    await start("#linear=c&state=s");
    expect(document.getElementById("page-title")!.textContent).toBe("New project");
    expect($<HTMLSelectElement>("linear-connection").value).toBe(OAUTH.id);
  });

  it("a stored screen that is not one of the three is not opened", async () => {
    sessionStorage.setItem(RETURN_KEY, "projects/../../evil");
    stubRoutes(back());
    await start("#linear=c&state=s");
    expect(location.hash).toBe("#integrations");
  });

  it("sessionStorage throwing (private mode) still finishes, on Integrations", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    const calls = stubRoutes(back({ "POST /integrations/linear/oauth/finish": { body: { connection: OAUTH } } }));
    await start("#linear=c&state=s");
    expect(posts(calls, "/oauth/finish")).toHaveLength(1);
    expect(document.getElementById("page-title")!.textContent).toBe("Integrations");
  });

  it("declined: says Linear was not connected on the stored screen, and posts nothing", async () => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    const calls = stubRoutes(back({ "GET /integrations": integrations([]) }));
    await start("#linear-error=denied&state=s");
    expect(calls.filter((c) => c.method !== "GET"), "a declined sign-in sent something").toEqual([]);
    expect(location.hash).toBe("#integrations");
    expect($("linear-signin-msg").textContent).toBe("Linear wasn't connected.");
  });

  it("declined on a project page says so there", async () => {
    sessionStorage.setItem(RETURN_KEY, "projects/acme");
    stubRoutes(back());
    await start("#linear-error=denied&state=s");
    expect(location.hash).toBe("#projects/acme");
    expect($("linear-signin-msg").textContent).toBe("Linear wasn't connected.");
  });

  it("declined on a project filing to another tracker says so where it can be seen", async () => {
    sessionStorage.setItem(RETURN_KEY, "projects/acme");
    const onGitHub = { ...PROJECT, destination: { kind: "github", owner: "acme", repo: "web" } };
    stubRoutes(back({ "GET /projects": { body: { projects: [onGitHub] } } }));
    await start("#linear-error=denied&state=s");
    expect($<HTMLInputElement>("destKind-github").checked, "control: the project is still on GitHub").toBe(true);
    const region = $("linear-signin-msg");
    expect(region.textContent).toBe("Linear wasn't connected.");
    // jsdom has no layout, so visibility is read the way it is set: no ancestor hidden or display:none.
    for (let el: HTMLElement | null = region; el; el = el.parentElement) {
      expect(el.hidden || el.style.display === "none", `#${el.id || el.tagName} hides the message`).toBe(false);
    }
  });

  it("a connection finish made is shown on Integrations even when the list has not caught up", async () => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    // As the relay answers it: a summary, with no `projects`.
    const { projects: _drop, ...summary } = OAUTH;
    stubRoutes(back({ "GET /integrations": integrations([KEY]), "POST /integrations/linear/oauth/finish": { body: { connection: summary, return: "integrations" } } }));
    await start("#linear=c&state=s");
    const signIn = rows().find((r) => r.querySelector(`#linear-${OAUTH.id}-status`));
    expect(signIn, "the new sign-in is not listed").toBeTruthy();
    expect(signIn!.textContent).toContain("Signed in as Jane Doe");
    expect(document.activeElement?.id).toBe(`linear-${OAUTH.id}-status`);
  });

  it("a connection finish made is chosen on the project page even when the list has not caught up", async () => {
    sessionStorage.setItem(RETURN_KEY, "projects/acme");
    const { projects: _drop, ...summary } = OAUTH;
    stubRoutes(back({ "GET /integrations": integrations([KEY]), "POST /integrations/linear/oauth/finish": { body: { connection: summary, return: "projects/acme" } } }));
    await start("#linear=c&state=s");
    const select = $<HTMLSelectElement>("linear-connection");
    expect(select.value).toBe(OAUTH.id);
    expect([...select.options].filter((o) => o.value === OAUTH.id)).toHaveLength(1);
  });

  it("a finish refused for its state says its sentence", async () => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    stubRoutes(back({ "POST /integrations/linear/oauth/finish": { status: 400, body: { error: "invalid state" } } }));
    await start("#linear=c&state=s");
    expect($("linear-signin-msg").textContent).toBe("That sign-in took too long or was started in another window. Press Connect Linear to try again.");
  });

  it("a finish Linear would not complete says it couldn't connect", async () => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    stubRoutes(back({ "POST /integrations/linear/oauth/finish": { status: 502, body: { error: "could not connect" } } }));
    await start("#linear=c&state=s");
    expect($("linear-signin-msg").textContent).toBe("Couldn't connect Linear. Try again, or paste an API key instead.");
  });

  // A broken return is a failed sign-in, so the screen it left from comes back
  // (with a new project's draft) and says so, rather than dropping to Projects.
  it.each([["#linear=&state=s"], ["#linear=c"], ["#linear=c&state="]])("%s, missing a value, posts nothing and says the sign-in failed", async (hash) => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    const calls = stubRoutes(back({ "GET /integrations": integrations([]) }));
    await start(hash);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(location.hash).toBe("#integrations");
    expect($("linear-signin-msg").textContent).toBe("Couldn't connect Linear. Try again, or paste an API key instead.");
  });

  it("control: an ordinary #integrations still opens Integrations and posts nothing", async () => {
    const calls = stubRoutes(back());
    await start("#integrations");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(document.getElementById("page-title")!.textContent).toBe("Integrations");
  });

  it("the code is never put into the page", async () => {
    sessionStorage.setItem(RETURN_KEY, "integrations");
    stubRoutes(back({ "POST /integrations/linear/oauth/finish": { status: 502, body: { error: "could not connect" } } }));
    await start("#linear=%3Cimg%20src%3Dx%3E&state=s");
    expect(document.body.innerHTML).not.toContain("<img src=x>");
    expect(document.body.innerHTML).not.toContain("img%20src");
  });
});

// Around the sign-in: Reconnect names its connection, a return to a project page is announced and
// focused, a new project's typed fields survive the trip, sign-ins are not called keys, and a
// sign-in has no last four. (The first run's half is in first-run.spec.ts.)
describe("around the sign-in", () => {
  const DRAFT_KEY = "burnside.linear-draft";
  /** A sign-in as the relay summarizes it: no last4 at all. */
  const { last4: _l4, ...SIGNIN } = OAUTH;
  const project = (linear: unknown[], extra: Record<string, Reply> = {}) => ({
    "GET /integrations": integrations(linear),
    "GET /projects": { body: { projects: [PROJECT] } },
    "GET /entitlements": { body: { maxProjects: 3 } },
    ...extra,
  });
  const startBodies = (calls: Call[]) => posts(calls, "/oauth/start").map((c) => JSON.parse(c.body!));

  describe("Reconnect names the connection it reconnects", () => {
    it("a row's Reconnect sends that row's id, not another's", async () => {
      stubAssign();
      const OTHER = { ...OAUTH, id: "pppppppppp", name: "Other" };
      const calls = stubRoutes({ "GET /integrations": integrations([KEY, OAUTH, OTHER]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/start": START });
      await mountIntegrations();
      $(`linear-${OTHER.id}-reconnect`).click();
      await flush();
      expect(startBodies(calls)).toEqual([{ return: "integrations", reconnect: OTHER.id }]);
    });

    it("Add another's Connect Linear sends no reconnect", async () => {
      stubAssign();
      const calls = stubRoutes({ "GET /integrations": integrations([OAUTH]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/start": START });
      await mountIntegrations();
      $("linear-add").click();
      $("add-linear-oauth").click();
      await flush();
      expect(startBodies(calls)).toEqual([{ return: "integrations" }]);
    });

    it("a project page's Reconnect on its revoked sign-in sends that sign-in's id", async () => {
      stubAssign();
      const onIt = { ...PROJECT, destination: { ...PROJECT.destination, connection: OAUTH.id } };
      const calls = stubRoutes({ ...project([KEY, { ...OAUTH, needsReconnect: true }], { "POST /integrations/linear/oauth/start": { body: { url: "https://linear.app/r", return: "projects/acme" } } }), "GET /projects": { body: { projects: [onIt] } } });
      await mountProject("acme");
      $("linear-reconnect").click();
      await flush();
      expect(startBodies(calls)).toEqual([{ return: "projects/acme", reconnect: OAUTH.id }]);
    });

    it("a finish refused for a different workspace says so where a failed finish is said", async () => {
      sessionStorage.setItem(RETURN_KEY, "integrations");
      stubRoutes({ "GET /integrations": integrations([OAUTH]), "GET /projects": { body: { projects: [] } }, "POST /integrations/linear/oauth/finish": { status: 409, body: { error: "different workspace" } } });
      await start("#linear=c&state=s");
      expect($("linear-signin-msg").textContent).toBe("That Linear account is in a different workspace. Sign in to the workspace this connection uses, or use Connect Linear to add it as a new connection.");
    });
  });

  describe("a return to a project page is announced, and focus is on the Connection select", () => {
    const back = (connection: unknown, ret: string) => project([KEY, OAUTH], { "POST /integrations/linear/oauth/finish": { body: { connection, return: ret } } });

    it.each([
      ["projects/acme", "Acme site"],
      ["projects/new", "New project"],
    ])("%s: says who connected, and focuses the select showing the new connection", async (ret, title) => {
      sessionStorage.setItem(RETURN_KEY, ret);
      stubRoutes(back(SIGNIN, ret));
      await start("#linear=c&state=s");
      expect($("page-title").textContent, "control: landed on the screen it left").toBe(title);
      expect($("linear-signin-msg").textContent).toBe("Connected Linear as Jane Doe.");
      const select = $<HTMLSelectElement>("linear-connection");
      expect(document.activeElement).toBe(select);
      expect(select.value).toBe(OAUTH.id);
    });

    it("with no person, names the workspace", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/acme");
      const { viewer: _v, ...noViewer } = SIGNIN;
      stubRoutes(back(noViewer, "projects/acme"));
      await start("#linear=c&state=s");
      expect($("linear-signin-msg").textContent).toBe("Connected Linear as Acme.");
    });

    it("with neither, says Connected Linear", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/acme");
      const { viewer: _v, name: _n, ...bare } = SIGNIN;
      stubRoutes(back(bare, "projects/acme"));
      await start("#linear=c&state=s");
      expect($("linear-signin-msg").textContent).toBe("Connected Linear.");
    });

    it("control: a return to Integrations focuses the new connection's status line and writes no sentence", async () => {
      sessionStorage.setItem(RETURN_KEY, "integrations");
      stubRoutes(back(SIGNIN, "integrations"));
      await start("#linear=c&state=s");
      expect(document.activeElement?.id).toBe(`linear-${OAUTH.id}-status`);
      expect($("linear-signin-msg").textContent).toBe("");
    });
  });

  // A failed return to a project page puts focus where the success path does, the Connection
  // select, so the sentence is heard beside the control it is about; when the select is not on show
  // (the project files elsewhere, or has no connection), on the region saying why.
  describe("a failed return to a project page moves focus as a successful one does", () => {
    const refused = (status: number, error: string, extra: Record<string, Reply> = {}) =>
      project([KEY, { ...OAUTH, needsReconnect: true }], { "POST /integrations/linear/oauth/finish": { status, body: { error } }, ...extra });

    it.each([
      ["projects/acme", "Acme site"],
      ["projects/new", "New project"],
    ])("%s, refused for a different workspace: focus on the Connection select, the sentence in the region", async (ret, title) => {
      sessionStorage.setItem(RETURN_KEY, ret);
      stubRoutes(refused(409, "different workspace"));
      await start("#linear=c&state=s");
      expect($("page-title").textContent, "control: landed on the screen it left").toBe(title);
      expect(document.activeElement?.id).toBe("linear-connection");
      expect($("linear-signin-msg").textContent).toBe("That Linear account is in a different workspace. Sign in to the workspace this connection uses, or use Connect Linear to add it as a new connection.");
    });

    it("declined on a project page: focus on the Connection select", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/acme");
      stubRoutes(project([KEY, OAUTH]));
      await start("#linear-error=denied&state=s");
      expect(document.activeElement?.id).toBe("linear-connection");
      expect($("linear-signin-msg").textContent).toBe("Linear wasn't connected.");
    });

    it("on a project filing to GitHub, where the select is not shown: focus on the region that says why", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/acme");
      const onGitHub = { ...PROJECT, destination: { kind: "github", owner: "acme", repo: "web" } };
      stubRoutes(refused(502, "could not connect", { "GET /projects": { body: { projects: [onGitHub] } } }));
      await start("#linear=c&state=s");
      expect($<HTMLInputElement>("destKind-github").checked, "control: the project is still on GitHub").toBe(true);
      expect(document.activeElement?.id).toBe("linear-signin-msg");
      expect($("linear-signin-msg").textContent).toBe("Couldn't connect Linear. Try again, or paste an API key instead.");
    });

    it("on a new project with no connection, so no select: focus on the region that says why", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/new");
      stubRoutes(project([]));
      await start("#linear-error=denied&state=s");
      expect(document.getElementById("linear-connection"), "control: no select to focus").toBeNull();
      expect(document.activeElement?.id).toBe("linear-signin-msg");
    });
  });

  describe("a new project's typed fields survive the trip to Linear", () => {
    const typeInto = (id: string, value: string) => {
      const el = $<HTMLInputElement>(id);
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };

    it("Connect Linear on a new project with typed fields saves them and does not ask", async () => {
      installDialogPolyfill();
      const assign = stubAssign();
      stubRoutes(project([], { "POST /integrations/linear/oauth/start": { body: { url: "https://linear.app/x", return: "projects/new" } } }));
      await mountProject(null);
      typeInto("name", "Marketing site");
      typeInto("origin-0", "https://m.example");
      $("pc-linear-oauth").click();
      await flush();
      expect(document.querySelector("dialog[open]"), "asked although nothing is lost").toBeNull();
      expect(assign).toHaveBeenCalledWith("https://linear.app/x");
      const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY)!);
      expect(draft.name).toBe("Marketing site");
      expect(draft.id).toBe("marketing-site");
      expect(draft.origins).toEqual(["https://m.example"]);
      // Leaving is a page unload: the browser's own question must not fire either.
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      expect(e.defaultPrevented, "the browser would still ask before leaving").toBe(false);
    });

    it("on return to projects/new, the fields come back, the new connection is chosen, and the draft is gone", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/new");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ id: "mkt", name: "Marketing site", origins: ["https://m.example", "https://www.m.example"], destination: { kind: "linear", teamId: "" }, mode: "query", tags: [{ id: "bug", name: "Bug" }] }));
      stubRoutes(project([KEY, OAUTH], { "POST /integrations/linear/oauth/finish": { body: { connection: SIGNIN, return: "projects/new" } } }));
      await start("#linear=c&state=s");
      expect($("page-title").textContent).toBe("New project");
      expect($<HTMLInputElement>("name").value).toBe("Marketing site");
      expect($<HTMLInputElement>("id").value).toBe("mkt");
      expect($<HTMLInputElement>("origin-0").value).toBe("https://m.example");
      expect($<HTMLInputElement>("origin-1").value).toBe("https://www.m.example");
      expect($<HTMLInputElement>("mode-query").checked).toBe(true);
      expect($<HTMLSelectElement>("linear-connection").value).toBe(OAUTH.id);
      expect(sessionStorage.getItem(DRAFT_KEY), "the draft outlived its return").toBeNull();
    });

    it("a declined sign-in on projects/new brings the fields back too, and says so", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/new");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ id: "marketing-site", name: "Marketing site", origins: ["https://m.example"] }));
      stubRoutes(project([]));
      await start("#linear-error=denied&state=s");
      expect($<HTMLInputElement>("name").value).toBe("Marketing site");
      expect($<HTMLInputElement>("origin-0").value).toBe("https://m.example");
      expect($("linear-signin-msg").textContent).toBe("Linear wasn't connected.");
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("a return with a code but no state on projects/new brings the fields back, posts nothing, and says it failed", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/new");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ id: "marketing-site", name: "Marketing site", origins: ["https://m.example"] }));
      const calls = stubRoutes(project([]));
      await start("#linear=c");
      expect($("page-title").textContent).toBe("New project");
      expect($<HTMLInputElement>("name").value).toBe("Marketing site");
      expect($("linear-signin-msg").textContent).toBe("Couldn't connect Linear. Try again, or paste an API key instead.");
      expect(calls.filter((c) => c.url.includes("/oauth/finish")), "posted a code with no state").toEqual([]);
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("an odd draft renders as blank fields rather than breaking the page", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/new");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name: 5, origins: "https://x", tags: [null, { name: 3 }], destination: { kind: "github", owner: 1 } }));
      stubRoutes(project([KEY, OAUTH], { "POST /integrations/linear/oauth/finish": { body: { connection: SIGNIN, return: "projects/new" } } }));
      await start("#linear=c&state=s");
      expect($("page-title").textContent).toBe("New project");
      expect($<HTMLInputElement>("name").value).toBe("");
      expect($<HTMLInputElement>("origin-0").value).toBe("");
      expect($<HTMLInputElement>("destKind-linear").checked).toBe(true);
      expect(document.querySelectorAll(".tag-row")).toHaveLength(0);
    });

    it("a restored draft still counts as unsaved", async () => {
      installDialogPolyfill();
      sessionStorage.setItem(RETURN_KEY, "projects/new");
      // The new connection is the only one, so choosing it changes nothing the page started on.
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ id: "mkt", name: "Marketing site", origins: [], destination: { kind: "linear", teamId: "" }, mode: "on" }));
      stubRoutes(project([OAUTH], { "POST /integrations/linear/oauth/finish": { body: { connection: SIGNIN, return: "projects/new" } } }));
      await start("#linear=c&state=s");
      $("crumb-projects").click();
      await flush();
      expect(document.querySelector("dialog[open]"), "left a restored draft without asking").not.toBeNull();
    });

    it("a draft is never restored onto an existing project, and is removed all the same", async () => {
      sessionStorage.setItem(RETURN_KEY, "projects/acme");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ id: "mkt", name: "Marketing site", origins: ["https://m.example"] }));
      stubRoutes(project([KEY, OAUTH], { "POST /integrations/linear/oauth/finish": { body: { connection: SIGNIN, return: "projects/acme" } } }));
      await start("#linear=c&state=s");
      expect($<HTMLInputElement>("name").value).toBe("Acme site");
      expect($<HTMLInputElement>("origin-0").value).toBe("https://acme.test");
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("a draft is never restored onto Integrations, and is removed all the same", async () => {
      sessionStorage.setItem(RETURN_KEY, "integrations");
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name: "Marketing site" }));
      stubRoutes(project([KEY, OAUTH], { "POST /integrations/linear/oauth/finish": { body: { connection: SIGNIN, return: "integrations" } } }));
      await start("#linear=c&state=s");
      expect($("page-title").textContent).toBe("Integrations");
      expect(document.body.textContent).not.toContain("Marketing site");
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("an existing project with unsaved edits is still asked about, and keeps no draft", async () => {
      installDialogPolyfill();
      const assign = stubAssign();
      const fresh = { ...PROJECT, destination: { kind: "linear", teamId: "" } };
      stubRoutes({ ...project([], { "POST /integrations/linear/oauth/start": START }), "GET /projects": { body: { projects: [fresh] } } });
      await mountProject("acme");
      typeInto("name", "Renamed");
      $("pc-linear-oauth").click();
      await flush();
      expect(document.querySelector("dialog[open]")).not.toBeNull();
      $("leave-go").click();
      await flush();
      expect(assign).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("with sessionStorage unavailable, a new project with typed fields is asked about first", async () => {
      installDialogPolyfill();
      const assign = stubAssign();
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
      const calls = stubRoutes(project([], { "POST /integrations/linear/oauth/start": START }));
      await mountProject(null);
      typeInto("name", "Marketing site");
      $("pc-linear-oauth").click();
      await flush();
      expect(document.querySelector("dialog[open]"), "left without a draft and without asking").not.toBeNull();
      $("leave-keep").click();
      await flush();
      expect(posts(calls, "/oauth/start")).toEqual([]);
      expect(assign).not.toHaveBeenCalled();
    });

    it("a start the relay refuses keeps no draft and leaves the page guarded", async () => {
      installDialogPolyfill();
      const assign = stubAssign();
      stubRoutes(project([], { "POST /integrations/linear/oauth/start": { status: 400, body: { error: "invalid return" } } }));
      await mountProject(null);
      typeInto("name", "Marketing site");
      $("pc-linear-oauth").click();
      await flush();
      expect(assign).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
      $("crumb-projects").click();
      await flush();
      expect(document.querySelector("dialog[open]"), "the refused start dropped the unsaved-edits guard").not.toBeNull();
    });
  });

  describe("a sign-in is not a key", () => {
    it("a single sign-in's Disconnect question says sign-in, and names no key", async () => {
      stubRoutes({ "GET /integrations": integrations([SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      $("linear-disconnect").click();
      expect($("linear-disconnect-consequence").textContent).toBe("No project relies on this Linear sign-in. You can connect Linear again at any time.");
    });

    it("a single sign-in projects use says filing stops until Linear is connected again", async () => {
      stubRoutes({ "GET /integrations": integrations([{ ...SIGNIN, projects: ["acme"] }]), "GET /projects": { body: { projects: [PROJECT] } } });
      await mountIntegrations();
      $("linear-disconnect").click();
      expect($("linear-disconnect-consequence").textContent).toBe("1 project sends feedback to Linear: Acme site. It stops filing until Linear is connected again.");
    });

    it("a sign-in's row offers Disconnect, its question offers Linear again; a key's question offers the key again", async () => {
      stubRoutes({ "GET /integrations": integrations([KEY, SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      const [keyRow, signIn] = rows();
      expect(buttons(signIn!.querySelector(`#linear-${OAUTH.id}-actions`)!)).toEqual(["Rename", "Reconnect", "Disconnect"]);
      expect(buttons(keyRow!.querySelector(`#linear-${KEY.id}-actions`)!)).toContain("Disconnect");
      $(`linear-${OAUTH.id}-disconnect`).click();
      expect($(`linear-${OAUTH.id}-disconnect-consequence`).textContent).toBe("No project files through Acme. You can connect Linear again at any time.");
      expect($(`linear-${OAUTH.id}-disconnect-confirm`).textContent).toBe("Disconnect Acme");
      $(`linear-${KEY.id}-disconnect`).click();
      expect($(`linear-${KEY.id}-disconnect-consequence`).textContent, "control: a key still says key").toBe("No project files through Client B. You can connect this API key again at any time.");
    });

    it("a sign-in's failed disconnect says the sign-in is still connected", async () => {
      stubRoutes({ "GET /integrations": integrations([KEY, SIGNIN]), "GET /projects": { body: { projects: [] } }, [`DELETE /integrations/linear/${OAUTH.id}`]: { status: 500 } });
      await mountIntegrations();
      $(`linear-${OAUTH.id}-disconnect`).click();
      $(`linear-${OAUTH.id}-disconnect-confirm`).click();
      await flush();
      expect($(`linear-${OAUTH.id}-disconnect-msg`).textContent).toBe("Couldn't disconnect Acme. The sign-in is still connected.");
    });

    it("a sign-in's Rename hint says connection, not key", async () => {
      stubRoutes({ "GET /integrations": integrations([SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      $("linear-rename").click();
      expect($("linear-name-hint").textContent).toBe("Shown on this screen and wherever a project chooses which connection it files through.");
    });

    it("the list of several calls them connections", async () => {
      stubRoutes({ "GET /integrations": integrations([KEY, SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      const lin = section("linear");
      expect(lin.querySelector("ul.ds-list")!.getAttribute("aria-label")).toBe("Linear connections");
      expect(lin.textContent).toContain("Each project files through one of these connections, chosen on its project page.");
    });

    it("a stored sign-in with LINEAR_TOKEN behind it does not point at Replace key", async () => {
      stubRoutes({ "GET /integrations": integrations([{ ...SIGNIN, id: "default", envFallback: true }]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      const lin = section("linear");
      const note = [...lin.querySelectorAll(".ds-note")].find((n) => n.textContent!.includes("LINEAR_TOKEN"));
      expect(note?.textContent, "the note points at a key").toBe("This relay's environment also sets LINEAR_TOKEN. The sign-in saved here is used first.");
      expect(lin.textContent, "control: a sign-in has no Replace API key").not.toContain("Replace API key");
    });
  });

  describe("a sign-in has no last four", () => {
    const clean = (text: string) => {
      expect(text).not.toContain("undefined");
      expect(text).not.toMatch(/····(?![A-Za-z0-9])/);
      expect(text).not.toContain("key ending");
    };

    it("one sign-in on Integrations", async () => {
      stubRoutes({ "GET /integrations": integrations([SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      expect($("linear-status").textContent).toMatch(/^Connected to Acme since /);
      clean(section("linear").textContent!);
    });

    it("a sign-in with no name of its own reads as Linear", async () => {
      const { name: _n, ...unnamed } = SIGNIN;
      stubRoutes({ "GET /integrations": integrations([unnamed]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      expect($("linear-status").textContent).toMatch(/^Connected to Linear since /);
      clean(section("linear").textContent!);
    });

    it("a sign-in's row, and its Rename field", async () => {
      stubRoutes({ "GET /integrations": integrations([KEY, SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      clean(rows()[1]!.textContent!);
      $(`linear-${OAUTH.id}-rename`).click();
      expect($<HTMLInputElement>(`linear-${OAUTH.id}-name`).value).toBe("Acme");
    });

    it("the project page's select", async () => {
      stubRoutes(project([KEY, SIGNIN]));
      await mountProject("acme");
      const labels = [...$<HTMLSelectElement>("linear-connection").options].map((o) => o.textContent!);
      expect(labels).toContain("Acme (Signed in as Jane Doe)");
      clean(labels.join(" "));
    });

    it("a key's row with no last four shows no empty ending", async () => {
      const { last4: _k, ...noLast4 } = KEY;
      stubRoutes({ "GET /integrations": integrations([noLast4, SIGNIN]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      clean(rows()[0]!.textContent!);
      expect(rows()[0]!.textContent).toContain("Added ");
    });

    it("a single key with no last four and no name shows no empty ending", async () => {
      stubRoutes({ "GET /integrations": integrations([{ id: "default", kind: "key", projects: [] }]), "GET /projects": { body: { projects: [] } } });
      await mountIntegrations();
      expect($("linear-status").textContent).toBe("Connected to Linear");
    });
  });
});
