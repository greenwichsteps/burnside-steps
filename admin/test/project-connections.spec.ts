import { describe, it, expect, vi, afterEach } from "vitest";
import { MESSAGES } from "../messages";

/**
 * The project page picks which connection (stored key) a project files through, or
 * connects a new one in place. Each tracker block opens with a Connection select: one option per
 * connection, the project's own token when it stores one, and "Connect another ..." last. With no
 * connection for the tracker the connect form shows instead. The save always names the select's
 * value, because a save that omits `connection` keeps the one the project is on.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
 */

type Team = { id: string; name: string; key: string; projects: { id: string; name: string }[] };
const ALPHA: Team = { id: "T-alpha", name: "Alpha", key: "ALP", projects: [] };
const ZETA: Team = { id: "T-zeta", name: "Zeta", key: "ZET", projects: [] };
const CEE: Team = { id: "T-cee", name: "Cee", key: "CEE", projects: [] };

type Conn = { id: string; name?: string; last4: string; viewer?: string; projects: string[] };
const DEFAULT: Conn = { id: "default", name: "Acme", last4: "a1b2", viewer: "Jane Doe", projects: [] };
const CLIENT_B: Conn = { id: "bbbbbbbbbb", name: "Client B", last4: "c3d4", projects: [] };
const NEW_C: Conn = { id: "cccccccccc", name: "Client C", last4: "e5f6", projects: [] };
const GH: Conn = { id: "default", name: "GitHub ····9z8y", last4: "9z8y", projects: [] };
const GL: Conn = { id: "default", name: "GitLab ····7x6w", last4: "7x6w", projects: [] };

type Call = { url: string; method: string; body?: string };
type Reply = { status?: number; body: unknown };

const UNKNOWN = "Couldn't load your connections. Reload the page to try again. Saving now keeps the one this project uses.";

const TEAMS: Record<string, Team[]> = { default: [ALPHA], bbbbbbbbbb: [ZETA], cccccccccc: [CEE] };

async function mount(project: object | null, o: { integrations?: Reply; post?: Reply; put?: Reply; hold?: Record<string, Promise<void>>; plans?: { limited: string; full: string } } = {}) {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const calls: Call[] = [];
  const integrations = o.integrations ?? { body: { linear: { connections: [DEFAULT, CLIENT_B] }, github: { connections: [GH] }, gitlab: { connections: [GL] } } };
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u, method, body: init?.body ? String(init.body) : undefined });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const teams = /\/integrations\/linear\/([^/]+)\/teams$/.exec(u);
    if (teams) await o.hold?.[teams[1]!];
    if (teams) return TEAMS[teams[1]!] ? json({ teams: TEAMS[teams[1]!], truncated: false }) : json({ error: "connection not found" }, 404);
    if (method === "POST" && /\/integrations\/(linear|github|gitlab)$/.test(u)) return json(o.post?.body ?? { connection: NEW_C }, o.post?.status ?? 200);
    if (/\/integrations$/.test(u)) return json(integrations.body, integrations.status ?? 200);
    if (u.includes("/entitlements")) return json({ maxProjects: 3 });
    if (method === "PUT") return json(o.put?.body ?? { ok: true }, o.put?.status ?? 200);
    if (u.includes("/projects")) return json({ projects: project ? [project] : [] });
    return json({});
  }));
  const { renderProjectPage } = await import("../project-page");
  const host = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (p: string) => `<script data-project="${p}"></script>`, ...(o.plans ? { plans: o.plans } : {}) } as never;
  await renderProjectPage(host, "acme");
  return calls;
}

