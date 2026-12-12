import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { addConnection, findLinearSignIn, invalidateConfigCache, readLinearRecordFresh, removeConnection, updateConnection, writeProject } from "../src/config-store";
import { getLinearAuthorization, handleLinearCallback, linearOAuthConfig } from "../src/linear-oauth";
import { identify } from "../src/connection-identity";
import { DEFAULT_TENANT, mintTenantId } from "../src/storage";
import worker from "../src/index";
import { LinearRefresh } from "../src/linear-refresh-do";
import { __resetSignInPointers } from "../src/linear-signin";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";

const SETTINGS = {
  LINEAR_OAUTH_CLIENT_ID: "cid",
  LINEAR_OAUTH_CLIENT_SECRET: "csec",
  LINEAR_OAUTH_REDIRECT_URI: "https://relay.test/admin/oauth/linear/callback",
};
const TOKEN_URL = "https://api.linear.app/oauth/token";
const REVOKE_URL = "https://api.linear.app/oauth/revoke";
const GRAPHQL_URL = "https://api.linear.app/graphql";

function env(settings: Partial<typeof SETTINGS> = SETTINGS, kv = fakeKV()) {
  return { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length", ...settings } as unknown as Env;
}
async function login(e: Env): Promise<string> {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** What the fake Linear answers. Mutable, so one test can change who signs in between finishes. */
type Linear = { token: () => Response | Promise<Response>; userId: string; viewer: string; orgId: string; org: string; identityStatus: number; revoke: () => Response | Promise<Response> };
function fakeLinear(over: Partial<Linear> = {}) {
  const state: Linear = {
    token: () => json({ access_token: "acc_1", refresh_token: "ref_1", expires_in: 86399 }),
    userId: "u1", viewer: "Op", orgId: "o1", org: "Acme", identityStatus: 200,
    revoke: () => new Response(null, { status: 200 }),
    ...over,
  };
  const mock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === TOKEN_URL) return state.token();
    if (url === REVOKE_URL) return state.revoke();
    if (url === GRAPHQL_URL) {
      if (state.identityStatus !== 200) return json({}, state.identityStatus);
      return json({ data: { viewer: { id: state.userId, name: state.viewer }, organization: { id: state.orgId, name: state.org } } });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  const calls = (url: string) => mock.mock.calls.filter(([u]) => String(u) === url);
  return { state, mock, calls };
}

const STATE_COOKIE = /__Host-bs_linear_oauth=[^;]*/;
// `ret` is passed as given, so `undefined` sends a body with no `return` at all.
async function start(e: Env, admin: string, ret: unknown) {
  return handleAdmin(req("/admin/api/integrations/linear/oauth/start", { method: "POST", headers: { Cookie: admin }, body: JSON.stringify({ return: ret }) }), e);
}
/** Start a sign-in and return the state cookie (name=value) and the state from the authorize URL. */
async function started(e: Env, admin: string, ret = "integrations") {
  const res = await start(e, admin, ret);
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  const cookie = STATE_COOKIE.exec(res.headers.get("Set-Cookie") || "")![0];
  return { cookie, state: new URL(url).searchParams.get("state")! };
}
function finish(e: Env, cookieHeader: string, b: unknown) {
  return handleAdmin(req("/admin/api/integrations/linear/oauth/finish", { method: "POST", headers: { Cookie: cookieHeader }, body: JSON.stringify(b) }), e);
}
const integrations = async (e: Env, admin: string) =>
  (await (await handleAdmin(req("/admin/api/integrations", { headers: { Cookie: admin } }), e)).json()) as Record<string, unknown> & { linear: { connections: { id: string; kind: string; name?: string; viewer?: string; needsReconnect?: true; projects: string[] }[] } };
const decodeCookie = (cookie: string) => JSON.parse(atob(cookie.split("=")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { s: string; v: string; t: number; r: string };
const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const indexed = (e: Env, id: string) => (e.CONFIG as unknown as { _map: Map<string, string> })._map.has(`linear-oauth:${DEFAULT_TENANT}:${id}`);

beforeEach(() => { invalidateConfigCache(); __resetSignInPointers(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("linearOAuthConfig and GET /integrations", () => {
  it("offers the sign-in only when all three settings are set, and never shows the secret", async () => {
    const e = env(); const admin = await login(e);
    expect(linearOAuthConfig(e)).toEqual({ clientId: "cid", redirectUri: SETTINGS.LINEAR_OAUTH_REDIRECT_URI });
    const res = await handleAdmin(req("/admin/api/integrations", { headers: { Cookie: admin } }), e);
    const text = await res.text();
    expect(JSON.parse(text).linearOAuth).toBe(true);
    expect(text).not.toContain("csec");
    for (const missing of Object.keys(SETTINGS) as (keyof typeof SETTINGS)[]) {
      const partial = { ...SETTINGS, [missing]: "" };
      const e2 = env(partial); const admin2 = await login(e2);
      expect(linearOAuthConfig(e2), missing).toBeNull();
      const body = await integrations(e2, admin2);
      expect("linearOAuth" in body, missing).toBe(false);
      expect(Array.isArray(body.linear.connections), "the route answered").toBe(true);
    }
  });
});

describe("POST /integrations/linear/oauth/start", () => {
  it("answers Linear's authorize URL with PKCE, and a strict short-lived state cookie", async () => {
    const e = env(); const admin = await login(e);
    const res = await start(e, admin, "projects/new");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("csec");
    const body = JSON.parse(text) as { url: string; return: string };
    expect(body.return).toBe("projects/new");
    const url = new URL(body.url);
    expect(`${url.origin}${url.pathname}`).toBe("https://linear.app/oauth/authorize");
    const p = url.searchParams;
    expect(p.get("client_id")).toBe("cid");
    expect(p.get("redirect_uri")).toBe(SETTINGS.LINEAR_OAUTH_REDIRECT_URI);
    expect(p.get("response_type")).toBe("code");
    expect(p.get("scope")).toBe("read,issues:create");
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.has("actor")).toBe(false);
    expect(p.has("client_secret")).toBe(false);
    const state = p.get("state")!;
    expect(state.length).toBeGreaterThanOrEqual(32);

    const setCookie = res.headers.get("Set-Cookie")!;
    expect(setCookie).not.toContain("csec");
    const attrs = setCookie.split(";").map((s) => s.trim());
    expect(attrs).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Strict", "Max-Age=600", "Path=/"]));
    const c = decodeCookie(STATE_COOKIE.exec(setCookie)![0]);
    expect(c.s).toBe(state);
    expect(c.r).toBe("projects/new");
    expect(c.v.length).toBeGreaterThanOrEqual(43);
    expect(p.get("code_challenge")).toBe(b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c.v))));
    // The verifier goes to Linear only at the exchange, never in the URL the browser carries.
    expect(body.url).not.toContain(c.v);
  });

  it("gives each start its own state and verifier", async () => {
    const e = env(); const admin = await login(e);
    const a = decodeCookie((await started(e, admin)).cookie);
    const b = decodeCookie((await started(e, admin)).cookie);
    expect(a.s).not.toBe(b.s);
    expect(a.v).not.toBe(b.v);
  });

  it.each(["integrations", "projects/new", "projects/my-proj-1"])("accepts the return screen %s", async (ret) => {
    const e = env(); const admin = await login(e);
    const res = await start(e, admin, ret);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { return: string }).return).toBe(ret);
  });

  it.each(["projects/../x", "elsewhere", "projects/", "projects/A", "", 7, undefined, "integrations/x", "https://evil.example"])("refuses the return %j", async (ret) => {
    const e = env(); const admin = await login(e);
    const res = await start(e, admin, ret);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid return" });
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("is 404 when the relay has no Linear app", async () => {
    const e = env({ ...SETTINGS, LINEAR_OAUTH_REDIRECT_URI: "" }); const admin = await login(e);
    const res = await start(e, admin, "integrations");
    expect(res.status).toBe(404);
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("needs a session", async () => {
    const e = env(); await login(e);
    const res = await handleAdmin(req("/admin/api/integrations/linear/oauth/start", { method: "POST", body: JSON.stringify({ return: "integrations" }) }), e);
    expect(res.status).toBe(401);
  });
});

describe("POST /integrations/linear/oauth/finish", () => {
  it("exchanges the code, names the connection after the workspace and stores the sign-in", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin, "projects/new");
    const { verifier } = { verifier: decodeCookie(cookie).v };
    const linear = fakeLinear();
    const before = Date.now();
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as { connection: { id: string; kind: string; name: string; viewer: string }; return: string };
    expect(body.return).toBe("projects/new");
    expect(body.connection).toMatchObject({ kind: "oauth", name: "Acme", viewer: "Op" });

    // The exchange: the cookie's verifier and the setting's redirect URI.
    const [ex] = linear.calls(TOKEN_URL);
    const form = new URLSearchParams(String((ex![1] as RequestInit).body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("code_1");
    expect(form.get("code_verifier")).toBe(verifier);
    expect(form.get("redirect_uri")).toBe(SETTINGS.LINEAR_OAUTH_REDIRECT_URI);
    // The lookup: the new access token as a bearer token.
    const [id] = linear.calls(GRAPHQL_URL);
    expect((id![1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer acc_1" });

    // The cookie is spent.
    const cleared = res.headers.get("Set-Cookie")!;
    expect(cleared).toMatch(/^__Host-bs_linear_oauth=;/);
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Path=/");

    const rec = await readLinearRecordFresh(e, body.connection.id, DEFAULT_TENANT);
    expect(rec?.token).toBe("acc_1");
    expect(rec?.oauth).toMatchObject({ refreshToken: "ref_1", userId: "u1", orgId: "o1" });
    expect(rec!.oauth!.accessExpiresAt).toBeGreaterThanOrEqual(before + 86399_000);
    expect(rec!.oauth!.refreshIssuedAt).toBeGreaterThanOrEqual(before);
    expect(rec!.oauth!.needsReconnect).toBeUndefined();
    expect(indexed(e, body.connection.id)).toBe(true);

    // Nothing secret in the reply.
    for (const secret of ["acc_1", "ref_1", "code_1", verifier, "csec"]) expect(text, secret).not.toContain(secret);
    expect((await integrations(e, admin)).linear.connections).toHaveLength(1);
  });

  // A sign-in's token is replaced every day, so its last four name nothing, and
  // they are part of a live token: neither the add answer nor the listing carries them.
  it("answers a sign-in with no last4, in the finish answer and in the listing", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    fakeLinear();
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(200);
    const added = ((await res.json()) as { connection: Record<string, unknown> }).connection;
    expect(added.kind).toBe("oauth");
    expect(Object.keys(added)).not.toContain("last4");
    const listed = (await integrations(e, admin)).linear.connections[0] as unknown as Record<string, unknown>;
    expect(listed.id).toBe(added.id);
    expect(Object.keys(listed)).not.toContain("last4");
    // A reconnect answers through getConnection, the third place a summary is made.
    fakeLinear({ token: () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 }) });
    const again = await started(e, admin);
    const res2 = await finish(e, `${admin}; ${again.cookie}`, { code: "code_2", state: again.state });
    const replaced = ((await res2.json()) as { connection: Record<string, unknown> }).connection;
    expect(replaced.id).toBe(added.id);
    expect(Object.keys(replaced)).not.toContain("last4");
  });

  // Not the pasted-key fallback, the token's last four: a sign-in's token is replaced every day, so
  // its last four name nothing, and they are part of a live token.
  it("is named Linear sign-in when Linear names no workspace", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    fakeLinear({ org: "" });
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(200);
    const name = ((await res.json()) as { connection: { name: string } }).connection.name;
    expect(name).toBe("Linear sign-in");
    expect(name).not.toContain("cc_1");
  });

  it("answers the cookie's return screen", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin, "projects/abc");
    fakeLinear();
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(((await res.json()) as { return: string }).return).toBe("projects/abc");
  });

  describe("refuses a state it cannot match, and never calls Linear", () => {
    const refused = async (res: Response, linear: ReturnType<typeof fakeLinear>) => {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid state" });
      expect(linear.mock).not.toHaveBeenCalled();
      // Left alone: a cookie whose state this is not may belong to a sign-in in another tab.
      expect(res.headers.get("Set-Cookie")).toBeNull();
    };
    it("with no cookie", async () => {
      const e = env(); const admin = await login(e);
      const { state } = await started(e, admin);
      const linear = fakeLinear();
      await refused(await finish(e, admin, { code: "code_1", state }), linear);
    });
    it("with a different state", async () => {
      const e = env(); const admin = await login(e);
      const { cookie, state } = await started(e, admin);
      const linear = fakeLinear();
      await refused(await finish(e, `${admin}; ${cookie}`, { code: "code_1", state: `${state}x` }), linear);
      await refused(await finish(e, `${admin}; ${cookie}`, { code: "code_1" }), linear);
    });
    it("with a cookie older than ten minutes", async () => {
      const e = env(); const admin = await login(e);
      const { cookie, state } = await started(e, admin);
      const t = decodeCookie(cookie).t;
      const linear = fakeLinear();
      vi.spyOn(Date, "now").mockReturnValue(t + 600_001);
      await refused(await finish(e, `${admin}; ${cookie}`, { code: "code_1", state }), linear);
    });
    it("with a cookie that is not one of ours", async () => {
      const e = env(); const admin = await login(e);
      const { state } = await started(e, admin);
      const linear = fakeLinear();
      await refused(await finish(e, `${admin}; __Host-bs_linear_oauth=not-json`, { code: "code_1", state }), linear);
    });
  });

  it("accepts a cookie just under ten minutes old", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    const t = decodeCookie(cookie).t;
    fakeLinear();
    vi.spyOn(Date, "now").mockReturnValue(t + 599_000);
    expect((await finish(e, `${admin}; ${cookie}`, { code: "code_1", state })).status).toBe(200);
  });

  it("refuses with no code, before calling Linear", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    const linear = fakeLinear();
    const res = await finish(e, `${admin}; ${cookie}`, { state });
    expect(res.status).toBe(400);
    expect(linear.mock).not.toHaveBeenCalled();
  });

  it("a replayed finish reaches Linear, whose code is single-use, and adds nothing", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    const linear = fakeLinear();
    expect((await finish(e, `${admin}; ${cookie}`, { code: "code_1", state })).status).toBe(200);
    linear.state.token = () => json({ error: "invalid_grant" }, 400);
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "could not connect" });
    expect((await integrations(e, admin)).linear.connections).toHaveLength(1);
  });

  it.each([
    ["the exchange is refused", { token: () => json({ error: "invalid_grant" }, 400) }],
    ["Linear's token endpoint is down", { token: () => json({}, 503) }],
    ["the exchange throws", { token: () => { throw new Error("offline"); } }],
  ] as const)("is 502 when %s, and adds nothing", async (_name, over) => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    const linear = fakeLinear(over as Partial<Linear>);
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "could not connect" });
    expect(linear.calls(GRAPHQL_URL)).toHaveLength(0);
    expect((await integrations(e, admin)).linear.connections).toHaveLength(0);
    // Spent either way: Linear has seen the code.
    expect(res.headers.get("Set-Cookie")).toMatch(/^__Host-bs_linear_oauth=;/);
  });

  it.each([
    ["the lookup is refused", { identityStatus: 401 }],
    ["Linear names no user", { userId: "" }],
    ["Linear names no workspace id", { orgId: "" }],
  ] as const)("is 502 when %s, adds nothing, and gives the new token back", async (_name, over) => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    const linear = fakeLinear(over);
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "could not connect" });
    expect((await integrations(e, admin)).linear.connections).toHaveLength(0);
    const revokes = linear.calls(REVOKE_URL);
    expect(revokes).toHaveLength(1);
    expect(new URLSearchParams(String((revokes[0]![1] as RequestInit).body)).get("token")).toBe("acc_1");
  });

  it("logs no token, refresh token, code or verifier", async () => {
    const e = env(); const admin = await login(e);
    const { cookie, state } = await started(e, admin);
    const verifier = decodeCookie(cookie).v;
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const linear = fakeLinear({ identityStatus: 500 });
    expect((await finish(e, `${admin}; ${cookie}`, { code: "code_1", state })).status).toBe(502);
    linear.state.identityStatus = 200;
    const again = await started(e, admin);
    expect((await finish(e, `${admin}; ${again.cookie}`, { code: "code_2", state: again.state })).status).toBe(200);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    for (const secret of ["acc_1", "ref_1", "code_1", "code_2", verifier, decodeCookie(again.cookie).v, "csec"]) expect(logged, secret).not.toContain(secret);
  });

  it("is 404 when the relay has no Linear app", async () => {
    const e = env({ ...SETTINGS, LINEAR_OAUTH_CLIENT_SECRET: "" }); const admin = await login(e);
    const linear = fakeLinear();
    const res = await finish(e, admin, { code: "code_1", state: "s" });
    expect(res.status).toBe(404);
    expect(linear.mock).not.toHaveBeenCalled();
  });
});

