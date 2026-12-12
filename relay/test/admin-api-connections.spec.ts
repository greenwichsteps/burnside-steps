// The admin routes for each connection: list, add (named from the key), rename, replace, remove,
// each tracker's test route and Linear's teams route. A connection id from a request is checked
// before it builds any storage key. Also: a project's own token becoming a connection when the
// project is saved, onboarding, and a connection added moments before KV list shows it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache, writeProject, addConnection, getConnectionToken, getProjectConfig, findConnectionByToken } from "../src/config-store";
import { getDestination } from "../src/destinations";
import { DEFAULT_TENANT } from "../src/storage";
import type { DestinationConfig, Env } from "../src/types";
import { req } from "./helpers/adminReq";

type Summary = { id: string; name?: string; last4: string; addedAt?: number; viewer?: string; fromEnv?: boolean; envFallback?: boolean; projects: string[] };
type Listing = Record<"linear" | "github" | "gitlab", { connections: Summary[] }>;

// Records every keyed read and write, so a test can say which keys a request touched.
function spyKV() {
  const kv = fakeKV();
  const touched: string[] = [];
  return {
    kv: {
      ...kv,
      get: (k: string) => { touched.push(k); return kv.get(k); },
      put: (k: string, v: string) => { touched.push(k); return kv.put(k, v); },
      delete: (k: string) => { touched.push(k); return kv.delete(k); },
    },
    touched,
  };
}
function env(kv: unknown = fakeKV(), extra: Record<string, unknown> = {}) {
  return { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length", ...extra } as unknown as Env;
}
async function login(e: Env): Promise<string> {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
}

// Every body any route answered with, so the last test can say none of them carried a token.
const bodies: string[] = [];
async function call(e: Env, cookie: string, path: string, method = "GET", body?: unknown): Promise<{ status: number; json: any }> {
  const res = await handleAdmin(req(`/admin/api${path}`, { method, headers: { Cookie: cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), e);
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, json: JSON.parse(text) };
}
const listing = async (e: Env, c: string) => (await call(e, c, "/integrations")).json as Listing;

// One stub for the three lookups. It rejects when the caller's own AbortSignal fires: a
// `new Request(...)` copy's signal follows the original only through a weak reference, so
// listening on a copy can miss the abort after a GC.
type Who = { linear?: { org?: string; viewer?: string } | number; github?: string | number; gitlab?: string | number; teams?: unknown };
function trackers(who: Who) {
  return vi.fn((url: unknown, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    const u = String(url);
    const reply = (body: unknown, status = 200) => resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    if (u === "https://api.linear.app/graphql") {
      const q = String(JSON.parse(String(init?.body ?? "{}")).query ?? "");
      if (/teams/.test(q)) return reply(who.teams ?? { data: { teams: { pageInfo: { hasNextPage: false }, nodes: [] } } });
      const l = who.linear ?? {};
      if (typeof l === "number") return reply({ errors: [{ message: "no" }] }, l);
      return reply({ data: { viewer: l.viewer ? { name: l.viewer } : {}, organization: l.org ? { name: l.org } : {} } });
    }
    if (u === "https://api.github.com/user") {
      return typeof who.github === "number" ? reply({ message: "Bad credentials" }, who.github) : reply({ login: who.github ?? "" });
    }
    if (u === "https://gitlab.com/api/v4/user") {
      return typeof who.gitlab === "number" ? reply({ message: "401 Unauthorized" }, who.gitlab) : reply({ username: who.gitlab ?? "" });
    }
    reject(new Error(`unexpected fetch ${u}`));
  }));
}

const TOKENS = ["lin_fromenv9999", "lin_rotated7777", "lin_first_aaaa", "lin_second_bbbb", "ghp_project_cccc", "ghp_conn_dddd", "lin_acme_eeee", "ghp_octo_ffff", "lin_named_gggg", "lin_refused_hhhh", "ghp_refused_iiii", "lin_old_jjjj", "lin_new_kkkk", "lin_team_llll", "lin_team2_mmmm", "glpat_nnnn", "ghp_own1", "ghp_same", "ghp_sent2", "ghp_other_zzzz", "glpat_other", "ghp_check_pppp", "glpat_check_qqqq", "glpat_oooo", "ghp_old_llll", "ghp_refused_mmmm"];

beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("GET /integrations", () => {
  it("lists connections with the projects that use them", async () => {
    const e = env(); const c = await login(e);
    const first = await addConnection(e, "linear", { token: "lin_first_aaaa" }, DEFAULT_TENANT);
    const second = await addConnection(e, "linear", { token: "lin_second_bbbb", name: "Client B" }, DEFAULT_TENANT);
    const gh = await addConnection(e, "github", { token: "ghp_conn_dddd" }, DEFAULT_TENANT);
    expect(first.id).toBe("default");
    expect(gh.id).toBe("default");
    // A: a Linear project in flat fields, with no destination, so it resolves to `default`.
    await writeProject(e, "a", { teamId: "T1", origins: [] }, DEFAULT_TENANT);
    // B: a Linear destination naming the second connection.
    await writeProject(e, "b", { teamId: "", origins: [], destination: { kind: "linear", teamId: "T2", connection: second.id } }, DEFAULT_TENANT);
    // C: a GitHub project that stores its own token, so it uses no connection.
    await writeProject(e, "c", { teamId: "", origins: [], destination: { kind: "github", owner: "o", repo: "r", token: "ghp_project_cccc" } }, DEFAULT_TENANT);
    // D: a GitHub project on the default connection, so the github list is not vacuously empty.
    await writeProject(e, "d", { teamId: "", origins: [], destination: { kind: "github", owner: "o", repo: "r" } }, DEFAULT_TENANT);

    const res = await call(e, c, "/integrations");
    expect(res.status).toBe(200);
    const l = res.json as Listing;
    expect(l.linear.connections.map((x) => [x.id, x.projects])).toEqual([["default", ["a"]], [second.id, ["b"]]]);
    expect(l.linear.connections[1]).toMatchObject({ name: "Client B", last4: "bbbb" });
    expect(l.github.connections.map((x) => [x.id, x.projects])).toEqual([["default", ["d"]]]);
    expect(l.gitlab.connections).toEqual([]);
  });
});

describe("POST /integrations/<kind>", () => {
  it("add names the connection from the key", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme", viewer: "Jane" }, github: "octo", gitlab: "gitter" }));
    const lin = await call(e, c, "/integrations/linear", "POST", { token: "lin_acme_eeee" });
    expect(lin.status).toBe(200);
    expect(lin.json).toEqual({ connection: { id: "default", kind: "key", name: "Acme", viewer: "Jane", last4: "eeee", addedAt: expect.any(Number) } });
    const gh = await call(e, c, "/integrations/github", "POST", { token: "ghp_octo_ffff" });
    expect(gh.status).toBe(200);
    expect(gh.json.connection).toMatchObject({ id: "default", name: "octo", last4: "ffff" });
    expect(gh.json.connection.viewer).toBeUndefined();
    const gl = await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_nnnn", host: "gitlab.com" });
    expect(gl.json.connection).toMatchObject({ name: "gitter", last4: "nnnn" });
    const l = await listing(e, c);
    expect(l.linear.connections[0]).toMatchObject({ id: "default", name: "Acme", viewer: "Jane" });
    expect(l.github.connections[0]).toMatchObject({ id: "default", name: "octo" });
  });

  it("a second add gets its own id and leaves the first in place", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    const second = await call(e, c, "/integrations/linear", "POST", { token: "lin_second_bbbb" });
    expect(second.json.connection.id).toMatch(/^[a-z0-9]{10}$/);
    expect(await getConnectionToken(e, "linear", "default", DEFAULT_TENANT)).toBe("lin_first_aaaa");
    expect(await getConnectionToken(e, "linear", second.json.connection.id, DEFAULT_TENANT)).toBe("lin_second_bbbb");
  });

  it("add keeps a name the operator gave", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme", viewer: "Jane" }, github: "octo" }));
    const lin = await call(e, c, "/integrations/linear", "POST", { token: "lin_named_gggg", name: "Client A" });
    expect(lin.json.connection).toMatchObject({ name: "Client A", viewer: "Jane" });
    const gh = await call(e, c, "/integrations/github", "POST", { token: "ghp_octo_ffff", name: "Bot" });
    expect(gh.json.connection.name).toBe("Bot");
  });

  // Every tracker, not only Linear: a refused GitHub or GitLab key saved and shown as Connected
  // leaves the owner to find out when reports don't arrive.
  it("refuses a key every tracker refuses, and saves none of them", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: 401, github: 401, gitlab: 401 }));
    for (const [kind, body] of [["linear", { token: "lin_refused_hhhh" }], ["github", { token: "ghp_refused_iiii" }], ["gitlab", { token: "glpat_nnnn", host: "gitlab.com" }]] as const) {
      const r = await call(e, c, `/integrations/${kind}`, "POST", body);
      expect(r.status, kind).toBe(400);
      expect(r.json, kind).toEqual({ error: "auth failed" });
    }
    const all = await listing(e, c);
    expect([all.linear.connections, all.github.connections, all.gitlab.connections]).toEqual([[], [], []]);
  });

  it("saves a GitLab key with no host unchecked, and never sends it to gitlab.com on a guess", async () => {
    const e = env(); const c = await login(e);
    const f = trackers({ gitlab: 401 });
    vi.stubGlobal("fetch", f);
    const gl = await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_oooo" });
    expect(gl.status).toBe(200);
    expect(gl.json.verified).toBe(false);
    expect(f.mock.calls.some(([u]) => String(u).includes("gitlab")), "the key went to a GitLab it may not belong to").toBe(false);
  });

  // Check again for a GitHub or GitLab key: the stored key, looked up as Connect looks it up.
  it("checks a stored GitHub key: accepted, then refused", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ github: "octo" }));
    const added = (await call(e, c, "/integrations/github", "POST", { token: "ghp_check_pppp" })).json.connection;
    const ok = await call(e, c, `/integrations/github/${added.id}/test`, "POST", {});
    expect(ok).toEqual({ status: 200, json: { ok: true } });
    vi.stubGlobal("fetch", trackers({ github: 401 }));
    const refused = await call(e, c, `/integrations/github/${added.id}/test`, "POST", {});
    expect(refused).toEqual({ status: 200, json: { ok: false, error: "auth failed" } });
  });

  it("checks a stored GitLab key only on the host the request names, never gitlab.com on a guess", async () => {
    const e = env(); const c = await login(e);
    const f = trackers({ gitlab: "octo" });
    vi.stubGlobal("fetch", f);
    const added = (await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_check_qqqq", host: "gitlab.com" })).json.connection;
    f.mockClear();
    for (const body of [{}, { host: "" }, { host: "evil.example" }, { host: "gitlab.com/x" }]) {
      const r = await call(e, c, `/integrations/gitlab/${added.id}/test`, "POST", body);
      expect(r.json, JSON.stringify(body)).toEqual({ ok: false, error: "gitlab host required" });
    }
    expect(f.mock.calls.length, "a key went to a host nobody named or the allow-list refuses").toBe(0);
    const ok = await call(e, c, `/integrations/gitlab/${added.id}/test`, "POST", { host: "gitlab.com" });
    expect(ok.json).toEqual({ ok: true });
    expect(f.mock.calls.map(([u]) => String(u))).toEqual(["https://gitlab.com/api/v4/user"]);
  });

  it("a check on a GitHub id that isn't one is refused before anything is read", async () => {
    const e = env(); const c = await login(e);
    const r = await call(e, c, "/integrations/github/..%2Fx/test", "POST", {});
    expect(r).toEqual({ status: 400, json: { error: "invalid connection" } });
  });

  it("an unreachable Linear saves the key unverified, named by the tracker", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: 503 }));
    const lin = await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    expect(lin.status).toBe(200);
    expect(lin.json).toEqual({ connection: { id: "default", kind: "key", name: "Linear ····aaaa", last4: "aaaa", addedAt: expect.any(Number) }, verified: false });
  });

  it("refuses a name that is not short text", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ github: "octo" }));
    for (const name of [7, "x".repeat(101)]) {
      const r = await call(e, c, "/integrations/github", "POST", { token: "ghp_octo_ffff", name });
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ error: "name must be text of at most 100 characters" });
    }
    expect((await listing(e, c)).github.connections).toEqual([]);
    const ok = await call(e, c, "/integrations/github", "POST", { token: "ghp_octo_ffff", name: "  " + "x".repeat(100) + "  " });
    expect(ok.json.connection.name).toBe("x".repeat(100));
  });

  it("looks a GitLab key up only on a host that was sent and is allow-listed", async () => {
    const e = env(fakeKV(), { GITLAB_ALLOWED_HOSTS: "git.corp.example" }); const c = await login(e);
    const f = vi.fn(async (url: unknown) => new Response(JSON.stringify({ username: String(url).includes("corp") ? "corp-user" : "dotcom-user" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    // No host: a self-managed key must not be presented to gitlab.com, so nothing goes out.
    const none = await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_nnnn" });
    expect(none.status).toBe(200);
    expect(none.json.connection.name).toBe("GitLab ····nnnn");
    expect(f, "a key sent with no host went somewhere").not.toHaveBeenCalled();
    const corp = await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_nnnn", host: "git.corp.example" });
    expect(corp.json.connection.name).toBe("corp-user");
    expect(String(f.mock.calls[0]![0])).toBe("https://git.corp.example/api/v4/user");
    const dotcom = await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_nnnn", host: "gitlab.com" });
    expect(dotcom.json.connection.name).toBe("dotcom-user");
    expect(String(f.mock.calls[1]![0])).toBe("https://gitlab.com/api/v4/user");
    const other = await call(e, c, "/integrations/gitlab", "POST", { token: "glpat_nnnn", host: "evil.example" });
    expect(other.status).toBe(200);
    expect(other.json.connection.name).toBe("GitLab ····nnnn");
    expect(f, "a key for a host that is not allow-listed went somewhere").toHaveBeenCalledTimes(2);
  });

  it("requires a token", async () => {
    const e = env(); const c = await login(e);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    for (const kind of ["linear", "github", "gitlab"]) {
      const r = await call(e, c, `/integrations/${kind}`, "POST", {});
      expect(r.status, kind).toBe(400);
      expect(r.json).toEqual({ error: "token required" });
    }
    expect(f).not.toHaveBeenCalled();
  });
});

describe("PUT /integrations/<kind>/<id>", () => {
  it("rename and replace", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme", viewer: "Old" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    const added = (await call(e, c, "/integrations/linear", "POST", { token: "lin_old_jjjj" })).json.connection as Summary;

    const renamed = await call(e, c, `/integrations/linear/${added.id}`, "PUT", { name: "Client B" });
    expect(renamed.status).toBe(200);
    expect(renamed.json.connection).toMatchObject({ id: added.id, name: "Client B", last4: "jjjj", viewer: "Old" });
    expect(await getConnectionToken(e, "linear", added.id, DEFAULT_TENANT)).toBe("lin_old_jjjj");

    vi.stubGlobal("fetch", trackers({ linear: { org: "Other", viewer: "New" } }));
    const replaced = await call(e, c, `/integrations/linear/${added.id}`, "PUT", { token: "lin_new_kkkk" });
    expect(replaced.status).toBe(200);
    expect(replaced.json.connection).toMatchObject({ id: added.id, name: "Client B", last4: "kkkk", viewer: "New" });
    expect(await getConnectionToken(e, "linear", added.id, DEFAULT_TENANT)).toBe("lin_new_kkkk");
    // The other connection is untouched.
    expect(await getConnectionToken(e, "linear", "default", DEFAULT_TENANT)).toBe("lin_first_aaaa");
  });

  it("a replacement Linear refuses is not saved", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_old_jjjj" });
    vi.stubGlobal("fetch", trackers({ linear: 401 }));
    const r = await call(e, c, "/integrations/linear/default", "PUT", { token: "lin_refused_hhhh" });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: "auth failed" });
    expect(await getConnectionToken(e, "linear", "default", DEFAULT_TENANT)).toBe("lin_old_jjjj");
  });

  // The same for GitHub: a refused key is not swapped in.
  it("a replacement GitHub refuses is not saved", async () => {
    const e = env(); const c = await login(e);
    await addConnection(e, "github", { token: "ghp_old_llll" }, DEFAULT_TENANT);
    vi.stubGlobal("fetch", trackers({ github: 401 }));
    const r = await call(e, c, "/integrations/github/default", "PUT", { token: "ghp_refused_mmmm" });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: "auth failed" });
    expect(await getConnectionToken(e, "github", "default", DEFAULT_TENANT)).toBe("ghp_old_llll");
  });

  it("a PUT with nothing to change is refused", async () => {
    const e = env(); const c = await login(e);
    await addConnection(e, "github", { token: "ghp_conn_dddd" }, DEFAULT_TENANT);
    const r = await call(e, c, "/integrations/github/default", "PUT", {});
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: "token or name required" });
  });

  it("an unknown connection is 404", async () => {
    const e = env(); const c = await login(e);
    const r = await call(e, c, "/integrations/github/abcdefghij", "PUT", { name: "x" });
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: "connection not found" });
  });

  it("the environment key can be renamed without copying it into the store", async () => {
    const kv = fakeKV();
    const e = env(kv, { LINEAR_TOKEN: "lin_fromenv9999" }); const c = await login(e);
    const r = await call(e, c, "/integrations/linear/default", "PUT", { name: "Env" });
    expect(r.status).toBe(200);
    expect(r.json.connection).toMatchObject({ id: "default", fromEnv: true, name: "Env", last4: "9999" });
    expect((await listing(e, c)).linear.connections).toEqual([{ id: "default", kind: "key", fromEnv: true, name: "Env", last4: "9999", projects: [] }]);
    expect(await getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_fromenv9999");
    expect(JSON.stringify([...kv._map]), "the env key was copied into the store").not.toContain("lin_fromenv9999");
    expect(kv._map.get("integration:linear"), "control: the name is what was stored").toBe(JSON.stringify({ name: "Env" }));

    // Rotating LINEAR_TOKEN still takes effect with a name stored.
    invalidateConfigCache();
    const rotated = env(kv, { LINEAR_TOKEN: "lin_rotated7777" });
    expect(await getConnectionToken(rotated, "linear", undefined, DEFAULT_TENANT)).toBe("lin_rotated7777");
    expect((await listing(rotated, c)).linear.connections[0]).toMatchObject({ fromEnv: true, name: "Env", last4: "7777" });

    // A replacement key keeps the name and shadows the env key.
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    const t = await call(rotated, c, "/integrations/linear/default", "PUT", { token: "lin_new_kkkk" });
    expect(t.status).toBe(200);
    expect(t.json.connection).toMatchObject({ id: "default", name: "Env", last4: "kkkk", envFallback: true });
    expect(t.json.connection.fromEnv).toBeUndefined();
    expect(await getConnectionToken(rotated, "linear", undefined, DEFAULT_TENANT)).toBe("lin_new_kkkk");

    // Removing it returns filing to LINEAR_TOKEN, name and all gone.
    await call(rotated, c, "/integrations/linear/default", "DELETE");
    expect((await listing(rotated, c)).linear.connections).toEqual([{ id: "default", kind: "key", fromEnv: true, last4: "7777", projects: [] }]);
  });

  it("removing a stored default hands filing back to LINEAR_TOKEN", async () => {
    const kv = fakeKV({ "integration:linear": JSON.stringify({ token: "lin_first_aaaa", name: "Stored" }) });
    const e = env(kv, { LINEAR_TOKEN: "lin_fromenv9999" }); const c = await login(e);
    // control: the stored key shadows the env key, and the list says the env key stands behind it
    expect((await listing(e, c)).linear.connections).toEqual([{ id: "default", kind: "key", name: "Stored", last4: "aaaa", envFallback: true, projects: [] }]);
    expect(await getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_first_aaaa");
    expect((await call(e, c, "/integrations/linear/default", "DELETE")).status).toBe(200);
    expect((await listing(e, c)).linear.connections).toEqual([{ id: "default", kind: "key", fromEnv: true, last4: "9999", projects: [] }]);
    expect(await getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_fromenv9999");
    expect(await getConnectionToken(e, "linear", "default", DEFAULT_TENANT)).toBe("lin_fromenv9999");
  });

  it("replacing a GitLab key looks it up only on an allow-listed host that was sent", async () => {
    const e = env(fakeKV(), { GITLAB_ALLOWED_HOSTS: "git.corp.example" }); const c = await login(e);
    const added = await addConnection(e, "gitlab", { token: "glpat_nnnn", name: "GitLab ····nnnn" }, DEFAULT_TENANT);
    const f = vi.fn(async () => new Response(JSON.stringify({ username: "corp-user" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const none = await call(e, c, `/integrations/gitlab/${added.id}`, "PUT", { token: "glpat_other" });
    expect(none.status).toBe(200);
    expect(f, "a replacement key sent with no host went somewhere").not.toHaveBeenCalled();
    expect(none.json.connection).toMatchObject({ id: added.id, name: "GitLab ····nnnn", last4: "ther" });
    expect(await getConnectionToken(e, "gitlab", added.id, DEFAULT_TENANT)).toBe("glpat_other");
    // positive control: with an allow-listed host the same replace does look the key up, there
    const corp = await call(e, c, `/integrations/gitlab/${added.id}`, "PUT", { token: "glpat_nnnn", host: "git.corp.example" });
    expect(corp.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("https://git.corp.example/api/v4/user");
    expect(corp.json.connection).toMatchObject({ id: added.id, name: "GitLab ····nnnn", last4: "nnnn" });
  });

  it("a name-only record is no connection without LINEAR_TOKEN, and an add fills it", async () => {
    const kv = fakeKV({ "integration:linear": JSON.stringify({ name: "Env" }), "integration:github": JSON.stringify({ name: "Gh" }) });
    const e = env(kv); const c = await login(e);
    const l = await listing(e, c);
    expect(l.linear.connections).toEqual([]);
    expect(l.github.connections).toEqual([]);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    const added = await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    expect(added.json.connection).toMatchObject({ id: "default", name: "Acme" });
  });

  it("with LINEAR_TOKEN set, an add beside the env key gets its own id", async () => {
    const e = env(fakeKV(), { LINEAR_TOKEN: "lin_fromenv9999" }); const c = await login(e);
    await call(e, c, "/integrations/linear/default", "PUT", { name: "Env" });
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    const added = await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    expect(added.json.connection.id).toMatch(/^[a-z0-9]{10}$/);
    expect(await getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_fromenv9999");
  });
});

describe("DELETE /integrations/<kind>/<id>", () => {
  it("removes that connection only, and is idempotent", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    const second = (await call(e, c, "/integrations/linear", "POST", { token: "lin_second_bbbb" })).json.connection as Summary;
    const d = await call(e, c, `/integrations/linear/${second.id}`, "DELETE");
    expect(d.status).toBe(200);
    expect(d.json).toEqual({ ok: true });
    expect((await listing(e, c)).linear.connections.map((x) => x.id)).toEqual(["default"]);
    expect((await call(e, c, `/integrations/linear/${second.id}`, "DELETE")).status).toBe(200);
  });
});

describe("connection ids from a request", () => {
  it("rejects a connection id that is not one", async () => {
    const { kv, touched } = spyKV();
    const e = env(kv); const c = await login(e);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const bad = ["..%2Fx", "a:b", "AAAAAAAAAA"];
    for (const id of bad) {
      const routes: [string, string, unknown?][] = [
        [`/integrations/github/${id}`, "PUT", { name: "x" }],
        [`/integrations/linear/${id}`, "DELETE"],
        [`/integrations/linear/${id}/teams`, "GET"],
        [`/integrations/linear/${id}/test`, "POST", {}],
      ];
      for (const [path, method, body] of routes) {
        const r = await call(e, c, path, method, body);
        expect(r.status, `${method} ${path}`).toBe(400);
        expect(r.json).toEqual({ error: "invalid connection" });
      }
    }
    expect(f).not.toHaveBeenCalled();
    // Not one integration key was read or written, let alone one built from a bad id.
    expect(touched.filter((k) => k.startsWith("integration:") || bad.some((b) => k.includes(b) || k.includes(decodeURIComponent(b))))).toEqual([]);
    // Control: the spy does record integration keys, so the empty list above is not vacuous.
    await call(e, c, "/integrations/linear/abcdefghij", "DELETE");
    expect(touched).toContain("integration:linear:abcdefghij");
  });
});

describe("destinations name a connection", () => {
  it("saves a destination's connection; rejects a bad one", async () => {
    const e = env(); const c = await login(e);
    // A save may name only a connection that exists, so give each tracker the ones the cases name.
    await addConnection(e, "linear", { token: "lin_first_aaaa" }, DEFAULT_TENANT);
    const lin = await addConnection(e, "linear", { token: "lin_second_bbbb" }, DEFAULT_TENANT);
    await addConnection(e, "github", { token: "ghp_conn_dddd" }, DEFAULT_TENANT);
    await addConnection(e, "gitlab", { token: "glpat_nnnn" }, DEFAULT_TENANT);
    const lab = await addConnection(e, "gitlab", { token: "glpat_other" }, DEFAULT_TENANT);
    const ok = await call(e, c, "/projects/p1", "PUT", { origins: [], destination: { kind: "linear", teamId: "T", connection: lin.id } });
    expect(ok.status).toBe(200);
    const gh = await call(e, c, "/projects/p2", "PUT", { origins: [], destination: { kind: "github", owner: "o", repo: "r", connection: "default" } });
    expect(gh.status).toBe(200);
    const gl = await call(e, c, "/projects/p3", "PUT", { origins: [], destination: { kind: "gitlab", projectId: "1", connection: lab.id } });
    expect(gl.status).toBe(200);
    const projects = (await call(e, c, "/projects")).json.projects as { id: string; destination?: { connection?: string } }[];
    expect(projects.find((p) => p.id === "p1")!.destination!.connection).toBe(lin.id);
    expect(projects.find((p) => p.id === "p2")!.destination!.connection).toBe("default");
    expect(projects.find((p) => p.id === "p3")!.destination!.connection).toBe(lab.id);

    for (const destination of [
      { kind: "linear", teamId: "T", connection: "../x" },
      { kind: "github", owner: "o", repo: "r", connection: "a:b" },
      { kind: "gitlab", projectId: "1", connection: 7 },
    ]) {
      const bad = await call(e, c, "/projects/p4", "PUT", { origins: [], destination });
      expect(bad.status, destination.kind).toBe(400);
      expect(bad.json).toEqual({ error: "invalid connection" });
    }
    expect(((await call(e, c, "/projects")).json.projects as { id: string }[]).map((p) => p.id)).not.toContain("p4");
  });
});

describe("Linear routes take the connection id", () => {
  it("teams load from the named connection", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_team_llll" });
    const second = (await call(e, c, "/integrations/linear", "POST", { token: "lin_team2_mmmm" })).json.connection as Summary;
    const f = trackers({ teams: { data: { teams: { pageInfo: { hasNextPage: false }, nodes: [{ id: "t", name: "T", key: "T", projects: { pageInfo: { hasNextPage: false }, nodes: [] } }] } } } });
    vi.stubGlobal("fetch", f);
    const r = await call(e, c, `/integrations/linear/${second.id}/teams`);
    expect(r.status).toBe(200);
    expect(r.json.teams).toHaveLength(1);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "lin_team2_mmmm" });
    await call(e, c, "/integrations/linear/default/teams");
    expect((f.mock.calls[1]![1] as RequestInit).headers).toMatchObject({ Authorization: "lin_team_llll" });
    const missing = await call(e, c, "/integrations/linear/abcdefghij/teams");
    expect(missing.status).toBe(400);
    expect(missing.json).toEqual({ error: "no token configured" });
  });

  it("test with the stored key of a named connection refreshes its viewer only", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme", viewer: "Old" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    const second = (await call(e, c, "/integrations/linear", "POST", { token: "lin_second_bbbb" })).json.connection as Summary;
    vi.stubGlobal("fetch", trackers({ linear: { org: "Renamed", viewer: "New" } }));
    const t = await call(e, c, `/integrations/linear/${second.id}/test`, "POST", {});
    expect(t.json).toEqual({ ok: true, viewer: "New" });
    const l = (await listing(e, c)).linear.connections;
    expect(l.find((x) => x.id === second.id)).toMatchObject({ viewer: "New", name: "Acme" });
    expect(l.find((x) => x.id === "default")!.viewer).toBe("Old");
  });
});

describe("onboarding", () => {
  it("linearConfigured follows whether Linear has a connection", async () => {
    const e = env(); const c = await login(e);
    expect((await call(e, c, "/onboarding")).json.linearConfigured).toBe(false);
    await addConnection(e, "linear", { token: "lin_second_bbbb" }, DEFAULT_TENANT);
    expect((await call(e, c, "/onboarding")).json.linearConfigured).toBe(true);
  });
});

// Cloudflare KV `list` is eventually consistent: a key put moments ago can be missing from it.
// This stub's `list` never shows a key put after `settle()` was last called; keyed `get` always does.
function laggyKV() {
  const kv = fakeKV();
  const fresh = new Set<string>();
  return {
    kv: {
      ...kv,
      put: (k: string, v: string) => { fresh.add(k); return kv.put(k, v); },
      list: async (o?: { prefix?: string }) => { const r = await kv.list(o); return { ...r, keys: r.keys.filter((x) => !fresh.has(x.name)) }; },
    },
    settle: () => fresh.clear(),
  };
}

describe("a connection added moments ago, before KV list shows it", () => {
  async function setup() {
    const { kv, settle } = laggyKV();
    const e = env(kv); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme", viewer: "Old" } }));
    await call(e, c, "/integrations/linear", "POST", { token: "lin_first_aaaa" });
    settle();
    const added = (await call(e, c, "/integrations/linear", "POST", { token: "lin_second_bbbb" })).json.connection as Summary;
    expect(added.id, "control: the second add is not `default`").toMatch(/^[a-z0-9]{10}$/);
    const raw = (await kv.list({ prefix: "integration:" })).keys.map((k) => k.name);
    expect(raw, "control: KV's own list really lags").not.toContain(`integration:linear:${added.id}`);
    return { e, c, added, kv };
  }

  // The dashboard's list doesn't wait for KV's: the store adds the keys it wrote.
  it("is in the dashboard's list of connections", async () => {
    const { e, c, added } = await setup();
    expect((await listing(e, c)).linear.connections.map((x) => x.id)).toEqual(["default", added.id]);
  });

  // The other half: a project just created, then its page refreshed, would bounce to Projects if
  // the project list (from KV's list) did not have it yet.
  it("and a project created moments ago is in the dashboard's list of projects", async () => {
    const { e, c, kv } = await setup();
    const made = await call(e, c, "/projects", "POST", { id: "fresh", origins: [], name: "Fresh", destination: { kind: "linear", teamId: "team-1" } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const raw = (await kv.list({ prefix: "project:" })).keys.map((k) => k.name);
    expect(raw, "control: KV's own list really lags").not.toContain("project:fresh");
    expect(((await call(e, c, "/projects")).json.projects as { id: string }[]).map((p) => p.id)).toContain("fresh");
  });

  it("can be renamed", async () => {
    const { e, c, added, kv } = await setup();
    const r = await call(e, c, `/integrations/linear/${added.id}`, "PUT", { name: "Client B" });
    expect(r.status).toBe(200);
    expect(r.json.connection).toMatchObject({ id: added.id, name: "Client B", last4: "bbbb", viewer: "Old" });
    expect(JSON.parse(kv._map.get(`integration:linear:${added.id}`)!)).toMatchObject({ token: "lin_second_bbbb", name: "Client B" });
  });

  it("can be tested, and the test refreshes its viewer", async () => {
    const { e, c, added, kv } = await setup();
    vi.stubGlobal("fetch", trackers({ linear: { org: "Acme", viewer: "New" } }));
    const t = await call(e, c, `/integrations/linear/${added.id}/test`, "POST", {});
    expect(t.json).toEqual({ ok: true, viewer: "New" });
    expect(JSON.parse(kv._map.get(`integration:linear:${added.id}`)!).viewer).toBe("New");
  });

  it("loads its teams", async () => {
    const { e, c, added } = await setup();
    const f = trackers({});
    vi.stubGlobal("fetch", f);
    const r = await call(e, c, `/integrations/linear/${added.id}/teams`);
    expect(r.status).toBe(200);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "lin_second_bbbb" });
  });
});

// A project's own GitHub or GitLab token becomes a connection the next time the project is saved.
describe("a project's own token becomes a connection when it is saved", () => {
  const dest = (extra: Record<string, unknown> = {}) => ({ kind: "github", owner: "o", repo: "r", ...extra });
  const put = (e: Env, c: string, id: string, destination: unknown, name = "Web") =>
    call(e, c, `/projects/${id}`, "PUT", { origins: [], name, destination });
  // `token` read whatever the kind: a Linear destination simply has none.
  const stored = async (e: Env, id: string) =>
    (await getProjectConfig(e, id, DEFAULT_TENANT))!.destination! as DestinationConfig & { token?: string };
  async function withOwn(token = "ghp_own1", id = "web") {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ github: "octo" }));
    await writeProject(e, id, { teamId: "", origins: [], name: "Web", destination: { kind: "github", owner: "o", repo: "r", token } }, DEFAULT_TENANT);
    return { e, c };
  }

  it("saving a project converts its own token", async () => {
    const { e, c } = await withOwn();
    const r = await put(e, c, "web", dest());
    expect(r.status).toBe(200);
    const d = await stored(e, "web");
    expect(d.token).toBeUndefined();
    expect(typeof d.connection).toBe("string");
    expect(await getConnectionToken(e, "github", d.connection, DEFAULT_TENANT)).toBe("ghp_own1");
    const list = (await listing(e, c)).github.connections;
    expect(list.find((x) => x.id === d.connection)).toMatchObject({ name: "octo (Web)", projects: ["web"] });
  });

  it("identical own tokens share one connection", async () => {
    const { e, c } = await withOwn("ghp_same", "one");
    await addConnection(e, "github", { token: "ghp_other_zzzz" }, DEFAULT_TENANT);
    await writeProject(e, "two", { teamId: "", origins: [], name: "Two", destination: { kind: "github", owner: "o", repo: "r2", token: "ghp_same" } }, DEFAULT_TENANT);
    await put(e, c, "one", dest(), "One");
    await put(e, c, "two", dest({ repo: "r2" }), "Two");
    const a = await stored(e, "one"), b = await stored(e, "two");
    expect(a.connection).toBe(b.connection);
    expect(a.connection).not.toBe("default");
    const list = (await listing(e, c)).github.connections;
    expect(list.filter((x) => x.id !== "default")).toHaveLength(1);
  });

  it("choosing a connection drops the own token", async () => {
    const { e, c } = await withOwn();
    await addConnection(e, "github", { token: "ghp_other_zzzz" }, DEFAULT_TENANT);
    const r = await put(e, c, "web", dest({ connection: "default" }));
    expect(r.status).toBe(200);
    const d = await stored(e, "web");
    expect(d.token).toBeUndefined();
    expect(d.connection).toBe("default");
    expect((await listing(e, c)).github.connections.map((x) => x.id)).toEqual(["default"]);
  });

  it("a token sent in a save becomes a connection too", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", trackers({ github: "octo" }));
    const r = await put(e, c, "web", dest({ token: "ghp_sent2" }));
    expect(r.status).toBe(200);
    const d = await stored(e, "web");
    expect(d.token).toBeUndefined();
    expect(await getConnectionToken(e, "github", d.connection, DEFAULT_TENANT)).toBe("ghp_sent2");
    const created = await call(e, c, "/projects", "POST", { id: "made", origins: [], name: "Made", destination: dest({ token: "ghp_sent2" }) });
    expect(created.status).toBe(200);
    expect((await stored(e, "made")).connection).toBe(d.connection);
  });

  it("a GitLab token is named only through an allow-listed host", async () => {
    const e = env(undefined, { GITLAB_ALLOWED_HOSTS: "git.example.com" }); const c = await login(e);
    const f = trackers({ gitlab: "lab" });
    vi.stubGlobal("fetch", f);
    await put(e, c, "lab", { kind: "gitlab", projectId: "1", token: "glpat_nnnn" });
    expect(f).not.toHaveBeenCalled();
    const d = await stored(e, "lab");
    expect(d.token).toBeUndefined();
    expect((await listing(e, c)).gitlab.connections[0]).toMatchObject({ name: "GitLab ····nnnn (Web)" });
  });

  it("a GitLab token on an allow-listed host is looked up on that host", async () => {
    const e = env(undefined, { GITLAB_ALLOWED_HOSTS: "git.example.com" }); const c = await login(e);
    const f = vi.fn(async () => new Response(JSON.stringify({ username: "lab" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    expect((await put(e, c, "lab", { kind: "gitlab", projectId: "1", host: "git.example.com", token: "glpat_nnnn" })).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("https://git.example.com/api/v4/user");
    expect((await listing(e, c)).gitlab.connections[0]).toMatchObject({ name: "lab (Web)" });
  });

  it("a GitLab token on a host off the allow-list is refused before any lookup", async () => {
    const e = env(undefined, { GITLAB_ALLOWED_HOSTS: "git.example.com" }); const c = await login(e);
    const f = vi.fn(async () => new Response(JSON.stringify({ username: "lab" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const r = await put(e, c, "lab", { kind: "gitlab", projectId: "1", host: "evil.example", token: "glpat_nnnn" });
    expect(r.status).toBe(400);
    expect(f, "a key for a host that is not allow-listed went somewhere").not.toHaveBeenCalled();
    expect((await listing(e, c)).gitlab.connections).toEqual([]);
    // control: the same PUT on the allow-listed host is accepted (and is the one that fetches)
    expect((await put(e, c, "lab", { kind: "gitlab", projectId: "1", host: "git.example.com", token: "glpat_nnnn" })).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a stored token of another kind is dropped, not converted", async () => {
    const { e, c } = await withOwn();
    const r = await put(e, c, "web", { kind: "linear", teamId: "T1" });
    expect(r.status).toBe(200);
    expect((await listing(e, c)).github.connections).toEqual([]);
    expect(JSON.stringify(await stored(e, "web"))).not.toContain("ghp_own1");
  });

  it("a failed connection write leaves the project as it was", async () => {
    const kv = fakeKV();
    let failing = false;
    const e = env({ ...kv, put: (k: string, v: string) => { if (failing && k.startsWith("integration:github")) throw new Error("kv down"); return kv.put(k, v); } });
    const c = await login(e);
    vi.stubGlobal("fetch", trackers({ github: "octo" }));
    await writeProject(e, "web", { teamId: "", origins: [], name: "Web", destination: { kind: "github", owner: "o", repo: "r", token: "ghp_own1" } }, DEFAULT_TENANT);
    failing = true;
    // The store's failure either reaches the Worker runtime as an exception (which answers 500) or
    // a 5xx.
    const status = await handleAdmin(req("/admin/api/projects/web", { method: "PUT", headers: { Cookie: c }, body: JSON.stringify({ origins: [], name: "Web", destination: dest() }) }), e).then((r) => r.status, () => 500);
    expect(status).toBeGreaterThanOrEqual(500);
    invalidateConfigCache();
    expect((await stored(e, "web")).token).toBe("ghp_own1");
  });

  it("an unsaved project keeps filing with its token", async () => {
    const { e } = await withOwn();
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ html_url: "https://github.com/o/r/issues/1" }), { status: 201 }));
    vi.stubGlobal("fetch", f);
    const p = (await getProjectConfig(e, "web", DEFAULT_TENANT))!;
    const meta = { projectId: "web", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
    await getDestination(p).submit({ env: e, project: p, meta, screenshot: null, ua: "Mozilla/5.0", relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    expect(f.mock.calls[0]![1]!.headers).toMatchObject({ Authorization: "Bearer ghp_own1" });
  });

  it("the list shows a hasToken marker only for an unconverted project", async () => {
    const { e, c } = await withOwn();
    const before = (await call(e, c, "/projects")).json.projects.find((p: { id: string }) => p.id === "web");
    expect(before.destination).toMatchObject({ hasToken: true, tokenLast4: "own1" });
    await put(e, c, "web", dest());
    const after = (await call(e, c, "/projects")).json.projects.find((p: { id: string }) => p.id === "web");
    expect(after.destination.hasToken).toBeUndefined();
    expect(after.destination.connection).toBeTruthy();
  });
  describe("a save naming a connection", () => {
    it("that does not exist is refused and writes nothing", async () => {
      const { e, c } = await withOwn();
      const r = await put(e, c, "web", dest({ connection: "zzzzzzzzzz" }));
      expect(r.status).toBe(400);
      expect(r.json.error).toBe("connection not found");
      expect((await stored(e, "web")).token).toBe("ghp_own1");
      expect((await listing(e, c)).github.connections).toEqual([]);
    });
    it("default, on a tracker with none, is refused", async () => {
      const { e, c } = await withOwn();
      const r = await put(e, c, "web", dest({ connection: "default" }));
      expect(r.status).toBe(400);
      expect((await stored(e, "web")).token).toBe("ghp_own1");
    });
    it("refuses a new project too (POST)", async () => {
      const e = env(); const c = await login(e);
      const r = await call(e, c, "/projects", "POST", { id: "fresh", origins: [], destination: dest({ connection: "zzzzzzzzzz" }) });
      expect(r.status).toBe(400);
      expect(await getProjectConfig(e, "fresh", DEFAULT_TENANT)).toBeUndefined();
    });
    it("is allowed when it is the one the project already had, even if it was removed", async () => {
      const e = env(); const c = await login(e);
      await writeProject(e, "web", { teamId: "", origins: [], name: "Web", destination: { kind: "github", owner: "o", repo: "r", connection: "gonegonegn" } }, DEFAULT_TENANT);
      const r = await put(e, c, "web", dest({ connection: "gonegonegn" }));
      expect(r.status).toBe(200);
      expect((await stored(e, "web")).connection).toBe("gonegonegn");
    });
    it("with a token sent leaves no connection holding that token", async () => {
      const { e, c } = await withOwn();
      await addConnection(e, "github", { token: "ghp_other_zzzz" }, DEFAULT_TENANT);
      const r = await put(e, c, "web", dest({ token: "ghp_sent2", connection: "default" }));
      expect(r.status).toBe(200);
      expect((await stored(e, "web")).token).toBeUndefined();
      expect(await findConnectionByToken(e, "github", "ghp_sent2", DEFAULT_TENANT)).toBeUndefined();
    });
  });

  it("never converts into default, which other projects would then file through", async () => {
    const { e, c } = await withOwn();
    await put(e, c, "web", dest());
    const d = await stored(e, "web");
    expect(d.connection).not.toBe("default");
    expect(await getConnectionToken(e, "github", undefined, DEFAULT_TENANT)).toBeUndefined();
    expect(await getConnectionToken(e, "github", d.connection, DEFAULT_TENANT)).toBe("ghp_own1");
  });

  describe("a save that omits `connection`", () => {
    async function onSecond() {
      const e = env(); const c = await login(e);
      await addConnection(e, "github", { token: "ghp_other_zzzz" }, DEFAULT_TENANT);
      const second = await addConnection(e, "github", { token: "ghp_conn_dddd", name: "Second" }, DEFAULT_TENANT);
      await writeProject(e, "web", { teamId: "", origins: [], name: "Web", destination: { kind: "github", owner: "o", repo: "r", connection: second.id } }, DEFAULT_TENANT);
      return { e, c, second };
    }
    it("keeps the connection the project was on", async () => {
      const { e, c, second } = await onSecond();
      expect((await put(e, c, "web", dest())).status).toBe(200);
      expect((await stored(e, "web")).connection).toBe(second.id);
    });
    // The body is the panel's own Linear shape when /integrations failed to load (admin/project-page.ts
    // sends no `connection` then, and says "Saving now keeps the one this project uses").
    it("keeps a Linear project's connection too", async () => {
      const e = env(); const c = await login(e);
      await addConnection(e, "linear", { token: "lin_first_aaaa" }, DEFAULT_TENANT);
      const second = await addConnection(e, "linear", { token: "lin_second_bbbb", name: "Second" }, DEFAULT_TENANT);
      await writeProject(e, "web", { teamId: "", origins: [], name: "Web", destination: { kind: "linear", teamId: "T1", connection: second.id } }, DEFAULT_TENANT);
      expect((await put(e, c, "web", { kind: "linear", teamId: "T2", projectId: "P1" })).status).toBe(200);
      const d = await stored(e, "web");
      expect(d).toMatchObject({ kind: "linear", teamId: "T2", projectId: "P1" });
      expect(d.connection).toBe(second.id);
      // and it files with that connection's key, not default's
      const p = (await getProjectConfig(e, "web", DEFAULT_TENANT))!;
      expect(await getConnectionToken(e, "linear", p.destination!.connection, DEFAULT_TENANT)).toBe("lin_second_bbbb");
    });
    it("carries nothing from GitHub to Linear", async () => {
      const { e, c } = await onSecond();
      await put(e, c, "web", { kind: "linear", teamId: "T1" });
      expect((await stored(e, "web")).connection).toBeUndefined();
    });
    it("moves to default only when it says so", async () => {
      const { e, c } = await onSecond();
      await put(e, c, "web", dest({ connection: "default" }));
      expect((await stored(e, "web")).connection).toBe("default");
    });
    it("carries nothing across a change of tracker", async () => {
      const { e, c } = await onSecond();
      await put(e, c, "web", { kind: "gitlab", projectId: "1" });
      expect((await stored(e, "web")).connection).toBeUndefined();
    });
  });
});

// Last, so it sees every body the tests above produced.
describe("no route returns a token", () => {
  it("every response body above lacks every stored token", () => {
    expect(bodies.length, "no bodies were recorded, so this asserts nothing").toBeGreaterThan(20);
    for (const t of TOKENS) for (const b of bodies) expect(b, t).not.toContain(t);
  });
});