const base = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on" };
const linear = (extra: object = {}) => ({ ...base, destination: { kind: "linear", teamId: "", ...extra } });
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const sel = (k: string) => $<HTMLSelectElement>(`${k}-connection`);
const values = (k: string) => [...sel(k).options].map((x) => x.value);
const texts = (id: string) => [...$<HTMLSelectElement>(id).options].map((x) => x.textContent);
const choose = (id: string, value: string) => { const s = $<HTMLSelectElement>(id); s.value = value; s.dispatchEvent(new Event("change", { bubbles: true })); };
const click = async (id: string) => { await ($<HTMLButtonElement>(id).onclick as (() => Promise<void>) | null)?.(); };
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT");
const put = (calls: Call[]) => JSON.parse(puts(calls)[0]!.body!);
const teamCalls = (calls: Call[]) => calls.filter((c) => c.url.includes("/teams")).map((c) => c.url.replace(/^.*\/integrations\/linear\//, ""));
const hintOf = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((i) => document.getElementById(i)?.textContent);

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the Connection select", () => {
  it("lists the tracker's connections, preselecting the project's", async () => {
    const calls = await mount(linear({ connection: "bbbbbbbbbb" }));
    expect(sel("linear").tagName).toBe("SELECT");
    expect(sel("linear").value).toBe("bbbbbbbbbb");
    expect(values("linear")).toEqual(["default", "bbbbbbbbbb", "new"]);
    expect(texts("linear-connection")).toEqual(["Acme (Jane Doe)", "Client B", "Connect another Linear account…"]);
    // It sits first in the tracker's block, with a visible hint.
    expect($("dest-linear").querySelector("select")).toBe(sel("linear"));
    expect(hintOf(sel("linear"))[0]).toMatch(/^A connection is a tracker account you've added an API key for/);
    // The teams come from the chosen connection, not from default.
    expect(teamCalls(calls)).toEqual(["bbbbbbbbbb/teams"]);
    expect(texts("teamId")).toEqual(["Choose a team", "Zeta (ZET)"]);
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: "", connection: "bbbbbbbbbb" });
  });

  it("a project that names no connection preselects default", async () => {
    const calls = await mount(linear());
    expect(sel("linear").value).toBe("default");
    expect(teamCalls(calls)).toEqual(["default/teams"]);
    await click("save");
    // Sent explicitly: a save that names no connection keeps the one the project is on.
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: "", connection: "default" });
  });

  it("each tracker's block has its own select, with its own wording for the last option", async () => {
    await mount(linear());
    expect(texts("github-connection")).toEqual(["GitHub ····9z8y", "Connect another GitHub account…"]);
    expect(texts("gitlab-connection")).toEqual(["GitLab ····7x6w", "Connect another GitLab account…"]);
    expect($("dest-github").querySelector("select")).toBe(sel("github"));
    expect($("dest-gitlab").querySelector("select")).toBe(sel("gitlab"));
  });

  it("an own-token project shows it selected and saves without a connection", async () => {
    const calls = await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r", hasToken: true, tokenLast4: "wxyz" } });
    expect(sel("github").value).toBe("own");
    expect(values("github")).toEqual(["default", "own", "new"]);
    expect(sel("github").selectedOptions[0]!.textContent).toBe("This project's own API key (····wxyz)");
    expect(hintOf(sel("github")).join(" ")).toContain("becomes a connection when you save");
    await click("save");
    const d = put(calls).destination;
    expect(d.owner, "control: the GitHub destination was sent").toBe("o");
    expect(d).not.toHaveProperty("connection");
    expect(d).not.toHaveProperty("token");
  });

  it("a project without its own token offers no own-token option", async () => {
    await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r" } });
    expect(values("github"), "control: the select rendered").toContain("default");
    expect(values("github")).not.toContain("own");
  });

  it("a project whose connection was removed shows it as missing, with an error on the select, and can still save", async () => {
    const calls = await mount(linear({ connection: "gonegonego", teamId: "T-stored" }));
    expect(sel("linear").value).toBe("gonegonego");
    expect(sel("linear").selectedOptions[0]!.textContent).toBe("Disconnected connection (choose another)");
    expect(sel("linear").getAttribute("aria-invalid")).toBe("true");
    expect(hintOf(sel("linear"))).toEqual(["The connection this project filed through was disconnected. Choose another, or connect a new one."]);
    // A key that is gone has no teams to ask for: the stored ids stay typed.
    expect(teamCalls(calls)).toEqual([]);
    expect($("teamId").tagName).toBe("INPUT");
    expect($("teamId").value).toBe("T-stored");
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: "T-stored", connection: "gonegonego" });
  });

  it("choosing another connection clears the missing-key error", async () => {
    await mount(linear({ connection: "gonegonego" }));
    expect(sel("linear").getAttribute("aria-invalid"), "control: the error was shown").toBe("true");
    choose("linear-connection", "default");
    expect(sel("linear").hasAttribute("aria-invalid")).toBe(false);
    expect(hintOf(sel("linear"))[0]).toMatch(/^A connection is a tracker account you've added an API key for/);
  });

  it("changing connection reloads teams from it, and focus stays on the select", async () => {
    const calls = await mount(linear());
    expect(texts("teamId"), "control: the first list is default's").toEqual(["Choose a team", "Alpha (ALP)"]);
    sel("linear").focus();
    choose("linear-connection", "bbbbbbbbbb");
    await flush();
    expect(teamCalls(calls)).toEqual(["default/teams", "bbbbbbbbbb/teams"]);
    expect(texts("teamId")).toEqual(["Choose a team", "Zeta (ZET)"]);
    expect(document.activeElement).toBe(sel("linear"));
  });

  it("only the last choice's teams are drawn, however the answers arrive", async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    // Client B's answer is held back until after the operator has gone back to Acme.
    await mount(linear(), { hold: { bbbbbbbbbb: slow } });
    choose("linear-connection", "bbbbbbbbbb");
    choose("linear-connection", "default");
    await flush();
    expect(texts("teamId"), "control: Acme's teams are drawn").toEqual(["Choose a team", "Alpha (ALP)"]);
    release();
    await flush();
    expect(texts("teamId")).toEqual(["Choose a team", "Alpha (ALP)"]);
  });

  it("choosing Connect another drops a team answer still on its way", async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    const calls = await mount(linear(), { hold: { bbbbbbbbbb: slow } });
    choose("linear-connection", "bbbbbbbbbb");
    choose("linear-connection", "new");
    await flush();
    expect(teamCalls(calls), "control: Client B's teams were asked for").toEqual(["default/teams", "bbbbbbbbbb/teams"]);
    release();
    await flush();
    expect(texts("teamId")).toEqual(["Choose a team", "Alpha (ALP)"]);
    expect($("linear-connect-inline").hidden, "the form stays open").toBe(false);
  });

  it("an id typed by hand survives a change of connection", async () => {
    await mount(linear());
    await click("linear-manual");
    $("teamId").value = "T-typed";
    choose("linear-connection", "bbbbbbbbbb");
    await flush();
    expect($("teamId").value).toBe("T-typed");
  });

  it("a stored team the new connection cannot see stays as stored, never re-pointed", async () => {
    const calls = await mount(linear({ teamId: ALPHA.id }));
    expect($<HTMLSelectElement>("teamId").value, "control: Alpha is chosen from default's list").toBe(ALPHA.id);
    choose("linear-connection", "bbbbbbbbbb");
    await flush();
    expect($("teamId").tagName).toBe("INPUT");
    expect($("teamId").value).toBe(ALPHA.id);
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: ALPHA.id, connection: "bbbbbbbbbb" });
  });
});