async function connectFor(e: Env, admin: string, code = "code_1") {
  const { cookie, state } = await started(e, admin);
  const res = await finish(e, `${admin}; ${cookie}`, { code, state });
  expect(res.status).toBe(200);
  return ((await res.json()) as { connection: { id: string } }).connection.id;
}

describe("reconnecting", () => {
  it("the same person in the same workspace replaces the tokens in place", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const id = await connectFor(e, admin);
    await writeProject(e, "p1", { origins: ["https://ok.example"], destination: { kind: "linear", teamId: "t1", connection: id } } as never, DEFAULT_TENANT);
    const first = (await readLinearRecordFresh(e, id, DEFAULT_TENANT))!;
    await updateConnection(e, "linear", id, { oauth: { ...first.oauth!, needsReconnect: true } }, DEFAULT_TENANT);
    expect((await integrations(e, admin)).linear.connections[0]!.needsReconnect).toBe(true);

    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    linear.state.org = "Acme renamed";
    const again = await connectFor(e, admin, "code_2");
    expect(again).toBe(id);
    const list = (await integrations(e, admin)).linear.connections;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, kind: "oauth", projects: ["p1"] });
    expect(list[0]!.needsReconnect).toBeUndefined();
    const rec = (await readLinearRecordFresh(e, id, DEFAULT_TENANT))!;
    expect(rec.token).toBe("acc_2");
    expect(rec.oauth).toMatchObject({ refreshToken: "ref_2", userId: "u1", orgId: "o1" });
    expect(rec.oauth!.needsReconnect).toBeUndefined();
    expect(rec.addedAt).toBe(first.addedAt);
    // The operator's name for it stays.
    expect(rec.name).toBe("Acme");
  });

  it("a different person in the same workspace adds a second connection", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const a = await connectFor(e, admin);
    linear.state.userId = "u2";
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    const b = await connectFor(e, admin, "code_2");
    expect(b).not.toBe(a);
    expect((await integrations(e, admin)).linear.connections).toHaveLength(2);
  });

  it("the same person in a different workspace adds a second connection", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const a = await connectFor(e, admin);
    linear.state.orgId = "o2";
    const b = await connectFor(e, admin, "code_2");
    expect(b).not.toBe(a);
    expect((await integrations(e, admin)).linear.connections).toHaveLength(2);
  });
});

