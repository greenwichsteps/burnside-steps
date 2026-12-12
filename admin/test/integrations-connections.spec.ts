import { describe, it, expect, vi, afterEach } from "vitest";

// Integrations lists each connection (key) a tracker holds. With one, the section shows that key
// with Add another and Rename; with two or more, each key is a row of its own that says which
// projects file through it. Every assertion is scoped to the row or section it is about.

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, upgradeHint: "", buildSnippet: (p: string) => p };

type Reply = { status?: number; body?: unknown };
/** `METHOD path` routes, matched on the URL's end; every call is recorded for inspection. */
function stubRoutes(routes: Record<string, Reply | ((init?: RequestInit) => Reply)>) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    calls.push({ method, url: String(url), body: init?.body as string | undefined });
    const hit = Object.entries(routes).find(([k]) => { const [m, path] = k.split(" "); return m === method && String(url).endsWith(path!); });
    const r = typeof hit?.[1] === "function" ? hit[1](init) : hit?.[1] ?? {};
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  return calls;
}

async function mount() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const { renderIntegrations } = await import("../panel");
  await renderIntegrations(HOST as never);
}

const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const $ = (id: string) => document.getElementById(id)!;
const focused = () => (document.activeElement as HTMLElement | null)?.id;
const section = (kind: string) => document.getElementById(`sec-${kind}-title`)!.closest("section")!;
const rows = (kind = "linear") => [...section(kind).querySelectorAll<HTMLElement>(`ul[aria-label$="connections"] > li`)];
const none = { connections: [] };
const ADDED = Date.UTC(2026, 10, 24, 12);

const ACME = { id: "default", name: "Acme", last4: "abcd", viewer: "Jane Doe", addedAt: ADDED, projects: ["web"] };
const CLIENT_B = { id: "bbbbbbbbbb", name: "Client B", last4: "wxyz", addedAt: ADDED, projects: [] as string[] };
const PROJECTS = { body: { projects: [
  { id: "web", name: "Web", destination: { kind: "linear", teamId: "T" } },
  { id: "docs", name: "Docs", destination: { kind: "linear", teamId: "T", connection: "cccccccccc" } },
] } };
const integrations = (linear: unknown[]) => ({ body: { linear: { connections: linear }, github: none, gitlab: none } });

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("one connection", () => {
  it("one connection: its buttons, badge and status line, and no rows", async () => {
    stubRoutes({ "GET /integrations": integrations([{ ...ACME, name: undefined }]), "GET /projects": PROJECTS });
    await mount();
    const lin = section("linear");
    const ids = [...lin.querySelectorAll("button")].map((b) => b.id).sort();
    expect(ids).toEqual(["linear-add", "linear-check", "linear-disconnect", "linear-rename", "linear-replace"]);
    const badge = lin.querySelector(".ds-badge")!;
    expect(badge.textContent).toBe("Connected");
    expect(badge.parentElement!.querySelector("h2")!.id, "the badge is not on the heading's line").toBe("sec-linear-title");
    // The status line, word for word, for a key with no name.
    expect($("linear-status").textContent).toBe("Connected to Linear as Jane Doe since Nov 24, 2026");
    expect(rows(), "one key is listed as rows").toHaveLength(0);
    expect(section("github").querySelector("#github-add"), "control: an unconnected tracker offers the connect form, not Add another").toBeNull();
    expect(section("github").querySelector("#github-connect")).not.toBeNull();
  });

  it("a named key says its name in the status line", async () => {
    stubRoutes({ "GET /integrations": integrations([ACME]), "GET /projects": PROJECTS });
    await mount();
    expect($("linear-status").textContent).toBe("Connected to Acme as Jane Doe since Nov 24, 2026");
  });

  it("Disconnect names the projects that stop filing, and removes this connection by id", async () => {
    const calls = stubRoutes({ "GET /integrations": integrations([ACME]), "GET /projects": PROJECTS, "DELETE /integrations/linear/default": { body: { ok: true } } });
    await mount();
    $("linear-disconnect").click();
    const ask = $("linear-disconnect-consequence").textContent!;
    expect(ask).toContain("Web");
    expect(ask, "a project on another connection was named").not.toContain("Docs");
    $("linear-disconnect-confirm").click();
    await flush();
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/admin/api/integrations/linear/default"]);
  });

  it("an environment key can be renamed and replaced, and offers no Disconnect", async () => {
    stubRoutes({ "GET /integrations": integrations([{ id: "default", last4: "abcd", fromEnv: true, projects: [] }]), "GET /projects": PROJECTS });
    await mount();
    const lin = section("linear");
    expect(lin.querySelector("#linear-rename"), "Rename is offered on the environment key").not.toBeNull();
    expect(lin.querySelector("#linear-replace"), "Replace is offered on the environment key").not.toBeNull();
    expect(lin.querySelector("#linear-disconnect")).toBeNull();
  });
});

