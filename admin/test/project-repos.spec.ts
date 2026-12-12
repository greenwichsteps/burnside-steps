import { describe, it, expect, vi, afterEach } from "vitest";
import { MESSAGES } from "../messages";

/**
 * The repository field (GitHub) and the project field (GitLab) stay text inputs, with a
 * `<datalist>` of what the chosen connection can reach: the 100 most recently updated, then, when
 * that list was cut short, a search for typed text that matches none of them. The typed value is
 * always the value, so a path the list does not have still saves as typed.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh. Timers:
 * only setTimeout/clearTimeout are faked (for the 300 ms pause), and `settle` waits on setImmediate,
 * which stays real, so it works with and without fake timers.
 */

type Conn = { id: string; name?: string; last4: string; projects: string[] };
const GH: Conn = { id: "default", name: "GitHub ····9z8y", last4: "9z8y", projects: [] };
const GH2: Conn = { id: "gggggggggg", name: "Client G", last4: "1111", projects: [] };
const GL: Conn = { id: "default", name: "GitLab ····7x6w", last4: "7x6w", projects: [] };
const LIN: Conn = { id: "default", name: "Acme", last4: "a1b2", projects: [] };

type Call = { url: string; method: string; body?: string };
type Reply = { status?: number; body: unknown };
type Repo = { path: string; name: string };
const r = (path: string): Repo => ({ path, name: path.split("/").pop()! });
const ok = (repos: Repo[], truncated = false): Reply => ({ body: { repos, truncated } });

/** The relay's answers, by `<kind>/<connection>/repos<query>` (the query as sent, `?` included). */
type Repos = Record<string, Reply>;
const RECENT: Repos = {
  "github/default/repos": ok([r("acme/web"), r("acme/api")]),
  "github/gggggggggg/repos": ok([r("client-g/site")]),
  "gitlab/default/repos": ok([r("acme/infra")]),
  "github/cccccccccc/repos": ok([r("new-key/repo")]),
};

const HINT = {
  ghTruncated: "Showing your 100 most recently updated repositories. Type to search for others, or type the full path.",
  glTruncated: "Showing your 100 most recently updated projects. Type to search for others.",
  failed: "Couldn't load your repositories. Type the path.",
  rejected: MESSAGES["auth failed"],
  host: "Project lists load only from gitlab.com or a host in GITLAB_ALLOWED_HOSTS. Type the project's path instead.",
  search: "Couldn't search just now. Type the full path.",
};

/** Opens another project's page from the same module, as navigating inside the dashboard does. */
let open: (id: string) => Promise<void>;

async function mount(project: object, o: { repos?: Repos; hold?: Record<string, Promise<void>>; put?: Reply; integrations?: Reply; others?: object[] } = {}) {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const calls: Call[] = [];
  const repos = { ...RECENT, ...o.repos };
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u, method, body: init?.body ? String(init.body) : undefined });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const m = /\/integrations\/((?:github|gitlab)\/[^/]+\/repos(?:\?.*)?)$/.exec(u);
    if (m) {
      await o.hold?.[m[1]!];
      const reply = repos[m[1]!];
      return reply ? json(reply.body, reply.status ?? 200) : json({ error: "connection not found" }, 404);
    }
    if (method === "POST" && /\/integrations\/(github|gitlab)$/.test(u)) return json({ connection: { id: "cccccccccc", last4: "5555", projects: [] } });
    if (/\/integrations\/linear\/[^/]+\/teams$/.test(u)) return json({ teams: [], truncated: false });
    if (/\/integrations$/.test(u)) return json(o.integrations?.body ?? { linear: { connections: [LIN] }, github: { connections: [GH, GH2] }, gitlab: { connections: [GL] } }, o.integrations?.status ?? 200);
    if (u.includes("/entitlements")) return json({ maxProjects: 3 });
    if (method === "PUT") return json(o.put?.body ?? { ok: true }, o.put?.status ?? 200);
    if (u.includes("/projects")) return json({ projects: [project, ...(o.others ?? [])] });
    return json({});
  }));
  const { renderProjectPage } = await import("../project-page");
  const host = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (p: string) => `<script data-project="${p}"></script>` } as never;
  open = (id) => renderProjectPage(host, id);
  await renderProjectPage(host, "acme");
  await settle();
  return calls;
}