describe("Reconnect tied to its connection", () => {
  async function startWith(e: Env, admin: string, b: Record<string, unknown>) {
    const res = await handleAdmin(req("/admin/api/integrations/linear/oauth/start", { method: "POST", headers: { Cookie: admin }, body: JSON.stringify({ return: "integrations", ...b }) }), e);
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const cookie = STATE_COOKIE.exec(res.headers.get("Set-Cookie") || "")![0];
    return { cookie, state: new URL(url).searchParams.get("state")! };
  }
  async function connect(e: Env, admin: string, b: Record<string, unknown> = {}, code = "code_1") {
    const { cookie, state } = await startWith(e, admin, b);
    return finish(e, `${admin}; ${cookie}`, { code, state });
  }
  const idOf = async (res: Response) => ((await res.json()) as { connection: { id: string } }).connection.id;
  const second = (linear: ReturnType<typeof fakeLinear>) => { linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 }); };

  it("start carries a valid connection id in the state cookie, beside s, v, t and r", async () => {
    const e = env(); const admin = await login(e);
    const c = decodeCookie((await startWith(e, admin, { reconnect: "abcdefghij" })).cookie) as Record<string, unknown>;
    expect(c.c).toBe("abcdefghij");
    expect(Object.keys(c).sort()).toEqual(["c", "r", "s", "t", "v"]);
  });

  it.each([["../x"], [7], [""], ["ABCDEFGHIJ"], [null]])("start ignores the reconnect %j, and still starts", async (bad) => {
    const e = env(); const admin = await login(e);
    const c = decodeCookie((await startWith(e, admin, { reconnect: bad })).cookie) as Record<string, unknown>;
    expect(Object.keys(c).sort()).toEqual(["r", "s", "t", "v"]);
  });

  it("the same workspace, another person: the connection is updated in place, its name kept", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    await updateConnection(e, "linear", x, { name: "Support desk" }, DEFAULT_TENANT);
    const before = (await readLinearRecordFresh(e, x, DEFAULT_TENANT))!;
    await updateConnection(e, "linear", x, { oauth: { ...before.oauth!, needsReconnect: true } }, DEFAULT_TENANT);
    second(linear);
    linear.state.userId = "u2"; linear.state.viewer = "Bea";
    const res = await connect(e, admin, { reconnect: x }, "code_2");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { connection: Record<string, unknown>; return: string };
    expect(body.return).toBe("integrations");
    expect(body.connection).toMatchObject({ id: x, kind: "oauth", name: "Support desk", viewer: "Bea" });
    expect(body.connection.needsReconnect).toBeUndefined();
    const rec = (await readLinearRecordFresh(e, x, DEFAULT_TENANT))!;
    expect(rec.token).toBe("acc_2");
    expect(rec.oauth).toMatchObject({ refreshToken: "ref_2", userId: "u2", orgId: "o1" });
    expect(rec.oauth!.needsReconnect).toBeUndefined();
    expect(rec.name).toBe("Support desk");
    expect(rec.viewer).toBe("Bea");
    expect((await integrations(e, admin)).linear.connections.map((c) => c.id)).toEqual([x]);
    // The new person is pointed at it.
    expect((e.CONFIG as unknown as { _map: Map<string, string> })._map.get("linear-signin:o1:u2")).toBe(x);
  });

  it("the new person's viewer replaces the old one's, and none clears it", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    second(linear);
    linear.state.userId = "u2"; linear.state.viewer = "";
    expect((await connect(e, admin, { reconnect: x }, "code_2")).status).toBe(200);
    const rec = (await readLinearRecordFresh(e, x, DEFAULT_TENANT))!;
    expect(rec.oauth!.userId).toBe("u2");
    expect(rec.viewer).toBeUndefined();
  });

  it("another workspace: 409, nothing revoked, nothing stored, the cookie spent", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    const map = (e.CONFIG as unknown as { _map: Map<string, string> })._map;
    const stored = new Map(map);
    second(linear);
    linear.state.orgId = "o2";
    const res = await connect(e, admin, { reconnect: x }, "code_2");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "different workspace" });
    expect(res.headers.get("Set-Cookie")).toMatch(/^__Host-bs_linear_oauth=;.*Max-Age=0/);
    // Not revoked: a revoke could end this person's grant behind another working sign-in.
    expect(linear.calls(REVOKE_URL)).toHaveLength(0);
    // Nothing written: every key as it was, the admin session's aside.
    const changed = [...new Set([...stored.keys(), ...map.keys()])].filter((k) => stored.get(k) !== map.get(k));
    expect(changed.filter((k) => !k.startsWith("admin"))).toEqual([]);
  });

  it("a connection that is gone: a sign-in as without reconnect", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    await removeConnection(e, "linear", x, DEFAULT_TENANT);
    second(linear);
    linear.state.orgId = "o2";
    const res = await connect(e, admin, { reconnect: x }, "code_2");
    expect(res.status).toBe(200);
    const y = await idOf(res);
    expect((await readLinearRecordFresh(e, y, DEFAULT_TENANT))!.oauth).toMatchObject({ orgId: "o2" });
    expect(linear.calls(REVOKE_URL)).toHaveLength(0);
  });

  it("a pasted key: a sign-in as without reconnect, the key left alone", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const key = await addConnection(e, "linear", { token: "lin_api_pasted" }, DEFAULT_TENANT);
    linear.state.orgId = "o2";
    const res = await connect(e, admin, { reconnect: key.id });
    expect(res.status).toBe(200);
    const y = await idOf(res);
    expect(y).not.toBe(key.id);
    expect((await readLinearRecordFresh(e, key.id, DEFAULT_TENANT))!.token).toBe("lin_api_pasted");
    expect((await readLinearRecordFresh(e, key.id, DEFAULT_TENANT))!.oauth).toBeUndefined();
  });

  it("the same workspace and the same person: still the one connection", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    second(linear);
    expect(await idOf(await connect(e, admin, { reconnect: x }, "code_2"))).toBe(x);
    expect((await integrations(e, admin)).linear.connections).toHaveLength(1);
  });

  // The test above passes with the reconnect branch deleted, because the person's own sign-in IS X.
  // Here the person signing in already holds Y in X's workspace, so only the reconnect branch sends
  // the new pair to X: without it, findLinearSignIn answers Y.
  it("the same workspace, a person who already holds Y: X is mended, Y left byte-identical", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    linear.state.userId = "u2";
    linear.state.token = () => json({ access_token: "acc_y", refresh_token: "ref_y", expires_in: 86399 });
    const y = await idOf(await connect(e, admin, {}, "code_y"));
    expect(y).not.toBe(x);
    const map = (e.CONFIG as unknown as { _map: Map<string, string> })._map;
    const yKey = `integration:linear:${y}`;
    const yBefore = map.get(yKey);
    // u2 signs in again, from X's Reconnect.
    second(linear);
    const res = await connect(e, admin, { reconnect: x }, "code_2");
    expect(res.status).toBe(200);
    expect(await idOf(res)).toBe(x);
    const rec = (await readLinearRecordFresh(e, x, DEFAULT_TENANT))!;
    expect(rec.token).toBe("acc_2");
    expect(rec.oauth).toMatchObject({ refreshToken: "ref_2", userId: "u2", orgId: "o1" });
    expect(map.get(yKey)).toBe(yBefore);
    expect((await integrations(e, admin)).linear.connections.map((c) => c.id).sort()).toEqual([x, y].sort());
  });

  // The person already holds a working sign-in Y in workspace B; a Reconnect
  // on X (workspace A) that signs in to B is refused, revokes nothing and leaves Y as it was.
  it("another workspace where the person already holds Y: 409, nothing revoked, Y byte-identical", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await idOf(await connect(e, admin));
    linear.state.orgId = "o2";
    linear.state.token = () => json({ access_token: "acc_y", refresh_token: "ref_y", expires_in: 86399 });
    const y = await idOf(await connect(e, admin, {}, "code_y"));
    expect(y).not.toBe(x);
    const map = (e.CONFIG as unknown as { _map: Map<string, string> })._map;
    const yKey = y === "default" ? "integration:linear" : `integration:linear:${y}`;
    const yBefore = map.get(yKey);
    expect(yBefore).toBeDefined();
    const pointerBefore = map.get("linear-signin:o2:u1");
    expect(pointerBefore).toBe(y);
    second(linear);
    const res = await connect(e, admin, { reconnect: x }, "code_2");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "different workspace" });
    expect(linear.calls(REVOKE_URL)).toHaveLength(0);
    expect(map.get(yKey)).toBe(yBefore);
    expect(map.get("linear-signin:o2:u1")).toBe(pointerBefore);
  });
});

