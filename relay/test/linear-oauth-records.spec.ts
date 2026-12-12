import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { fakeKV } from "./helpers/fakeKV";
import * as store from "../src/config-store";
import { submitToLinear } from "../src/linear";
import { getLinearAuthorization } from "../src/linear-oauth";
import { handleAdmin } from "../src/admin-api";
import { PermanentError } from "../src/destinations/outcome";
import { req } from "./helpers/adminReq";
import type { Env, ProjectConfig, Meta } from "../src/types";

const oauth = (over: Partial<store.LinearOAuth> = {}): store.LinearOAuth => ({
  refreshToken: "rt_secret", accessExpiresAt: 2_000_000_000_000, refreshIssuedAt: 1_700_000_000_000, userId: "u1", orgId: "o1", ...over,
});
const ID = "abcdefghij";
function env(initial: Record<string, string> = {}, over: Partial<Env> = {}) {
  const kv = fakeKV(initial);
  return { e: { CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length", ...over } as unknown as Env, kv };
}
const oauthDefault = (o = oauth()) => ({ "integration:linear": JSON.stringify({ token: "at_x", oauth: o }) });
beforeEach(() => store.invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("OAuth records", () => {
  it("survive a write and the loadConfig read path, including needsReconnect", async () => {
    const { e } = env();
    const added = await store.addConnection(e, "linear", { token: "at_x", oauth: oauth({ needsReconnect: true }) }, DEFAULT_TENANT);
    store.invalidateConfigCache();
    const rec = (await store.loadConfig(e, DEFAULT_TENANT)).connections.linear.get(added.id);
    expect(rec?.oauth).toEqual(oauth({ needsReconnect: true }));
  });
  it("survive the keyed findRecord fallback", async () => {
    const { e } = env({ [`integration:linear:${ID}`]: JSON.stringify({ token: "at_x", oauth: oauth({ needsReconnect: true }) }) });
    // Not in the listing-built map: only the keyed read can find it.
    const s = await store.getConnection(e, "linear", ID, DEFAULT_TENANT);
    expect(s).toMatchObject({ id: ID, kind: "oauth", needsReconnect: true });
    expect(await getLinearAuthorization(e, ID, DEFAULT_TENANT)).toEqual({ ok: false, reason: "reconnect" });
  });
  it("a malformed oauth part is read as a key record", async () => {
    for (const bad of [{ accessExpiresAt: 1, refreshIssuedAt: 1, userId: "u", orgId: "o" }, { ...oauth(), accessExpiresAt: "soon" }]) {
      store.invalidateConfigCache();
      const { e } = env({ "integration:linear": JSON.stringify({ token: "lin_k", oauth: bad }), [`integration:linear:${ID}`]: JSON.stringify({ token: "lin_k2", oauth: bad }) });
      const list = await store.listConnections(e, "linear", DEFAULT_TENANT);
      expect(list.every((s) => s.kind === "key")).toBe(true);
      expect(await getLinearAuthorization(e, "default", DEFAULT_TENANT)).toEqual({ ok: true, authorization: "lin_k" });
      expect((await store.getConnection(e, "linear", ID, DEFAULT_TENANT))?.kind).toBe("key");
    }
  });
});

describe("summaries", () => {
  it("kind is oauth for a sign-in, key for a pasted key and for LINEAR_TOKEN", async () => {
    const { e } = env({ [`integration:linear:${ID}`]: JSON.stringify({ token: "at_x", oauth: oauth() }) }, { LINEAR_TOKEN: "lin_env0000" });
    const list = await store.listConnections(e, "linear", DEFAULT_TENANT);
    expect(list.find((s) => s.id === "default")).toMatchObject({ kind: "key", fromEnv: true });
    expect(list.find((s) => s.id === ID)?.kind).toBe("oauth");
    const { e: e2 } = env({ "integration:linear": JSON.stringify({ token: "lin_pasted" }) });
    expect((await store.listConnections(e2, "linear", DEFAULT_TENANT))[0]?.kind).toBe("key");
  });
  it("needsReconnect shows only when set, and no summary carries the refresh token", async () => {
    const { e } = env({ ...oauthDefault(), [`integration:linear:${ID}`]: JSON.stringify({ token: "at_y", oauth: oauth({ needsReconnect: true }) }) });
    const list = await store.listConnections(e, "linear", DEFAULT_TENANT);
    expect(list.find((s) => s.id === "default")).not.toHaveProperty("needsReconnect");
    expect(list.find((s) => s.id === ID)?.needsReconnect).toBe(true);
    expect(JSON.stringify(list)).not.toContain("rt_secret");
    const added = await store.addConnection(e, "linear", { token: "at_z", oauth: oauth(), notDefault: true }, DEFAULT_TENANT);
    expect(added.kind).toBe("oauth");
    expect(JSON.stringify(added)).not.toContain("rt_secret");
  });
});

describe("getLinearAuthorization", () => {
  it("returns the raw key for a key, Bearer for a sign-in", async () => {
    const { e } = env({ "integration:linear": JSON.stringify({ token: "lin_api_x" }), [`integration:linear:${ID}`]: JSON.stringify({ token: "at_x", oauth: oauth() }) });
    expect(await getLinearAuthorization(e, "default", DEFAULT_TENANT)).toEqual({ ok: true, authorization: "lin_api_x" });
    expect(await getLinearAuthorization(e, ID, DEFAULT_TENANT)).toEqual({ ok: true, authorization: "Bearer at_x" });
  });
  it("needsReconnect gives reconnect, an absent id gives missing, undefined resolves default", async () => {
    const { e } = env({ ...oauthDefault(oauth({ needsReconnect: true })) });
    expect(await getLinearAuthorization(e, undefined, DEFAULT_TENANT)).toEqual({ ok: false, reason: "reconnect" });
    expect(await getLinearAuthorization(e, "zzzzzzzzzz", DEFAULT_TENANT)).toEqual({ ok: false, reason: "missing" });
    store.invalidateConfigCache();
    const { e: e2 } = env(oauthDefault());
    expect(await getLinearAuthorization(e2, undefined, DEFAULT_TENANT)).toEqual({ ok: true, authorization: "Bearer at_x" });
  });
});

describe("filing", () => {
  const project: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"] };
  const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
  const ok = () => new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { id: "i1", identifier: "E-1", url: "https://linear.app/x/issue/E-1" } } } }), { status: 200 });
  it("an OAuth project's issueCreate carries Bearer", async () => {
    const f = vi.fn().mockResolvedValue(ok()); vi.stubGlobal("fetch", f);
    const { e } = env(oauthDefault());
    await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT);
    expect(((f.mock.calls[0]![1] as RequestInit).headers as Record<string, string>)["Authorization"]).toBe("Bearer at_x");
  });
  it("needsReconnect is a permanent failure with the exact message and no call", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { e } = env(oauthDefault(oauth({ needsReconnect: true })));
    const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear access for this connection was removed. Reconnect it.");
    expect(f).not.toHaveBeenCalled();
  });
  it("a missing connection says no key is connected, or that the project's connection was removed", async () => {
    const { e } = env();
    expect((await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x)).message).toBe("no Linear key is connected");
    const p: ProjectConfig = { ...project, destination: { kind: "linear", teamId: "team-uuid", connection: "zzzzzzzzzz" } };
    expect((await submitToLinear(e, p, meta, null, null, DEFAULT_TENANT).catch((x) => x)).message).toBe("the connection this project uses was removed");
  });
});