describe("connecting a key in place", () => {
  it("connect another, inline, then selects it", async () => {
    const calls = await mount(linear());
    expect($("linear-connect-inline").hidden, "control: the form starts hidden").toBe(true);
    choose("linear-connection", "new");
    expect($("linear-connect-inline").hidden).toBe(false);
    expect($("linear-connect-inline").querySelector("#pc-linear-token")).not.toBeNull();
    $("pc-linear-token").value = "lin_new";
    await click("pc-linear-connect");
    await flush();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toMatch(/\/admin\/api\/integrations\/linear$/);
    expect(JSON.parse(post.body!)).toEqual({ token: "lin_new" });
    expect(sel("linear").value).toBe("cccccccccc");
    expect(values("linear")).toEqual(["default", "bbbbbbbbbb", "cccccccccc", "new"]);
    expect($("linear-connect-inline").hidden).toBe(true);
    expect(document.activeElement).toBe(sel("linear"));
    expect(teamCalls(calls)).toEqual(["default/teams", "cccccccccc/teams"]);
    expect(texts("teamId")).toEqual(["Choose a team", "Cee (CEE)"]);
    await click("save");
    expect(put(calls).destination.connection).toBe("cccccccccc");
  });

  it("a failed connect shows the field's error and changes nothing else", async () => {
    const calls = await mount(linear(), { post: { status: 400, body: { error: "auth failed" } } });
    choose("linear-connection", "new");
    $("pc-linear-token").value = "lin_bad";
    await click("pc-linear-connect");
    await flush();
    expect(calls.some((c) => c.method === "POST"), "control: the key was sent").toBe(true);
    expect(hintOf($("pc-linear-token"))).toContain(MESSAGES["auth failed"]);
    expect(sel("linear").value).toBe("new");
    expect(values("linear")).toEqual(["default", "bbbbbbbbbb", "new"]);
    expect($("linear-connect-inline").hidden).toBe(false);
    expect(teamCalls(calls)).toEqual(["default/teams"]);
    expect(puts(calls)).toEqual([]);
  });

  it("an unchecked Linear key is selected with a neutral note saying so", async () => {
    await mount(linear(), { post: { body: { connection: NEW_C, verified: false } } });
    choose("linear-connection", "new");
    $("pc-linear-token").value = "lin_new";
    await click("pc-linear-connect");
    await flush();
    expect(sel("linear").value).toBe("cccccccccc");
    expect($("linear-connection-msg").textContent).toContain("saved without being checked");
  });

  it("the unchecked-key note arrives in a region that was already on the page, empty", async () => {
    await mount(linear(), { post: { body: { connection: NEW_C, verified: false } } });
    choose("linear-connection", "new");
    $("pc-linear-token").value = "lin_new";
    // What the region held when it was first inserted. A live region filled in the same tick as
    // it is created is not announced; the observer runs after that tick's synchronous writes.
    const seen: (string | null)[] = [];
    const obs = new MutationObserver(() => {
      const m = document.getElementById("linear-connection-msg");
      if (m && !seen.length) seen.push(m.textContent);
    });
    obs.observe($("linear-connection-box"), { childList: true, subtree: true });
    await click("pc-linear-connect");
    await flush();
    obs.disconnect();
    expect(seen, "the region was never re-rendered").toEqual([""]);
    expect($("linear-connection-msg").textContent).toContain("saved without being checked");
    expect($("linear-connection-msg").getAttribute("role")).toBe("status");
  });

  it("a checked key adds no note", async () => {
    await mount(linear());
    choose("linear-connection", "new");
    $("pc-linear-token").value = "lin_new";
    await click("pc-linear-connect");
    await flush();
    expect(sel("linear").value, "control: the key was connected").toBe("cccccccccc");
    expect($("linear-connection-msg").textContent).toBe("");
  });

  it("choosing a connection again hides the connect form", async () => {
    await mount(linear());
    choose("linear-connection", "new");
    expect($("linear-connect-inline").hidden, "control: the form was shown").toBe(false);
    choose("linear-connection", "default");
    expect($("linear-connect-inline").hidden).toBe(true);
  });

  it("GitLab sends the project's host with the key, and none when the host is blank", async () => {
    const gl = { ...base, destination: { kind: "gitlab", projectId: "acme/web", host: "gitlab.acme.test" } };
    let calls = await mount(gl, { post: { body: { connection: { id: "gggggggggg", last4: "1234", projects: [] } } } });
    choose("gitlab-connection", "new");
    $("pc-gitlab-token").value = "glpat-x";
    await click("pc-gitlab-connect");
    await flush();
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ token: "glpat-x", host: "gitlab.acme.test" });

    calls = await mount({ ...gl, destination: { kind: "gitlab", projectId: "acme/web" } }, { post: { body: { connection: { id: "gggggggggg", last4: "1234", projects: [] } } } });
    choose("gitlab-connection", "new");
    $("pc-gitlab-token").value = "glpat-x";
    await click("pc-gitlab-connect");
    await flush();
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ token: "glpat-x" });
  });

  it("GitHub sends no host, even with a GitLab host filled in", async () => {
    const calls = await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r" } }, { post: { body: { connection: { id: "hhhhhhhhhh", last4: "1234", projects: [] } } } });
    $("glHost").value = "gitlab.acme.test";
    choose("github-connection", "new");
    $("pc-github-token").value = "ghp_x";
    await click("pc-github-connect");
    await flush();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toMatch(/\/integrations\/github$/);
    expect(JSON.parse(post.body!)).toEqual({ token: "ghp_x" });
    expect(sel("github").value).toBe("hhhhhhhhhh");
  });

  it("no connection shows the connect form, not a select", async () => {
    const calls = await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r" } }, { integrations: { body: { linear: { connections: [DEFAULT] }, github: { connections: [] }, gitlab: { connections: [GL] } } } });
    expect(sel("linear"), "control: a tracker with a connection has its select").not.toBeNull();
    expect(sel("github")).toBeNull();
    expect($("dest-github").querySelector("select")).toBeNull();
    const inline = $("github-connect-inline");
    expect(inline.hidden).toBe(false);
    expect(inline.querySelector("#pc-github-token")).not.toBeNull();
    expect($("dest-github").textContent).toContain("GitHub isn't connected yet");
    // Connecting there turns the block into the select, with the new key chosen.
    $("pc-github-token").value = "ghp_x";
    await click("pc-github-connect");
    await flush();
    expect(sel("github").value).toBe("cccccccccc");
    expect(values("github")).toEqual(["cccccccccc", "new"]);
    await click("save");
    expect(put(calls).destination.connection).toBe("cccccccccc");
  });

  it("with no connection and nothing connected, the save names none", async () => {
    const calls = await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r" } }, { integrations: { body: { linear: { connections: [DEFAULT] }, github: { connections: [] }, gitlab: { connections: [] } } } });
    await click("save");
    expect(put(calls).destination.owner, "control: the save went").toBe("o");
    expect(put(calls).destination).not.toHaveProperty("connection");
  });

  it("a list that loads says nothing about loading", async () => {
    await mount(linear());
    expect(sel("linear"), "control: the select rendered").not.toBeNull();
    for (const k of ["linear", "github", "gitlab"]) expect($(`${k}-connection-box`).textContent).not.toContain(UNKNOWN);
    expect(document.body.textContent).not.toContain(UNKNOWN);
  });

  it("an answer that lists no connections for a tracker is unknown too, and says so there only", async () => {
    await mount(linear(), { integrations: { body: { linear: { connections: [DEFAULT] }, github: {}, gitlab: { connections: [GL] } } } });
    expect(sel("linear"), "control: Linear's list loaded").not.toBeNull();
    expect($("github-connection-box").textContent).toContain(UNKNOWN);
    expect($("linear-connection-box").textContent).not.toContain(UNKNOWN);
    expect($("gitlab-connection-box").textContent).not.toContain(UNKNOWN);
  });

  it("an unreadable list of connections shows neither a select nor a form, and the save names none", async () => {
    const calls = await mount(linear({ connection: "bbbbbbbbbb" }), { integrations: { status: 500, body: { error: "boom" } } });
    expect($("dest-linear"), "control: the page rendered").not.toBeNull();
    for (const k of ["linear", "github", "gitlab"]) {
      expect(sel(k)).toBeNull();
      expect($("dest-" + k).querySelector("[id^='pc-']")).toBeNull();
    }
    // Each block says the list did not load, in place of the control.
    for (const k of ["linear", "github", "gitlab"]) {
      expect($(`${k}-connection-box`).querySelector(".ds-note")?.textContent).toBe(UNKNOWN);
    }
    // The teams still come from the project's own connection.
    expect(teamCalls(calls)).toEqual(["bbbbbbbbbb/teams"]);
    await click("save");
    expect(put(calls).destination.kind, "control: the save went").toBe("linear");
    expect(put(calls).destination).not.toHaveProperty("connection");
  });

  it("the repository fields have no token field: a key goes through the connect form", async () => {
    await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r" } });
    expect($("ghRepo"), "control: the GitHub fields rendered").not.toBeNull();
    expect($("glProject"), "control: the GitLab fields rendered").not.toBeNull();
    expect($("ghToken")).toBeNull();
    expect($("glToken")).toBeNull();
    expect(document.querySelector('#dest-github input[type="password"], #dest-gitlab input[type="password"]'), "no token field outside a connect form").toBeNull();
  });
});