/**
 * A KV whose `list` does not show keys written once `lag.on` is set, as Cloudflare's eventually
 * consistent `list` can miss a key written seconds ago. Keyed reads see everything, as they do
 * there.
 */
function laggyKV() {
  const kv = fakeKV();
  const lag = { on: false };
  const fresh = new Set<string>();
  const put = kv.put.bind(kv);
  kv.put = async (k: string, v: string) => { if (lag.on) fresh.add(k); return put(k, v); };
  const list = kv.list.bind(kv);
  kv.list = async (o?: { prefix?: string }) => {
    const r = await list(o);
    return { ...r, keys: r.keys.filter((k) => !fresh.has(k.name)) };
  };
  return { kv, lag };
}
/** Every stored Linear connection holding a sign-in, read from the map, not through `list`. */
const signIns = (kv: ReturnType<typeof fakeKV>) =>
  [...kv._map].filter(([k, v]) => k.startsWith("integration:linear") && "oauth" in (JSON.parse(v) as object)).map(([k]) => k);

describe("a second sign-in moments after the first", () => {
  it("updates the first in place although `list` has not caught up with it", async () => {
    const { kv, lag } = laggyKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    // A pasted key holds `default`, so the sign-in gets an id only `list` would show.
    await addConnection(e, "linear", { token: "lin_api_pasted" }, DEFAULT_TENANT);
    lag.on = true;
    const linear = fakeLinear();
    const first = await connectFor(e, admin);
    expect(first).not.toBe("default");
    // The second finish as another isolate would run it: no in-memory pointer,
    // so only the KV pointer can find the first.
    __resetSignInPointers();
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    const second = await connectFor(e, admin, "code_2");
    expect(second).toBe(first);
    expect(signIns(kv)).toEqual([`integration:linear:${first}`]);
    expect((await readLinearRecordFresh(e, first, DEFAULT_TENANT))!.token).toBe("acc_2");
  });

  it("writes the pointer in the tenant's store, by Linear's ids", async () => {
    const { kv } = laggyKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    fakeLinear({ orgId: "o:1", userId: "u/1" });
    const id = await connectFor(e, admin);
    expect(kv._map.get(`linear-signin:${encodeURIComponent("o:1")}:${encodeURIComponent("u/1")}`)).toBe(id);
  });

  it("an in-place update writes the pointer too, so a stored sign-in with no pointer gains one", async () => {
    const { kv } = laggyKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    const linear = fakeLinear();
    const id = await connectFor(e, admin);
    kv._map.delete("linear-signin:o1:u1");
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    expect(await connectFor(e, admin, "code_2")).toBe(id);
    expect(kv._map.get("linear-signin:o1:u1")).toBe(id);
  });

  it("never answers a pointer whose connection was removed", async () => {
    const { kv } = laggyKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    fakeLinear();
    const id = await connectFor(e, admin);
    await removeConnection(e, "linear", id, DEFAULT_TENANT);
    expect(kv._map.get("linear-signin:o1:u1")).toBe(id);
    expect(await findLinearSignIn(e, DEFAULT_TENANT, "o1", "u1")).toBeUndefined();
  });

  it("never answers a pointer whose connection now holds someone else", async () => {
    const { kv } = laggyKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    fakeLinear();
    const id = await connectFor(e, admin);
    const rec = (await readLinearRecordFresh(e, id, DEFAULT_TENANT))!;
    await updateConnection(e, "linear", id, { token: "acc_x", oauth: { ...rec.oauth!, userId: "u9" } }, DEFAULT_TENANT);
    expect(kv._map.get("linear-signin:o1:u1")).toBe(id);
    expect(await findLinearSignIn(e, DEFAULT_TENANT, "o1", "u1")).toBeUndefined();
    // The positive control: the same pointer, the record still that person's, is answered.
    await updateConnection(e, "linear", id, { token: "acc_y", oauth: rec.oauth! }, DEFAULT_TENANT);
    expect(await findLinearSignIn(e, DEFAULT_TENANT, "o1", "u1")).toBe(id);
  });

  it("a pointer to another tenant's id is not read across tenants", async () => {
    const { kv, lag } = laggyKV();
    const e = env(SETTINGS, kv);
    const tA = mintTenantId("tenantA");
    const tB = mintTenantId("tenantB");
    await addConnection(e, "linear", { token: "lin_api_a" }, tA);
    await addConnection(e, "linear", { token: "lin_api_b" }, tB);
    lag.on = true;
    const now = Date.now();
    const added = await addConnection(e, "linear", { token: "acc_a", oauth: { refreshToken: "r", accessExpiresAt: now + 86_400_000, refreshIssuedAt: now, userId: "u1", orgId: "o1" } }, tA);
    expect(kv._map.get(`tenantA/linear-signin:o1:u1`)).toBe(added.id);
    expect(await findLinearSignIn(e, tA, "o1", "u1")).toBe(added.id);
    expect(await findLinearSignIn(e, tB, "o1", "u1")).toBeUndefined();
  });
});