const base = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on" };
const github = (extra: object = {}) => ({ ...base, destination: { kind: "github", owner: "old-org", repo: "legacy", ...extra } });
const gitlab = (extra: object = {}) => ({ ...base, destination: { kind: "gitlab", projectId: "acme/infra", ...extra } });
const linear = () => ({ ...base, destination: { kind: "linear", teamId: "" } });

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const choose = (id: string, value: string) => { const s = $<HTMLSelectElement>(id); s.value = value; s.dispatchEvent(new Event("change", { bubbles: true })); };
const type = (id: string, value: string) => { $(id).value = value; $(id).dispatchEvent(new Event("input", { bubbles: true })); };
const change = (id: string, value: string) => { $(id).value = value; $(id).dispatchEvent(new Event("change", { bubbles: true })); };
const click = async (id: string) => { await ($<HTMLButtonElement>(id).onclick as (() => Promise<void>) | null)?.(); };
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((res) => setImmediate(res)); for (let i = 0; i < 40; i++) await Promise.resolve(); };
const repoCalls = (calls: Call[]) => calls.filter((c) => /\/repos(\?|$)/.test(c.url)).map((c) => c.url.replace(/^.*\/integrations\//, ""));
const options = (list: string) => [...$(list).querySelectorAll("option")].map((x) => x.getAttribute("value"));
const put = (calls: Call[]) => JSON.parse(calls.filter((c) => c.method === "PUT")[0]!.body!);
/** The field's hint: its text, whether it is hidden, and whether the field points at it. */
const hint = (field: string) => {
  const el = $(`${field}-hint`);
  return { text: el.textContent, hidden: el.hidden, linked: ($(field).getAttribute("aria-describedby") ?? "").split(/\s+/).includes(`${field}-hint`) };
};
const NO_HINT = { text: "", hidden: true, linked: true };
const fake = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
/** Lets the 300 ms pause run out, then the answer arrive. */
const pause = async (ms = 300) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the suggestions", () => {
  it("a GitHub project loads its connection's repositories once, into the field's datalist", async () => {
    const calls = await mount(github());
    expect(repoCalls(calls)).toEqual(["github/default/repos"]);
    expect($("ghRepo").getAttribute("list")).toBe("ghRepo-list");
    expect($("ghRepo-list").tagName).toBe("DATALIST");
    expect(options("ghRepo-list")).toEqual(["acme/web", "acme/api"]);
    // A complete list says nothing.
    expect(hint("ghRepo")).toEqual(NO_HINT);
  });

  it("a GitLab project loads its connection's projects into its own datalist", async () => {
    const calls = await mount(gitlab());
    expect(repoCalls(calls)).toEqual(["gitlab/default/repos"]);
    expect($("glProject").getAttribute("list")).toBe("glProject-list");
    expect(options("glProject-list")).toEqual(["acme/infra"]);
    expect(options("ghRepo-list"), "GitHub's list is not loaded").toEqual([]);
    expect(hint("glProject")).toEqual(NO_HINT);
  });

  it("a saved path the list does not have stays the value, and saves as it is", async () => {
    const calls = await mount(github());
    expect(options("ghRepo-list"), "control: the list loaded").toEqual(["acme/web", "acme/api"]);
    expect($("ghRepo").value).toBe("old-org/legacy");
    await click("save");
    expect(put(calls).destination).toMatchObject({ kind: "github", owner: "old-org", repo: "legacy", connection: "default" });
  });

  it("changing the connection reloads from it; Connect another sends nothing and empties the list", async () => {
    const calls = await mount(github());
    choose("github-connection", "gggggggggg");
    await settle();
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/gggggggggg/repos"]);
    expect(options("ghRepo-list")).toEqual(["client-g/site"]);
    choose("github-connection", "new");
    await settle();
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/gggggggggg/repos"]);
    expect(options("ghRepo-list")).toEqual([]);
    expect(hint("ghRepo")).toEqual(NO_HINT);
  });

  it("the project's own token gets no list", async () => {
    const calls = await mount(github({ hasToken: true, tokenLast4: "wxyz" }));
    expect($<HTMLSelectElement>("github-connection").value, "control: the own token is chosen").toBe("own");
    expect(repoCalls(calls)).toEqual([]);
    choose("github-connection", "default");
    await settle();
    expect(options("ghRepo-list"), "control: a connection's list loads").toEqual(["acme/web", "acme/api"]);
    choose("github-connection", "own");
    await settle();
    expect(repoCalls(calls)).toEqual(["github/default/repos"]);
    expect(options("ghRepo-list")).toEqual([]);
  });

  it("with the list of connections unknown, the project's connection is asked, and its own token is not", async () => {
    const unknown = { integrations: { status: 500, body: { error: "boom" } } };
    let calls = await mount(github({ connection: "gggggggggg" }), unknown);
    expect($("github-connection"), "control: the connections are unknown").toBeNull();
    expect(repoCalls(calls)).toEqual(["github/gggggggggg/repos"]);
    calls = await mount(github({ hasToken: true, tokenLast4: "wxyz" }), unknown);
    expect(repoCalls(calls)).toEqual([]);
  });

  it("a key connected in place is chosen, and its list loads", async () => {
    const calls = await mount(github());
    choose("github-connection", "new");
    $("pc-github-token").value = "ghp_x";
    await click("pc-github-connect");
    await settle();
    expect($<HTMLSelectElement>("github-connection").value, "control: the new key is chosen").toBe("cccccccccc");
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/cccccccccc/repos"]);
    expect(options("ghRepo-list")).toEqual(["new-key/repo"]);
  });

  it("a connection that was removed gets no list", async () => {
    const calls = await mount(github({ connection: "gonegonego" }));
    expect($<HTMLSelectElement>("github-connection").value, "control: the removed key is shown chosen").toBe("gonegonego");
    expect(repoCalls(calls)).toEqual([]);
    choose("github-connection", "default");
    await settle();
    expect(repoCalls(calls), "control: choosing a real one asks").toEqual(["github/default/repos"]);
  });

  it("a slow answer for the connection just left does not touch the list", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    const calls = await mount(github(), { hold: { "github/gggggggggg/repos": slow } });
    choose("github-connection", "gggggggggg");
    choose("github-connection", "default");
    await settle();
    expect(repoCalls(calls), "control: the slow list was asked for").toEqual(["github/default/repos", "github/gggggggggg/repos", "github/default/repos"]);
    expect(options("ghRepo-list"), "control: default's list is drawn").toEqual(["acme/web", "acme/api"]);
    release();
    await settle();
    expect(options("ghRepo-list")).toEqual(["acme/web", "acme/api"]);
  });

  it("a slow answer arriving after Connect another is chosen is dropped", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    const calls = await mount(github(), { hold: { "github/gggggggggg/repos": slow } });
    choose("github-connection", "gggggggggg");
    choose("github-connection", "new");
    await settle();
    expect(repoCalls(calls), "control: the slow list was asked for").toEqual(["github/default/repos", "github/gggggggggg/repos"]);
    release();
    await settle();
    expect(options("ghRepo-list")).toEqual([]);
  });

  it("no list is asked for while another tracker is chosen; choosing the tracker loads it", async () => {
    const calls = await mount(linear());
    expect($("github-connection"), "control: GitHub has a connection to load from").not.toBeNull();
    choose("github-connection", "gggggggggg");
    change("glHost", "gitlab.acme.test");
    await settle();
    expect(repoCalls(calls)).toEqual([]);
    $("destKind-github").click();
    await settle();
    expect(repoCalls(calls)).toEqual(["github/gggggggggg/repos"]);
    expect(options("ghRepo-list")).toEqual(["client-g/site"]);
    // Going back and forth asks again only for something new.
    $("destKind-linear").click();
    $("destKind-github").click();
    await settle();
    expect(repoCalls(calls)).toEqual(["github/gggggggggg/repos"]);
    $("destKind-gitlab").click();
    await settle();
    expect(repoCalls(calls)).toEqual(["github/gggggggggg/repos", "gitlab/default/repos?host=gitlab.acme.test"]);
  });
});