describe("the save", () => {
  it("save with new selected and nothing connected is refused in place", async () => {
    const calls = await mount(linear());
    choose("linear-connection", "new");
    await click("save");
    expect(puts(calls)).toEqual([]);
    expect(sel("linear").getAttribute("aria-invalid")).toBe("true");
    expect(hintOf(sel("linear"))).toEqual(["Connect an API key or choose a connection first."]);
    expect(document.activeElement).toBe(sel("linear"));
  });

  it("new selected on a tracker the project does not use does not stop the save", async () => {
    const calls = await mount(linear());
    choose("github-connection", "new");
    await click("save");
    // The save went (the page has moved on to Projects), naming Linear's choice, not GitHub's.
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: "", connection: "default" });
  });

  it("a save refused because the connection is gone puts the error on the select", async () => {
    await mount(linear({ connection: "bbbbbbbbbb" }), { put: { status: 400, body: { error: "connection not found" } } });
    await click("save");
    expect(sel("linear").getAttribute("aria-invalid")).toBe("true");
    expect(hintOf(sel("linear"))).toEqual([MESSAGES["connection not found"]]);
    expect(document.activeElement).toBe(sel("linear"));
  });

  it("a save refused at the project limit names the host's plans", async () => {
    await mount(linear({ connection: "bbbbbbbbbb" }), { put: { status: 403, body: { error: "project limit reached" } }, plans: { limited: "the free plan", full: "Pro" } });
    await click("save");
    expect($<HTMLElement>("msg").textContent).toBe("You've reached the number of projects the free plan covers. Delete a project to add another, or go Pro.");
  });

  it("a save refused at the project limit, on a host that names no plans, says so plainly", async () => {
    await mount(linear({ connection: "bbbbbbbbbb" }), { put: { status: 403, body: { error: "project limit reached" } } });
    await click("save");
    expect($<HTMLElement>("msg").textContent).toBe(MESSAGES["project limit reached"]);
  });

  it("switching tracker sends the new tracker's connection", async () => {
    const calls = await mount(linear({ connection: "bbbbbbbbbb" }));
    $("destKind-gitlab").click();
    $("glProject").value = "acme/web";
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "gitlab", projectId: "acme/web", labels: [], assignees: [], connection: "default" });
  });
});