/**
 * Cloudflare KV caches a missing key's answer at the edge, so the pointer a first
 * sign-in read as missing just before writing it can still read as missing on a second sign-in
 * seconds later. This KV models that for the pointer and connection keys once `on` is set: a key
 * read as missing keeps answering missing, whatever is written after. Its `list` lags too, as
 * laggyKV's does, so the scan cannot stand in for the pointer.
 */
function negativeCacheKV() {
  const { kv, lag } = laggyKV();
  const missed = new Set<string>();
  const get = kv.get.bind(kv);
  kv.get = async (k: string) => {
    if (!lag.on || !/(^|\/)(linear-signin:|integration:)/.test(k)) return get(k);
    if (missed.has(k)) return null;
    const v = await get(k);
    if (v === null) missed.add(k);
    return v;
  };
  return { kv, lag, missed };
}
/** The Durable Object's storage, as a Map behind its async get and put. */
function fakeDOState() {
  const m = new Map<string, unknown>();
  return { _map: m, storage: { get: async (k: string) => m.get(k), put: async (k: string, v: unknown) => { m.set(k, v); } } };
}
/**
 * A LINEAR_REFRESH namespace: one LinearRefresh per name, each with its own storage, reached the
 * way the Worker reaches it (a Request through the stub's fetch). The class comes from a module
 * graph of its own, as an object runs in an isolate of its own: its config cache, queues and
 * in-memory pointers are not the Worker's, so a test can see what the Worker's own cache still
 * holds after the object wrote.
 */