describe("admin routes", () => {
  async function login(e: Env): Promise<string> {
    await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
    const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
    return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
  }
  it("teams sends Bearer for an OAuth connection", async () => {
    const { e } = env(oauthDefault()); const cookie = await login(e);
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { teams: { pageInfo: { hasNextPage: false }, nodes: [] } } }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const res = await handleAdmin(req("/admin/api/integrations/linear/default/teams", { headers: { Cookie: cookie } }), e);
    expect(res.status).toBe(200);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer at_x" });
  });
  it("test sends Bearer for an OAuth connection", async () => {
    const { e } = env(oauthDefault()); const cookie = await login(e);
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const res = await handleAdmin(req("/admin/api/integrations/linear/default/test", { method: "POST", headers: { Cookie: cookie }, body: "{}" }), e);
    expect(await res.json()).toMatchObject({ ok: true });
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer at_x" });
  });
});

describe("updateConnection on an OAuth record", () => {
  it("refuses a new token without oauth (Replace key does not apply)", async () => {
    const { e, kv } = env(oauthDefault());
    const before = kv._map.get("integration:linear");
    expect(await store.updateConnection(e, "linear", "default", { token: "lin_new" }, DEFAULT_TENANT)).toBe(false);
    expect(kv._map.get("integration:linear")).toBe(before);
  });
  it("allows token together with oauth, replacing the whole oauth part", async () => {
    const { e } = env(oauthDefault(oauth({ needsReconnect: true })));
    const next = oauth({ refreshToken: "rt_new", accessExpiresAt: 2_100_000_000_000 });
    expect(await store.updateConnection(e, "linear", "default", { token: "at_new", oauth: next }, DEFAULT_TENANT)).toBe(true);
    store.invalidateConfigCache();
    expect(await getLinearAuthorization(e, "default", DEFAULT_TENANT)).toEqual({ ok: true, authorization: "Bearer at_new" });
    expect((await store.loadConfig(e, DEFAULT_TENANT)).connections.linear.get("default")?.oauth).toEqual(next);
  });
  it("still allows a rename or viewer patch", async () => {
    const { e } = env(oauthDefault());
    expect(await store.updateConnection(e, "linear", "default", { name: "Mine" }, DEFAULT_TENANT)).toBe(true);
    expect(await store.getConnection(e, "linear", "default", DEFAULT_TENANT)).toMatchObject({ name: "Mine", kind: "oauth" });
  });
});