describe("the hints", () => {
  it("GitHub, cut short", async () => {
    await mount(github(), { repos: { "github/default/repos": ok([r("acme/web")], true) } });
    expect(hint("ghRepo")).toEqual({ text: HINT.ghTruncated, hidden: false, linked: true });
  });

  it("GitLab, cut short", async () => {
    await mount(gitlab(), { repos: { "gitlab/default/repos": ok([r("acme/infra")], true) } });
    expect(hint("glProject")).toEqual({ text: HINT.glTruncated, hidden: false, linked: true });
  });

  it.each([
    ["rate limited", 502], ["network error", 502], ["github repos unavailable", 502], ["connection not found", 404],
  ])("a list that could not load (%s) says to type the path", async (error, status) => {
    await mount(github(), { repos: { "github/default/repos": { status, body: { error } } } });
    expect(hint("ghRepo")).toEqual({ text: HINT.failed, hidden: false, linked: true });
    expect(options("ghRepo-list")).toEqual([]);
  });

  it("a rejected key says so, in the sentence the messages table holds for it, on either tracker", async () => {
    expect(HINT.rejected, "control: the sentence exists and is not the generic hint").toMatch(/rejected/);
    await mount(github(), { repos: { "github/default/repos": { status: 502, body: { error: "auth failed" } } } });
    expect(hint("ghRepo")).toEqual({ text: HINT.rejected, hidden: false, linked: true });
    expect(options("ghRepo-list")).toEqual([]);
    await mount(gitlab(), { repos: { "gitlab/default/repos": { status: 502, body: { error: "auth failed" } } } });
    expect(hint("glProject")).toEqual({ text: HINT.rejected, hidden: false, linked: true });
  });

  it("a 200 without a list could not load either", async () => {
    await mount(gitlab(), { repos: { "gitlab/default/repos": { body: {} } } });
    expect(hint("glProject")).toEqual({ text: HINT.failed, hidden: false, linked: true });
  });

  it("GitLab with a host that is not allowed says where lists come from", async () => {
    const calls = await mount(gitlab({ host: "git.other.test" }), { repos: { "gitlab/default/repos?host=git.other.test": { status: 400, body: { error: "GitLab host is not allow-listed" } } } });
    expect(repoCalls(calls), "control: the host was sent").toEqual(["gitlab/default/repos?host=git.other.test"]);
    expect(hint("glProject")).toEqual({ text: HINT.host, hidden: false, linked: true });
    expect(HINT.host, "the same sentence the messages table holds").toBe(MESSAGES["GitLab host is not allow-listed"]);
  });

  it("a search that failed says to type the full path, and a later one that works takes it back", async () => {
    const calls = await mount(github(), { repos: {
      "github/default/repos": ok([r("acme/web")], true),
      "github/default/repos?q=zz": { status: 502, body: { error: "rate limited" } },
      "github/default/repos?q=qq": ok([r("qq/one")]),
    } });
    fake();
    type("ghRepo", "zz");
    await pause();
    expect(repoCalls(calls), "control: the search went").toContain("github/default/repos?q=zz");
    expect(hint("ghRepo")).toEqual({ text: HINT.search, hidden: false, linked: true });
    expect(options("ghRepo-list"), "the list stays as it was").toEqual(["acme/web"]);
    type("ghRepo", "qq");
    await pause();
    expect(hint("ghRepo")).toEqual({ text: HINT.ghTruncated, hidden: false, linked: true });
    // A failed text can be searched again.
    type("ghRepo", "zz");
    await pause();
    expect(repoCalls(calls).filter((u) => u.endsWith("q=zz"))).toHaveLength(2);
  });

  it("a save error on the field shows, though the hint was hidden, and the keystroke hides it again", async () => {
    await mount(github(), { put: { status: 400, body: { error: "github owner and repo required" } } });
    expect(hint("ghRepo"), "control: the hint starts hidden").toEqual(NO_HINT);
    await click("save");
    expect(hint("ghRepo")).toEqual({ text: MESSAGES["github owner and repo required"], hidden: false, linked: true });
    type("ghRepo", "acme/web");
    expect(hint("ghRepo")).toEqual(NO_HINT);
  });
});