async function refreshNamespace(e: Env) {
  vi.resetModules();
  const { LinearRefresh: Isolated } = await import("../src/linear-refresh-do");
  expect(Isolated, "control: the object's class is not the Worker's module instance").not.toBe(LinearRefresh);
  const objects = new Map<string, InstanceType<typeof Isolated>>();
  const names: string[] = [];
  const ns = {
    idFromName: (n: string) => { names.push(n); return n; },
    get: (id: string) => {
      let o = objects.get(id);
      if (!o) { o = new Isolated(fakeDOState() as never, e); objects.set(id, o); }
      const obj = o;
      return { fetch: (url: string, init?: RequestInit) => obj.fetch(new Request(url, init)) };
    },
  };
  (e as { LINEAR_REFRESH?: unknown }).LINEAR_REFRESH = ns;
  return { names, objects };
}

describe("one person's sign-ins are stored one at a time", () => {
  async function both(e: Env, admin: string, linear: ReturnType<typeof fakeLinear>) {
    // Neither exchange answers until both have asked, so both finishes are past it before either
    // stores anything.
    let n = 0;
    let release!: () => void;
    const bothAsked = new Promise<void>((r) => { release = r; });
    linear.state.token = async () => {
      const k = ++n;
      if (k === 2) release();
      await bothAsked;
      return json({ access_token: `acc_${k}`, refresh_token: `ref_${k}`, expires_in: 86399 });
    };
    const a = await started(e, admin);
    const b = await started(e, admin);
    const [ra, rb] = await Promise.all([
      finish(e, `${admin}; ${a.cookie}`, { code: "code_a", state: a.state }),
      finish(e, `${admin}; ${b.cookie}`, { code: "code_b", state: b.state }),
    ]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    return [((await ra.json()) as { connection: { id: string } }).connection.id, ((await rb.json()) as { connection: { id: string } }).connection.id];
  }

  it("without the binding (the Node self-host): two finishes at the same instant give one connection", async () => {
    const kv = fakeKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    // A pasted key holds `default`: two adds into an empty list would both take `default`, and so
    // land on one key whatever the serialization.
    await addConnection(e, "linear", { token: "lin_api_pasted" }, DEFAULT_TENANT);
    const linear = fakeLinear();
    const [a, b] = await both(e, admin, linear);
    expect(b).toBe(a);
    expect(signIns(kv)).toHaveLength(1);
  });

  it("with the binding: two finishes at the same instant give one connection, through the person's own object", async () => {
    const kv = fakeKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    const { names } = await refreshNamespace(e);
    // A pasted key holds `default`: two adds into an empty list would both take `default`, and so
    // land on one key whatever the serialization.
    await addConnection(e, "linear", { token: "lin_api_pasted" }, DEFAULT_TENANT);
    const linear = fakeLinear();
    const [a, b] = await both(e, admin, linear);
    expect(b).toBe(a);
    expect(signIns(kv)).toHaveLength(1);
    expect(names).toEqual([`signin:${DEFAULT_TENANT}:o1:u1`, `signin:${DEFAULT_TENANT}:o1:u1`]);
  });

  it("with the binding: a pointer that keeps reading as missing does not cause a second connection", async () => {
    const { kv, lag, missed } = negativeCacheKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    await refreshNamespace(e);
    // A pasted key holds `default`, so the sign-in gets an id only `list` would show.
    await addConnection(e, "linear", { token: "lin_api_pasted" }, DEFAULT_TENANT);
    lag.on = true;
    const linear = fakeLinear();
    const first = await connectFor(e, admin);
    // The fake did what the edge does: the pointer read as missing before it was written.
    expect(missed.has("linear-signin:o1:u1")).toBe(true);
    expect(kv._map.get("linear-signin:o1:u1")).toBe(first);
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    expect(await connectFor(e, admin, "code_2")).toBe(first);
    expect(signIns(kv)).toEqual([`integration:linear:${first}`]);
    expect((await readLinearRecordFresh(e, first, DEFAULT_TENANT))!.token).toBe("acc_2");
  });

  it("without the binding, in one isolate: the same, from a short-lived map the add sets", async () => {
    const { kv, lag } = negativeCacheKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    await addConnection(e, "linear", { token: "lin_api_pasted" }, DEFAULT_TENANT);
    lag.on = true;
    const linear = fakeLinear();
    const first = await connectFor(e, admin);
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    expect(await connectFor(e, admin, "code_2")).toBe(first);
    expect(signIns(kv)).toEqual([`integration:linear:${first}`]);
  });

  it("the object answers a Reconnect to another workspace as 409, storing nothing", async () => {
    const kv = fakeKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    await refreshNamespace(e);
    const linear = fakeLinear();
    const x = await connectFor(e, admin);
    const stored = new Map(kv._map);
    linear.state.orgId = "o2";
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    const res = await handleAdmin(req("/admin/api/integrations/linear/oauth/start", { method: "POST", headers: { Cookie: admin }, body: JSON.stringify({ return: "integrations", reconnect: x }) }), e);
    const cookie = STATE_COOKIE.exec(res.headers.get("Set-Cookie") || "")![0];
    const state = new URL(((await res.json()) as { url: string }).url).searchParams.get("state")!;
    const out = await finish(e, `${admin}; ${cookie}`, { code: "code_2", state });
    expect(out.status).toBe(409);
    expect(await out.json()).toEqual({ error: "different workspace" });
    const changed = [...new Set([...stored.keys(), ...kv._map.keys()])].filter((k) => stored.get(k) !== kv._map.get(k));
    expect(changed.filter((k) => !k.startsWith("admin"))).toEqual([]);
  });
});
describe("after a sign-in stored through the object", () => {
  async function reconnectStart(e: Env, admin: string, x: string) {
    const res = await handleAdmin(req("/admin/api/integrations/linear/oauth/start", { method: "POST", headers: { Cookie: admin }, body: JSON.stringify({ return: "integrations", reconnect: x }) }), e);
    const cookie = STATE_COOKIE.exec(res.headers.get("Set-Cookie") || "")![0];
    return { cookie, state: new URL(((await res.json()) as { url: string }).url).searchParams.get("state")! };
  }

  it("the Worker's own cache no longer holds the old record: a Reconnect reads as mended at once", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const x = await connectFor(e, admin);
    const rec = (await readLinearRecordFresh(e, x, DEFAULT_TENANT))!;
    await updateConnection(e, "linear", x, { oauth: { ...rec.oauth!, needsReconnect: true } }, DEFAULT_TENANT);
    // The page the operator Reconnects from fills this isolate's cache with X marked.
    expect((await integrations(e, admin)).linear.connections.find((c) => c.id === x)!.needsReconnect).toBe(true);
    await refreshNamespace(e);
    linear.state.token = () => json({ access_token: "acc_2", refresh_token: "ref_2", expires_in: 86399 });
    const { cookie, state } = await reconnectStart(e, admin, x);
    expect((await finish(e, `${admin}; ${cookie}`, { code: "code_2", state })).status).toBe(200);
    expect((await readLinearRecordFresh(e, x, DEFAULT_TENANT))!.oauth!.needsReconnect, "control: the object stored it").toBeUndefined();
    expect((await integrations(e, admin)).linear.connections.find((c) => c.id === x)!.needsReconnect).toBeUndefined();
    expect(await getLinearAuthorization(e, x, DEFAULT_TENANT)).toEqual({ ok: true, authorization: "Bearer acc_2" });
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("unreachable"))],
    ["answers 400 (an object without /signin)", async () => new Response(JSON.stringify({ error: "bad request" }), { status: 400 })],
    ["answers nonsense", async () => new Response(JSON.stringify({ ok: true }))],
  ])("an object that %s: 502 could not connect, the cookie spent, nothing stored", async (_label, answer) => {
    const kv = fakeKV();
    const e = env(SETTINGS, kv); const admin = await login(e);
    fakeLinear();
    (e as { LINEAR_REFRESH?: unknown }).LINEAR_REFRESH = { idFromName: (n: string) => n, get: () => ({ fetch: answer }) };
    const { cookie, state } = await started(e, admin);
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "could not connect" });
    expect(res.headers.get("Set-Cookie")).toMatch(/^__Host-bs_linear_oauth=;.*Max-Age=0/);
    expect(signIns(kv)).toEqual([]);
  });
});