describe("two or more connections", () => {
  it("two connections list each with the projects using them", async () => {
    stubRoutes({ "GET /integrations": integrations([ACME, CLIENT_B]), "GET /projects": PROJECTS });
    await mount();
    const [a, b] = rows();
    expect(rows()).toHaveLength(2);
    expect(a!.textContent).toContain("Acme (Jane Doe)");
    expect(a!.textContent).toContain("····abcd");
    expect(a!.textContent).toContain("Nov 24, 2026");
    expect(a!.textContent).toContain("Used by: Web");
    expect(a!.textContent, "the used key says it is unused").not.toContain("Not used by any project");
    expect(b!.textContent).toContain("Client B");
    expect(b!.textContent).toContain("····wxyz");
    expect(b!.textContent).toContain("Not used by any project");
    expect(b!.textContent, "the unused key names a project").not.toContain("Used by");
    // Each row carries its own actions; Linear's include Check again.
    expect([...b!.querySelectorAll("button")].map((x) => x.id).sort()).toEqual(["linear-bbbbbbbbbb-check", "linear-bbbbbbbbbb-disconnect", "linear-bbbbbbbbbb-rename", "linear-bbbbbbbbbb-replace"]);
    expect(section("linear").querySelector("#linear-add"), "Add another sits under the list").not.toBeNull();
    expect(section("linear").querySelector("#linear-disconnect"), "the one-key Disconnect is shown beside a list").toBeNull();
  });

  it("Disconnect names the projects that stop filing", async () => {
    const calls = stubRoutes({ "GET /integrations": integrations([ACME, CLIENT_B]), "GET /projects": PROJECTS, "DELETE /integrations/linear/default": { body: { ok: true } } });
    await mount();
    $("linear-default-disconnect").click();
    const ask = $("linear-default-disconnect-consequence").textContent!;
    expect(ask).toContain("Web");
    expect(ask).toContain("stop");
    $("linear-default-disconnect-keep").click();
    $("linear-bbbbbbbbbb-disconnect").click();
    const other = $("linear-bbbbbbbbbb-disconnect-consequence").textContent!;
    expect(other, "a project was named for a key nothing uses").not.toContain("Web");
    expect(other).toContain("No project");
    $("linear-bbbbbbbbbb-disconnect-keep").click();
    expect(calls.some((c) => c.method === "DELETE"), "it removed on the first click").toBe(false);
    $("linear-default-disconnect").click();
    $("linear-default-disconnect-confirm").click();
    await flush();
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/admin/api/integrations/linear/default"]);
  });

  it("each row's buttons say which key they act on", async () => {
    stubRoutes({ "GET /integrations": integrations([ACME, CLIENT_B]), "GET /projects": PROJECTS });
    await mount();
    const describedBy = (id: string) => {
      const ref = $(id).getAttribute("aria-describedby");
      expect(ref, `${id} describes nothing`).toBeTruthy();
      return ref!.split(/\s+/).map((r) => document.getElementById(r)!.textContent!.trim()).join(" ");
    };
    expect(describedBy("linear-default-disconnect")).toContain("Acme");
    expect(describedBy("linear-bbbbbbbbbb-disconnect")).toContain("Client B");
    expect(describedBy("linear-default-disconnect"), "both Disconnect buttons describe the same key").not.toContain("Client B");
    for (const b of ["check", "rename", "replace"]) expect(describedBy(`linear-bbbbbbbbbb-${b}`), b).toContain("Client B");
  });

  it("Keep it leaves the row's other buttons working", async () => {
    const calls = stubRoutes({ "GET /integrations": integrations([ACME, CLIENT_B]), "GET /projects": PROJECTS, "POST /integrations/linear/default/test": { body: { ok: true } } });
    await mount();
    $("linear-default-disconnect").click();
    $("linear-default-disconnect-keep").click();
    expect(document.getElementById("linear-default-check"), "control: Keep it put the buttons back").not.toBeNull();
    $("linear-default-check").click();
    await flush();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url), "Check again was dead after Keep it").toEqual(["/admin/api/integrations/linear/default/test"]);
    $("linear-default-rename").click();
    expect(document.getElementById("linear-default-name"), "Rename was dead after Keep it").not.toBeNull();
  });

  it("removing a stored key with the environment key behind it says filing returns to LINEAR_TOKEN", async () => {
    stubRoutes({ "GET /integrations": integrations([{ ...ACME, envFallback: true }, CLIENT_B]), "GET /projects": PROJECTS });
    await mount();
    $("linear-default-disconnect").click();
    const ask = $("linear-default-disconnect-consequence").textContent!;
    expect(ask).toContain("Linear will go back to the API key set in LINEAR_TOKEN.");
    expect(ask, "the projects were told they stop filing").not.toMatch(/stop/);
    $("linear-default-disconnect-keep").click();
    $("linear-bbbbbbbbbb-disconnect").click();
    expect($("linear-bbbbbbbbbb-disconnect-consequence").textContent, "control: only the env-backed key mentions LINEAR_TOKEN").not.toContain("LINEAR_TOKEN");
  });

  it("an environment key's row offers Check again, Rename and Replace key, not Disconnect", async () => {
    stubRoutes({ "GET /integrations": integrations([{ id: "default", last4: "abcd", fromEnv: true, projects: ["web"] }, CLIENT_B]), "GET /projects": PROJECTS });
    await mount();
    const [env, other] = rows();
    expect([...env!.querySelectorAll("button")].map((x) => x.id).sort()).toEqual(["linear-default-check", "linear-default-rename", "linear-default-replace"]);
    expect(env!.textContent).toContain("LINEAR_TOKEN");
    expect(other!.querySelector("#linear-bbbbbbbbbb-disconnect"), "control: a stored key's row has Disconnect").not.toBeNull();
  });

  it("Replace key puts the new token on that connection", async () => {
    const calls = stubRoutes({ "GET /integrations": integrations([ACME, CLIENT_B]), "GET /projects": PROJECTS, "PUT /integrations/linear/bbbbbbbbbb": { body: { connection: CLIENT_B } } });
    await mount();
    $("linear-bbbbbbbbbb-replace").click();
    const field = $("linear-bbbbbbbbbb-linear-token") as HTMLInputElement;
    expect(focused()).toBe(field.id);
    field.value = "lin_new";
    $("linear-bbbbbbbbbb-linear-connect").click();
    await flush();
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.url}`)).toEqual(["PUT /admin/api/integrations/linear/bbbbbbbbbb"]);
    expect(JSON.parse(writes[0]!.body!)).toEqual({ token: "lin_new" });
    expect(focused(), "focus goes to the replaced key's row").toBe("linear-bbbbbbbbbb-status");
  });

  // Replace key's confirmation names the projects that will file with the new API key. A key
  // nothing uses is replaced at once (the test above is that control).
  describe("Replace key on a key projects use", () => {
    const routes = (put: Reply | ((init?: RequestInit) => Reply) = { body: { connection: ACME } }) => stubRoutes({ "GET /integrations": integrations([{ ...ACME, projects: ["web", "docs"] }, CLIENT_B]), "GET /projects": PROJECTS, "PUT /integrations/linear/default": put });
    const open = (token = "lin_new") => {
      $("linear-default-replace").click();
      ($("linear-default-linear-token") as HTMLInputElement).value = token;
      $("linear-default-linear-connect").click();
    };
    const puts = (calls: ReturnType<typeof stubRoutes>) => calls.filter((c) => c.method === "PUT");

    it("asks first, naming those projects", async () => {
      const calls = routes();
      await mount();
      open();
      await flush();
      expect(puts(calls), "it replaced on the first press").toEqual([]);
      const ask = $("linear-default-linear-connect-consequence").textContent!;
      expect(ask).toBe("Web and Docs will file with the new API key.");
      expect(focused(), "focus lands on the safe choice").toBe("linear-default-linear-connect-keep");
      expect($("linear-default-linear-connect-confirm").textContent).toBe("Use the new API key");
      // control: the other row's Replace is not asking anything
      expect(document.getElementById("linear-bbbbbbbbbb-linear-connect-consequence")).toBeNull();
    });

    it("Keep it sends nothing and puts focus back on Connect, with the key still typed", async () => {
      const calls = routes();
      await mount();
      open();
      $("linear-default-linear-connect-keep").click();
      await flush();
      expect(puts(calls)).toEqual([]);
      expect(focused()).toBe("linear-default-linear-connect");
      expect(($("linear-default-linear-token") as HTMLInputElement).value).toBe("lin_new");
      // control: asking again and confirming does send it, so the empty list above is not vacuous
      $("linear-default-linear-connect").click();
      $("linear-default-linear-connect-confirm").click();
      await flush();
      expect(puts(calls)).toHaveLength(1);
    });

    it("confirming sends the key to that connection and focuses its row", async () => {
      const calls = routes();
      await mount();
      open();
      ($("linear-default-linear-token") as HTMLInputElement).value = "lin_newer";
      $("linear-default-linear-connect-confirm").click();
      await flush();
      expect(puts(calls).map((c) => c.url)).toEqual(["/admin/api/integrations/linear/default"]);
      expect(JSON.parse(puts(calls)[0]!.body!), "the key is read at the confirming press").toEqual({ token: "lin_newer" });
      expect(focused()).toBe("linear-default-status");
    });

    it("a refused key says why and keeps the question open", async () => {
      routes({ status: 400, body: { error: "auth failed" } });
      await mount();
      open();
      $("linear-default-linear-connect-confirm").click();
      await flush();
      expect($("linear-default-linear-connect-msg").textContent).toContain("That API key was rejected.");
      expect(document.getElementById("linear-default-linear-connect-confirm"), "the question closed on a refusal").not.toBeNull();
    });

    it("escapes the projects' names", async () => {
      stubRoutes({ "GET /integrations": integrations([{ ...ACME, projects: ["web"] }, CLIENT_B]), "GET /projects": { body: { projects: [{ id: "web", name: "<img src=x onerror=alert(1)>" }] } } });
      await mount();
      open();
      const ask = $("linear-default-linear-connect-consequence");
      expect(ask.querySelector("img")).toBeNull();
      expect(ask.textContent).toBe("<img src=x onerror=alert(1)> will file with the new API key.");
    });
  });

  it("Check again tests that connection", async () => {
    const calls = stubRoutes({ "GET /integrations": integrations([ACME, CLIENT_B]), "GET /projects": PROJECTS, "POST /integrations/linear/bbbbbbbbbb/test": { body: { ok: true, viewer: "Ana" } } });
    await mount();
    $("linear-bbbbbbbbbb-check").click();
    await flush();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/admin/api/integrations/linear/bbbbbbbbbb/test"]);
    expect(rows()[1]!.querySelector(".ds-message--success")!.textContent).toContain("Ana");
    expect(rows()[1]!.textContent, "the row's label names the account it just reported").toContain("Client B (Ana)");
    expect(rows()[0]!.querySelector(".ds-message--success"), "the message went to the other row").toBeNull();
  });
});

describe("adding and renaming", () => {
  it("add another posts a new connection and re-renders it", async () => {
    let added = false;
    const calls = stubRoutes({
      "GET /integrations": () => integrations(added ? [ACME, CLIENT_B] : [ACME]),
      "GET /projects": PROJECTS,
      "POST /integrations/linear": () => { added = true; return { body: { connection: CLIENT_B } }; },
    });
    await mount();
    expect(rows(), "control: one key starts as the single layout").toHaveLength(0);
    $("linear-add").click();
    const field = $("add-linear-token") as HTMLInputElement;
    expect(focused()).toBe("add-linear-token");
    field.value = "lin_second";
    $("add-linear-connect").click();
    await flush();
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /admin/api/integrations/linear"]);
    expect(JSON.parse(writes[0]!.body!)).toEqual({ token: "lin_second" });
    expect(rows()).toHaveLength(2);
    expect(focused(), "focus goes to the new key's row").toBe("linear-bbbbbbbbbb-status");
  });

  it("the first key on an unconnected tracker is posted too", async () => {
    let added = false;
    const calls = stubRoutes({
      "GET /integrations": () => ({ body: { linear: none, github: { connections: added ? [{ id: "default", name: "octocat", last4: "9z8y", projects: [] }] : [] }, gitlab: none } }),
      "GET /projects": PROJECTS,
      "POST /integrations/github": () => { added = true; return { body: { connection: { id: "default", last4: "9z8y", projects: [] } } }; },
    });
    await mount();
    ($("github-token") as HTMLInputElement).value = "ghp_x";
    $("github-connect").click();
    await flush();
    expect(calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.url}`)).toEqual(["POST /admin/api/integrations/github"]);
    expect($("github-status").textContent).toBe("Connected as octocat, with the API key ending 9z8y");
    expect(focused()).toBe("github-status");
  });

  it("rename puts the name", async () => {
    const before = { ...CLIENT_B, name: "Linear ····wxyz" };
    let renamed = false;
    const calls = stubRoutes({
      "GET /integrations": () => integrations([ACME, renamed ? CLIENT_B : before]),
      "GET /projects": PROJECTS,
      "PUT /integrations/linear/bbbbbbbbbb": () => { renamed = true; return { body: { connection: CLIENT_B } }; },
    });
    await mount();
    $("linear-bbbbbbbbbb-rename").click();
    const input = $("linear-bbbbbbbbbb-name") as HTMLInputElement;
    expect(focused()).toBe(input.id);
    // A name the relay made from the last four is not one to edit: the field starts empty, and the
    // row says the tracker's name rather than the last four twice.
    expect(input.value, "the field starts on the relay's fallback name").toBe("");
    expect(rows()[1]!.querySelector("strong")!.textContent, "the row label repeats the last four").toBe("Linear");
    expect(rows()[0]!.querySelector("strong")!.textContent, "control: a real name is the label").toBe("Acme (Jane Doe)");
    expect(input.closest(".ds-field")!.querySelector(".ds-help")!.textContent!.trim(), "the field has no hint").not.toBe("");
    input.value = "Client B";
    $("linear-bbbbbbbbbb-name-save").click();
    await flush();
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.url}`)).toEqual(["PUT /admin/api/integrations/linear/bbbbbbbbbb"]);
    expect(JSON.parse(writes[0]!.body!)).toEqual({ name: "Client B" });
    expect(rows()[1]!.textContent).toContain("Client B");
    expect(focused()).toBe("linear-bbbbbbbbbb-status");
  });

  it("a refused rename marks the name field and keeps the form", async () => {
    stubRoutes({
      "GET /integrations": integrations([ACME]),
      "GET /projects": PROJECTS,
      "PUT /integrations/linear/default": { status: 400, body: { error: "name must be text of at most 100 characters" } },
    });
    await mount();
    $("linear-rename").click();
    ($("linear-name") as HTMLInputElement).value = "x".repeat(101);
    $("linear-name-save").click();
    await flush();
    expect(focused()).toBe("linear-name");
    expect($("linear-name").getAttribute("aria-invalid")).toBe("true");
    expect($("linear-name").closest(".ds-field")!.textContent).toContain("one hundred characters");
  });
});

describe("a connection counts for the first run", () => {
  it("a tracker with one connection counts as connected", async () => {
    vi.resetModules();
    const { firstRunState } = await import("../first-run");
    expect(firstRunState({ gitlab: [{ id: "default", last4: "abcd", projects: [] }] }, []).tracker).toBe(true);
    expect(firstRunState({ linear: [], github: [], gitlab: [] }, []).tracker, "control: no connection is not connected").toBe(false);
  });
});

describe("connections.ts", () => {
  it("labels a connection by its name, else the tracker, with the viewer when it differs", async () => {
    const { connectionLabel } = await import("../connections");
    expect(connectionLabel("linear", { id: "default", last4: "abcd", projects: [] })).toBe("Linear");
    expect(connectionLabel("linear", { id: "default", name: "Acme", viewer: "Jane Doe", last4: "abcd", projects: [] })).toBe("Acme (Jane Doe)");
    expect(connectionLabel("github", { id: "default", name: "octocat", viewer: "octocat", last4: "abcd", projects: [] })).toBe("octocat");
    expect(connectionLabel("gitlab", { id: "x", viewer: "ana", last4: "abcd", projects: [] })).toBe("GitLab (ana)");
  });

  it("loadConnections reads every tracker's list and reports a failed read", async () => {
    stubRoutes({ "GET /integrations": integrations([ACME]) });
    const { loadConnections } = await import("../connections");
    const r = await loadConnections("/admin/api");
    expect(r.ok && r.connections.linear.map((c) => c.id)).toEqual(["default"]);
    expect(r.ok && r.connections.github).toEqual([]);
    stubRoutes({ "GET /integrations": { status: 500, body: {} } });
    expect(await loadConnections("/admin/api")).toEqual({ ok: false, status: 500 });
  });
});

// The summary `finish` answers is fresh; a list fetched beside it may be a minute stale. A field
// the summary leaves out on purpose (needsReconnect when cleared, viewer when Linear named nobody,
// last4 on a sign-in) must not survive from the stale entry. Only `projects`, which a summary never
// carries, comes from the list.
describe("withConnection", () => {
  it("takes every field from the fresh summary, and only projects from the listed entry", async () => {
    const { withConnection } = await import("../connections");
    const stale = { id: "oooooooooo", kind: "oauth", name: "Acme", viewer: "Old Person", last4: "zz99", needsReconnect: true, addedAt: 1, projects: ["p1"] } as never;
    const other = { id: "default", kind: "key", name: "Key", last4: "wxyz", projects: [] } as never;
    const fresh = { id: "oooooooooo", kind: "oauth", name: "Acme", addedAt: 1 } as never;
    const out = withConnection([other, stale], fresh) as unknown as Record<string, unknown>[];
    expect(out[0]).toBe(other);
    expect(out[1]).toEqual({ id: "oooooooooo", kind: "oauth", name: "Acme", addedAt: 1, projects: ["p1"] });
  });
  it("a connection the list has not caught up with is added, with no projects", async () => {
    const { withConnection } = await import("../connections");
    const fresh = { id: "oooooooooo", kind: "oauth", name: "Acme" } as never;
    expect(withConnection([], fresh)).toEqual([{ id: "oooooooooo", kind: "oauth", name: "Acme", projects: [] }]);
  });
});