describe("the search", () => {
  const truncated: Repos = {
    "github/default/repos": ok([r("acme/web"), r("acme/api")], true),
    "github/default/repos?q=zz": ok([r("zz-org/zz"), r("acme/web")]),
    "github/default/repos?q=qq": ok([]),
  };

  it("text that matches nothing asks once after the pause, and the answer joins the list without duplicates", async () => {
    const calls = await mount(github(), { repos: truncated });
    fake();
    type("ghRepo", "z");
    type("ghRepo", "zz");
    await pause(299);
    expect(repoCalls(calls), "nothing before the pause runs out").toEqual(["github/default/repos"]);
    await pause(1);
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/default/repos?q=zz"]);
    expect(options("ghRepo-list")).toEqual(["acme/web", "acme/api", "zz-org/zz"]);
  });

  it("the same text is never searched twice for one connection", async () => {
    const calls = await mount(github(), { repos: truncated });
    fake();
    type("ghRepo", "qq");
    await pause();
    expect(repoCalls(calls), "control: the first search went").toEqual(["github/default/repos", "github/default/repos?q=qq"]);
    // qq found nothing, so it still matches nothing: only the memory of it stops a second search.
    type("ghRepo", "q");
    type("ghRepo", "qq");
    await pause();
    type("ghRepo", " QQ ");
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/default/repos?q=qq"]);
  });

  it("text that matches a suggestion, or is under two characters, sends nothing", async () => {
    const calls = await mount(github(), { repos: truncated });
    fake();
    type("ghRepo", "acm");
    await pause();
    type("ghRepo", "ACME/API");
    await pause();
    type("ghRepo", "x");
    await pause();
    type("ghRepo", "");
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos"]);
    // Control: the same page does search for text that matches nothing.
    type("ghRepo", "zz");
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/default/repos?q=zz"]);
  });

  it("text over 100 characters sends no search", async () => {
    const calls = await mount(github(), { repos: truncated });
    fake();
    type("ghRepo", "z".repeat(101));
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos"]);
    // Control: 100 characters is still searched.
    type("ghRepo", "y".repeat(100));
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos", `github/default/repos?q=${"y".repeat(100)}`]);
  });

  it("a complete list is never searched", async () => {
    const calls = await mount(github(), { repos: { ...truncated, "github/default/repos": ok([r("acme/web")]) } });
    expect(options("ghRepo-list"), "control: the list loaded").toEqual(["acme/web"]);
    fake();
    type("ghRepo", "zz");
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos"]);
  });

  it("a newer search drops an older search's late answer", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    const calls = await mount(github(), {
      repos: { ...truncated, "github/default/repos?q=zz": ok([r("old/zz")]), "github/default/repos?q=zzq": ok([r("new/zzq")]) },
      hold: { "github/default/repos?q=zz": slow },
    });
    fake();
    type("ghRepo", "zz");
    await pause();
    type("ghRepo", "zzq");
    await pause();
    expect(repoCalls(calls), "control: both searches went").toEqual(["github/default/repos", "github/default/repos?q=zz", "github/default/repos?q=zzq"]);
    expect(options("ghRepo-list"), "control: the newer answer is drawn").toEqual(["acme/web", "acme/api", "new/zzq"]);
    release();
    await settle();
    expect(options("ghRepo-list")).toEqual(["acme/web", "acme/api", "new/zzq"]);
  });

  it("a search answer arriving after the connection changed is dropped", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    const calls = await mount(github(), { repos: truncated, hold: { "github/default/repos?q=zz": slow } });
    fake();
    type("ghRepo", "zz");
    await pause();
    choose("github-connection", "gggggggggg");
    await settle();
    expect(repoCalls(calls), "control: the search went").toContain("github/default/repos?q=zz");
    expect(options("ghRepo-list"), "control: the new connection's list is drawn").toEqual(["client-g/site"]);
    release();
    await settle();
    expect(options("ghRepo-list")).toEqual(["client-g/site"]);
  });

  it("GitLab typed text that is all digits sends no search; GitHub's still does", async () => {
    const calls = await mount(gitlab(), { repos: { "gitlab/default/repos": ok([r("acme/infra")], true), "gitlab/default/repos?q=zz": ok([r("zz/zz")]) } });
    fake();
    type("glProject", "12345");
    await pause();
    expect(repoCalls(calls)).toEqual(["gitlab/default/repos"]);
    type("glProject", "zz");
    await pause();
    expect(repoCalls(calls), "control: other text is searched").toEqual(["gitlab/default/repos", "gitlab/default/repos?q=zz"]);
    vi.useRealTimers(); document.body.innerHTML = "";
    const gh = await mount(github(), { repos: { "github/default/repos": ok([r("acme/web")], true), "github/default/repos?q=12345": ok([r("acme/12345")]) } });
    fake();
    type("ghRepo", "12345");
    await pause();
    expect(repoCalls(gh)).toEqual(["github/default/repos", "github/default/repos?q=12345"]);
  });

  it("a search whose pause ends after the tracker moved away sends nothing", async () => {
    const calls = await mount(github(), { repos: truncated });
    fake();
    type("ghRepo", "zz");
    await pause(100);
    $("destKind-linear").click();
    await pause(300);
    expect(repoCalls(calls)).toEqual(["github/default/repos"]);
    // Control: the same text, with the tracker still chosen, is searched.
    $("destKind-github").click();
    type("ghRepo", "zz");
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/default/repos?q=zz"]);
  });

  it("GitLab searches with the host", async () => {
    const calls = await mount(gitlab({ host: "gitlab.acme.test" }), { repos: {
      "gitlab/default/repos?host=gitlab.acme.test": ok([r("acme/infra")], true),
      "gitlab/default/repos?host=gitlab.acme.test&q=zz": ok([r("zz/zz")]),
    } });
    fake();
    type("glProject", "zz");
    await pause();
    expect(repoCalls(calls)).toEqual(["gitlab/default/repos?host=gitlab.acme.test", "gitlab/default/repos?host=gitlab.acme.test&q=zz"]);
    expect(options("glProject-list")).toEqual(["acme/infra", "zz/zz"]);
  });
});