describe("the callback", () => {
  const cb = (q: string) => new Request(`https://relay.test/admin/oauth/linear/callback${q}`);

  it("hands the code and state to the panel in the fragment", async () => {
    const res = handleLinearCallback(cb("?code=c&state=s"), "/admin/");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/admin/#linear=c&state=s");
  });

  it("says when the person declined", () => {
    const res = handleLinearCallback(cb("?error=access_denied&state=s"), "/admin/");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/admin/#linear-error=denied&state=s");
  });

  it("says any other failure without naming Linear's error", () => {
    const res = handleLinearCallback(cb("?error=invalid_scope&state=s"), "/admin/");
    expect(res.headers.get("Location")).toBe("/admin/#linear-error=failed&state=s");
  });

  it("encodes what it carries", () => {
    const res = handleLinearCallback(cb("?code=a%26linear%3Dx&state=s%23t"), "/admin/");
    expect(res.headers.get("Location")).toBe("/admin/#linear=a%26linear%3Dx&state=s%23t");
  });

  it("sets no cookie, logs nothing, and its body names neither value", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    for (const q of ["?code=code_secret_9&state=state_secret_9", "?error=access_denied&state=state_secret_9"]) {
      const res = handleLinearCallback(cb(q), "/admin/");
      expect(res.status).toBe(302);
      expect(res.headers.get("Set-Cookie")).toBeNull();
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const text = await res.text();
      expect(text).not.toContain("code_secret_9");
      expect(text).not.toContain("state_secret_9");
    }
    expect(spies.flatMap((s) => s.mock.calls)).toEqual([]);
  });

  it("is routed by the worker without a session", async () => {
    const e = env();
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await worker.fetch(cb("?code=c&state=s"), e, ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/admin/#linear=c&state=s");
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });
});