// Sign-in exists only for Linear on a relay with a Linear app, so only there do the hints say
// "signed in to".
describe("the Connection hints", () => {
  const LINKED = { linear: { connections: [DEFAULT, CLIENT_B] }, github: { connections: [GH] }, gitlab: { connections: [GL] } };
  it("name a sign-in for Linear when the relay has a Linear app, and only a key otherwise", async () => {
    await mount(linear({ connection: "bbbbbbbbbb" }), { integrations: { body: { ...LINKED, linearOAuth: true } } });
    expect(hintOf(sel("linear"))[0]).toMatch(/^A connection is a tracker account you've signed in to or added an API key for/);
    choose("linear-connection", "new");
    expect(hintOf(sel("linear"))[0]).toMatch(/^Sign in to, or add an API key for, a different Linear account/);
  });
  it("never name a sign-in for GitHub, even when Linear has one", async () => {
    await mount({ ...base, destination: { kind: "github", owner: "o", repo: "r" } }, { integrations: { body: { ...LINKED, linearOAuth: true } } });
    expect(hintOf(sel("github"))[0]).toMatch(/^A connection is a tracker account you've added an API key for/);
    choose("github-connection", "new");
    expect(hintOf(sel("github"))[0]).toMatch(/^Add an API key for a different GitHub account/);
  });
});