describe("the GitLab host", () => {
  it("a changed host reloads with it, and a cleared one without", async () => {
    const calls = await mount(gitlab(), { repos: { "gitlab/default/repos?host=gitlab.acme.test": ok([r("acme/on-prem")]) } });
    expect(repoCalls(calls), "control: the first list has no host").toEqual(["gitlab/default/repos"]);
    change("glHost", " gitlab.acme.test ");
    await settle();
    expect(repoCalls(calls)).toEqual(["gitlab/default/repos", "gitlab/default/repos?host=gitlab.acme.test"]);
    expect(options("glProject-list")).toEqual(["acme/on-prem"]);
    change("glHost", "");
    await settle();
    expect(repoCalls(calls)).toEqual(["gitlab/default/repos", "gitlab/default/repos?host=gitlab.acme.test", "gitlab/default/repos"]);
    expect(options("glProject-list")).toEqual(["acme/infra"]);
  });

  it("a host that is not allowed empties the list and says why", async () => {
    await mount(gitlab(), { repos: { "gitlab/default/repos?host=bad.test": { status: 400, body: { error: "GitLab host is not allow-listed" } } } });
    expect(options("glProject-list"), "control: the first list loaded").toEqual(["acme/infra"]);
    change("glHost", "bad.test");
    await settle();
    expect(options("glProject-list")).toEqual([]);
    expect(hint("glProject")).toEqual({ text: HINT.host, hidden: false, linked: true });
  });
});