describe("PUT and DELETE on a sign-in", () => {
  async function signedIn(e: Env, admin: string) {
    const linear = fakeLinear();
    const { cookie, state } = await started(e, admin);
    const res = await finish(e, `${admin}; ${cookie}`, { code: "code_1", state });
    const id = ((await res.json()) as { connection: { id: string } }).connection.id;
    linear.mock.mockClear();
    return { id, linear };
  }

  it("a key for a sign-in is refused before it is sent to Linear", async () => {
    const e = env(); const admin = await login(e);
    const { id, linear } = await signedIn(e, admin);
    const res = await handleAdmin(req(`/admin/api/integrations/linear/${id}`, { method: "PUT", headers: { Cookie: admin }, body: JSON.stringify({ token: "lin_pasted" }) }), e);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "a sign-in has no key to replace" });
    expect(linear.mock).not.toHaveBeenCalled();
    expect((await readLinearRecordFresh(e, id, DEFAULT_TENANT))?.token).toBe("acc_1");
  });

  it("a sign-in can still be renamed", async () => {
    const e = env(); const admin = await login(e);
    const { id } = await signedIn(e, admin);
    const res = await handleAdmin(req(`/admin/api/integrations/linear/${id}`, { method: "PUT", headers: { Cookie: admin }, body: JSON.stringify({ name: "Work" }) }), e);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { connection: { name: string } }).connection.name).toBe("Work");
  });

  it("disconnecting revokes the access token, then removes and unindexes it", async () => {
    const e = env(); const admin = await login(e);
    const { id, linear } = await signedIn(e, admin);
    expect(indexed(e, id)).toBe(true);
    const res = await handleAdmin(req(`/admin/api/integrations/linear/${id}`, { method: "DELETE", headers: { Cookie: admin } }), e);
    expect(res.status).toBe(200);
    const revokes = linear.calls(REVOKE_URL);
    expect(revokes).toHaveLength(1);
    expect(new URLSearchParams(String((revokes[0]![1] as RequestInit).body)).get("token")).toBe("acc_1");
    expect((await integrations(e, admin)).linear.connections).toHaveLength(0);
    expect(indexed(e, id)).toBe(false);
  });

  it("disconnecting still removes the connection when the revoke throws", async () => {
    const e = env(); const admin = await login(e);
    const { id, linear } = await signedIn(e, admin);
    linear.state.revoke = () => { throw new Error("offline"); };
    const res = await handleAdmin(req(`/admin/api/integrations/linear/${id}`, { method: "DELETE", headers: { Cookie: admin } }), e);
    expect(res.status).toBe(200);
    expect(linear.calls(REVOKE_URL)).toHaveLength(1);
    expect((await integrations(e, admin)).linear.connections).toHaveLength(0);
    expect(indexed(e, id)).toBe(false);
  });

  it("disconnecting a pasted key calls no revoke", async () => {
    const e = env(); const admin = await login(e);
    const linear = fakeLinear();
    const add = await handleAdmin(req("/admin/api/integrations/linear", { method: "POST", headers: { Cookie: admin }, body: JSON.stringify({ token: "lin_pasted" }) }), e);
    expect(add.status).toBe(200);
    const id = ((await add.json()) as { connection: { id: string } }).connection.id;
    linear.mock.mockClear();
    const res = await handleAdmin(req(`/admin/api/integrations/linear/${id}`, { method: "DELETE", headers: { Cookie: admin } }), e);
    expect(res.status).toBe(200);
    expect((await integrations(e, admin)).linear.connections, "the delete took effect").toHaveLength(0);
    expect(linear.mock).not.toHaveBeenCalled();
  });
});

describe("identify", () => {
  it("returns the Linear user and workspace ids", async () => {
    const linear = fakeLinear();
    const v = await identify("linear", "Bearer acc_1");
    expect(v).toEqual({ ok: true, name: "Acme", viewer: "Op", userId: "u1", orgId: "o1" });
    const q = JSON.parse(String((linear.calls(GRAPHQL_URL)[0]![1] as RequestInit).body)).query as string;
    expect(q.replace(/\s+/g, " ")).toContain("viewer { id name }");
    expect(q.replace(/\s+/g, " ")).toContain("organization { id name }");
  });

  it("leaves the ids out when Linear gives none", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ data: { viewer: { name: "Op" }, organization: { name: "Acme" } } })));
    expect(await identify("linear", "lin_key")).toEqual({ ok: true, name: "Acme", viewer: "Op" });
  });
});