describe("another project's page", () => {
  // Every render of the project page uses the same ids, so finding an element by id cannot tell
  // project A's page from project B's.
  const bravo = { ...base, id: "bravo", name: "Bravo", destination: { kind: "github", owner: "b-org", repo: "b-repo", connection: "gggggggggg" } };

  it("a late list answer for the page just left is not drawn on the next one", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    const calls = await mount(github(), { others: [bravo], repos: { "github/default/repos": ok([r("acme/web")], true) }, hold: { "github/default/repos": slow } });
    await open("bravo");
    await settle();
    expect(repoCalls(calls), "control: both lists were asked for").toEqual(["github/default/repos", "github/gggggggggg/repos"]);
    expect($("ghRepo").value, "control: Bravo's page is open").toBe("b-org/b-repo");
    expect(options("ghRepo-list"), "control: Bravo's list is drawn").toEqual(["client-g/site"]);
    release();
    await settle();
    expect(options("ghRepo-list")).toEqual(["client-g/site"]);
    expect(hint("ghRepo")).toEqual(NO_HINT);
  });

  it("a keystroke on the page just left sends no search from the next one", async () => {
    const calls = await mount(github(), { others: [bravo], repos: { "github/default/repos": ok([r("acme/web")], true) } });
    fake();
    type("ghRepo", "zz");
    await open("bravo");
    await settle();
    expect(options("ghRepo-list"), "control: Bravo's list is drawn").toEqual(["client-g/site"]);
    await pause();
    expect(repoCalls(calls)).toEqual(["github/default/repos", "github/gggggggggg/repos"]);
    expect(options("ghRepo-list")).toEqual(["client-g/site"]);
    expect(hint("ghRepo")).toEqual(NO_HINT);
  });

  it("a late search answer for the page just left is not drawn on the next one", async () => {
    let release!: () => void;
    const slow = new Promise<void>((res) => { release = res; });
    const calls = await mount(github(), { others: [bravo], repos: { "github/default/repos": ok([r("acme/web")], true), "github/default/repos?q=zz": ok([r("zz/zz")]) }, hold: { "github/default/repos?q=zz": slow } });
    fake();
    type("ghRepo", "zz");
    await pause();
    expect(repoCalls(calls), "control: the search went").toContain("github/default/repos?q=zz");
    await open("bravo");
    await settle();
    expect(options("ghRepo-list"), "control: Bravo's list is drawn").toEqual(["client-g/site"]);
    release();
    await settle();
    expect(options("ghRepo-list")).toEqual(["client-g/site"]);
    expect(hint("ghRepo")).toEqual(NO_HINT);
  });
});
