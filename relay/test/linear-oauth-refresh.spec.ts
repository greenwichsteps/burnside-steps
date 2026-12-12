// Refreshing a Linear sign-in, one at a time, and keeping idle ones alive.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT, mintTenantId } from "../src/storage";
import { fakeKV } from "./helpers/fakeKV";
import * as store from "../src/config-store";
import {
  getLinearAuthorization, refreshLinearConnection, refreshThroughLock, singleFlight, keepAliveLinear,
  exchangeLinearCode, revokeLinearToken, keepAliveLapTooLong, IN_PROCESS_REFRESH_COST,
} from "../src/linear-oauth";
import { submitToLinear } from "../src/linear";
import { LinearRefresh } from "../src/linear-refresh-do";
import { handleAdmin } from "../src/admin-api";
import { PermanentError } from "../src/destinations/outcome";
import { req } from "./helpers/adminReq";
import type { Env, ProjectConfig, Meta } from "../src/types";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const DAY = 86_400_000;
const ID = "abcdefghij";
const TOKEN_URL = "https://api.linear.app/oauth/token";
// Every secret this file hands the code under test, so the log check below can look for each.
const SECRETS = ["at_old", "rt_old", "at_new", "rt_new", "the_code", "the_verifier", "client_secret_x", "at_revoke", "at_recon", "rt_recon"];

const oauth = (over: Partial<store.LinearOAuth> = {}): store.LinearOAuth => ({
  refreshToken: "rt_old", accessExpiresAt: NOW + 4 * MIN, refreshIssuedAt: NOW - DAY, userId: "u1", orgId: "o1", ...over,
});
const rec = (o = oauth(), token = "at_old") => JSON.stringify({ token, addedAt: 1, oauth: o });
function env(initial: Record<string, string> = {}, over: Partial<Env> = {}) {
  const kv = fakeKV(initial);
  const e = {
    CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length",
    LINEAR_OAUTH_CLIENT_ID: "client_id_x", LINEAR_OAUTH_CLIENT_SECRET: "client_secret_x", ...over,
  } as unknown as Env;
  return { e, kv };
}
const tokenAnswer = (access = "at_new", refresh = "rt_new") =>
  new Response(JSON.stringify({ access_token: access, refresh_token: refresh, expires_in: 86399, token_type: "Bearer", scope: "read,issues:create" }), { status: 200 });
const form = (init: RequestInit | undefined) => Object.fromEntries(new URLSearchParams(String(init?.body)));
const tokenCalls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(([u]) => String(u) === TOKEN_URL);

let logs: unknown[][];
beforeEach(() => {
  store.invalidateConfigCache();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  logs = [];
  for (const m of ["error", "log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a); });
});
afterEach(() => {
  // Nothing logged carries a token, a refresh token, a code, a verifier or the client secret.
  const text = logs.map((a) => a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")).join("\n");
  for (const s of SECRETS) expect(text, `a log line carried ${s}`).not.toContain(s);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("getLinearAuthorization refreshes only near expiry", () => {
  it("10 minutes away: no Linear call, the stored token", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": rec(oauth({ accessExpiresAt: NOW + 10 * MIN })) });
    expect(await getLinearAuthorization(e, undefined, DEFAULT_TENANT)).toEqual({ ok: true, authorization: "Bearer at_old" });
    expect(f).not.toHaveBeenCalled();
  });
  it("4 minutes away: one refresh call, the new pair stored, the new token returned", async () => {
    const f = vi.fn().mockResolvedValue(tokenAnswer()); vi.stubGlobal("fetch", f);
    const { e, kv } = env({ [`integration:linear:${ID}`]: rec() });
    expect(await getLinearAuthorization(e, ID, DEFAULT_TENANT)).toEqual({ ok: true, authorization: "Bearer at_new" });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TOKEN_URL);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(form(init)).toEqual({ grant_type: "refresh_token", refresh_token: "rt_old", client_id: "client_id_x", client_secret: "client_secret_x" });
    const stored = JSON.parse(kv._map.get(`integration:linear:${ID}`)!);
    expect(stored.token).toBe("at_new");
    expect(stored.oauth).toEqual({ refreshToken: "rt_new", accessExpiresAt: NOW + 86399 * 1000, refreshIssuedAt: NOW, userId: "u1", orgId: "o1" });
    // A refresh is not a new connection: its place in the list stays where it was.
    expect(stored.addedAt).toBe(1);
  });
  it("a pasted key is never refreshed", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": JSON.stringify({ token: "lin_api_x" }) });
    expect(await getLinearAuthorization(e, undefined, DEFAULT_TENANT)).toEqual({ ok: true, authorization: "lin_api_x" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("one refresh at a time", () => {
  it("two callers in the same tick on an expired connection make exactly one token call", async () => {
    let answer!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { answer = r; })); vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": rec(oauth({ accessExpiresAt: NOW - MIN })) });
    const a = getLinearAuthorization(e, undefined, DEFAULT_TENANT);
    const b = getLinearAuthorization(e, undefined, DEFAULT_TENANT);
    // Hold Linear's answer until both callers have had every chance to reach it.
    await vi.waitFor(() => expect(f).toHaveBeenCalled());
    for (let i = 0; i < 20; i++) await Promise.resolve();
    answer(tokenAnswer());
    expect(await Promise.all([a, b])).toEqual([{ ok: true, authorization: "Bearer at_new" }, { ok: true, authorization: "Bearer at_new" }]);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("singleFlight shares one pending call per key and forgets it once settled", async () => {
    let release!: () => void;
    const fn = vi.fn(() => new Promise<number>((r) => { release = () => r(7); }));
    const p1 = singleFlight("k", fn);
    const p2 = singleFlight("k", fn);
    expect(fn).toHaveBeenCalledTimes(1);
    release();
    expect(await Promise.all([p1, p2])).toEqual([7, 7]);
    const fn2 = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(8);
    await expect(singleFlight("k", fn2)).rejects.toThrow("boom");
    expect(await singleFlight("k", fn2)).toBe(8);
    expect(fn2).toHaveBeenCalledTimes(2);
  });
  it("singleFlight keys are separate", async () => {
    const fn = vi.fn(async () => 1);
    await Promise.all([singleFlight("a", fn), singleFlight("b", fn)]);
    expect(fn).toHaveBeenCalledTimes(2);
  });
  it("refreshLinearConnection re-reads: a record another writer made fresh needs no call", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { e, kv } = env({ "integration:linear": rec() });
    // Warm the cache with the expiring record, then let another writer refresh it behind the cache.
    await store.loadConfig(e, DEFAULT_TENANT);
    kv._map.set("integration:linear", rec(oauth({ refreshToken: "rt_new", accessExpiresAt: NOW + DAY, refreshIssuedAt: NOW }), "at_new"));
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: true, authorization: "Bearer at_new" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("a refresh Linear refuses", () => {
  const project: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"] };
  const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
  it.each([
    ["400 invalid_grant", () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })],
  ])("%s marks needsReconnect, and filing fails permanently", async (_n, answer) => {
    const f = vi.fn().mockImplementation(async () => answer()); vi.stubGlobal("fetch", f);
    const { e, kv } = env({ "integration:linear": rec() });
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: false, reason: "reconnect" });
    const stored = JSON.parse(kv._map.get("integration:linear")!);
    expect(stored.oauth).toEqual({ ...oauth(), needsReconnect: true });
    expect(stored.token).toBe("at_old");
    store.invalidateConfigCache();
    const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear access for this connection was removed. Reconnect it.");
    // Marked once: the second attempt is answered from the record, not from Linear.
    expect(tokenCalls(f)).toHaveLength(1);
  });
  it("a sign-in replaced while Linear was refusing the old one is not marked", async () => {
    const { e, kv } = env({ "integration:linear": rec() });
    const reconnected = rec(oauth({ refreshToken: "rt_new", accessExpiresAt: NOW + DAY, refreshIssuedAt: NOW }), "at_new");
    vi.stubGlobal("fetch", vi.fn(async () => {
      kv._map.set("integration:linear", reconnected);
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }));
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: true, authorization: "Bearer at_new" });
    expect(kv._map.get("integration:linear")).toBe(reconnected);
  });
  it("a sign-in replaced while Linear was answering a refresh keeps the newer pair, and the refresh's token is revoked", async () => {
    const { e, kv } = env({ "integration:linear": rec() });
    const reconnected = rec(oauth({ refreshToken: "rt_recon", accessExpiresAt: NOW + DAY, refreshIssuedAt: NOW }), "at_recon");
    const f = vi.fn(async (u: string) => {
      if (u !== TOKEN_URL) return new Response("", { status: 200 });
      kv._map.set("integration:linear", reconnected);
      return tokenAnswer();
    });
    vi.stubGlobal("fetch", f);
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: true, authorization: "Bearer at_recon" });
    expect(kv._map.get("integration:linear")).toBe(reconnected);
    await vi.waitFor(() => expect(f.mock.calls.some(([u]) => u === "https://api.linear.app/oauth/revoke")).toBe(true));
    const revoke = f.mock.calls.find(([u]) => u === "https://api.linear.app/oauth/revoke") as unknown as [string, RequestInit];
    expect(form(revoke[1])).toEqual({ token: "at_new" });
  });
});

describe("a refresh Linear cannot answer", () => {
  it.each([
    ["503", () => vi.fn().mockResolvedValue(new Response("down", { status: 503 }))],
    ["a fetch that throws", () => vi.fn().mockRejectedValue(new TypeError("network down"))],
    // A wrong or rotated client secret: every connection would otherwise be marked for reconnecting.
    ["400 invalid_client", () => vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "invalid_client" }), { status: 400 }))],
    ["401", () => vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 }))],
    ["a 400 with no readable body", () => vi.fn().mockResolvedValue(new Response("nope", { status: 400 }))],
  ])("%s is unavailable and leaves the record byte-identical", async (_n, make) => {
    const f = make(); vi.stubGlobal("fetch", f);
    const { e, kv } = env({ "integration:linear": rec() });
    const before = new Map(kv._map);
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: false, reason: "unavailable" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(kv._map).toEqual(before);
  });

  it("no client credentials configured: unavailable, no call, nothing written", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    for (const over of [{ LINEAR_OAUTH_CLIENT_ID: undefined }, { LINEAR_OAUTH_CLIENT_SECRET: undefined }]) {
      const { e, kv } = env({ "integration:linear": rec() }, over);
      const before = new Map(kv._map);
      expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: false, reason: "unavailable" });
      expect(kv._map).toEqual(before);
    }
    expect(f).not.toHaveBeenCalled();
  });

  const project: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"] };
  const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
  const down = () => { const f = vi.fn().mockResolvedValue(new Response("down", { status: 503 })); vi.stubGlobal("fetch", f); return f; };
  it("filing throws a retryable error, not a PermanentError", async () => {
    const f = down();
    const { e } = env({ "integration:linear": rec() });
    const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear sign-in is temporarily unavailable");
    // Nothing went to Linear's API with the expiring token.
    expect(f.mock.calls.map(([u]) => String(u))).toEqual([TOKEN_URL]);
  });

  async function login(e: Env): Promise<string> {
    await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
    const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
    return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
  }
  it("the teams route answers 502 network error", async () => {
    const { e } = env({ "integration:linear": rec() }); const cookie = await login(e);
    down();
    const res = await handleAdmin(req("/admin/api/integrations/linear/default/teams", { headers: { Cookie: cookie } }), e);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "network error" });
  });
  it("the test route answers network error", async () => {
    const { e } = env({ "integration:linear": rec() }); const cookie = await login(e);
    down();
    const res = await handleAdmin(req("/admin/api/integrations/linear/default/test", { method: "POST", headers: { Cookie: cookie }, body: "{}" }), e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, error: "network error" });
  });
});

describe("refreshThroughLock", () => {
  it("with LINEAR_REFRESH bound, asks the connection's own object and returns its answer", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const stubFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, authorization: "Bearer from_do" })));
    const ns = { idFromName: vi.fn((n: string) => `id(${n})`), get: vi.fn(() => ({ fetch: stubFetch })) };
    const { e } = env({ "integration:linear": rec() }, { LINEAR_REFRESH: ns as unknown as DurableObjectNamespace });
    const t = mintTenantId("t123");
    expect(await refreshThroughLock(e, t, ID)).toEqual({ ok: true, authorization: "Bearer from_do" });
    expect(ns.idFromName).toHaveBeenCalledWith(`t123:${ID}`);
    expect(ns.get).toHaveBeenCalledWith(`id(t123:${ID})`);
    const [url, init] = stubFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://refresh/t123/${ID}`);
    expect(init.method).toBe("POST");
    expect(f).not.toHaveBeenCalled();
  });
  it("an object that fails or answers nonsense is unavailable", async () => {
    for (const answer of [() => Promise.reject(new Error("x")), async () => new Response("no", { status: 500 }), async () => new Response(JSON.stringify({ ok: true }))]) {
      const ns = { idFromName: () => "i", get: () => ({ fetch: answer }) };
      const { e } = env({}, { LINEAR_REFRESH: ns as unknown as DurableObjectNamespace });
      expect(await refreshThroughLock(e, DEFAULT_TENANT, ID)).toEqual({ ok: false, reason: "unavailable" });
    }
  });
  it("unbound, refreshes in process through singleFlight", async () => {
    let answer!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { answer = r; })); vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": rec() });
    const a = refreshThroughLock(e, DEFAULT_TENANT, "default");
    const b = refreshThroughLock(e, DEFAULT_TENANT, "default");
    await vi.waitFor(() => expect(f).toHaveBeenCalled());
    answer(tokenAnswer());
    expect(await Promise.all([a, b])).toEqual([{ ok: true, authorization: "Bearer at_new" }, { ok: true, authorization: "Bearer at_new" }]);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("the OAuth index", () => {
  it("add and update with oauth index it, remove unindexes it, in the default tenant's store", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { e, kv } = env();
    const t = mintTenantId("tenantA");
    const added = await store.addConnection(e, "linear", { token: "at_x", oauth: oauth() }, t);
    expect(kv._map.get(`linear-oauth:tenantA:${added.id}`)).toBe("1");
    const key = await store.addConnection(e, "linear", { token: "lin_key" }, t);
    expect(kv._map.has(`linear-oauth:tenantA:${key.id}`)).toBe(false);
    kv._map.delete(`linear-oauth:tenantA:${added.id}`);
    await store.updateConnection(e, "linear", added.id, { token: "at_y", oauth: oauth() }, t);
    expect(kv._map.get(`linear-oauth:tenantA:${added.id}`)).toBe("1");
    await store.removeConnection(e, "linear", added.id, t);
    expect(kv._map.has(`linear-oauth:tenantA:${added.id}`)).toBe(false);
    expect(await store.listOAuthConnections(e)).toEqual([]);
  });
  it("the default tenant's own reads never pick an index key up", async () => {
    const { e, kv } = env();
    const added = await store.addConnection(e, "linear", { token: "at_x", oauth: oauth({ accessExpiresAt: NOW + DAY }) }, DEFAULT_TENANT);
    expect([...kv._map.keys()].filter((k) => k.startsWith("linear-oauth:"))).toEqual([`linear-oauth:default:${added.id}`]);
    store.invalidateConfigCache();
    expect((await store.listProjects(e, DEFAULT_TENANT)).size).toBe(0);
    expect((await store.listConnections(e, "linear", DEFAULT_TENANT)).map((s) => s.id)).toEqual([added.id]);
  });
});

describe("keepAliveLinear", () => {
  it("refreshes only indexed connections older than 20 days, counts outcomes, drops entries whose connection is gone", async () => {
    const old = NOW - 21 * DAY;
    const { e, kv } = env({
      // tenantB/default: old, refreshes fine.
      "tenantB/integration:linear": rec(oauth({ refreshToken: "rt_ok", accessExpiresAt: NOW + 10 * 60 * MIN, refreshIssuedAt: old })),
      "linear-oauth:tenantB:default": "1",
      // default/default: 19 days, left alone.
      "integration:linear": rec(oauth({ refreshToken: "rt_young", accessExpiresAt: NOW + 10 * 60 * MIN, refreshIssuedAt: NOW - 19 * DAY })),
      "linear-oauth:default:default": "1",
      // default/ID: old, Linear refuses.
      [`integration:linear:${ID}`]: rec(oauth({ refreshToken: "rt_refused", refreshIssuedAt: old })),
      [`linear-oauth:default:${ID}`]: "1",
      // default/kkkkkkkkkk: old, Linear is down.
      "integration:linear:kkkkkkkkkk": rec(oauth({ refreshToken: "rt_down", refreshIssuedAt: old })),
      "linear-oauth:default:kkkkkkkkkk": "1",
      // default/zzzzzzzzzz: indexed, connection gone.
      "linear-oauth:default:zzzzzzzzzz": "1",
      // default/nnnnnnnnnn: old but not indexed, so not found.
      "integration:linear:nnnnnnnnnn": rec(oauth({ refreshToken: "rt_unindexed", refreshIssuedAt: old })),
    });
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const rt = form(init).refresh_token;
      if (rt === "rt_ok") return tokenAnswer("at_new", "rt_new");
      if (rt === "rt_refused") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      return new Response("down", { status: 503 });
    });
    vi.stubGlobal("fetch", f);
    expect(await keepAliveLinear(e)).toEqual({ refreshed: 1, reconnect: 1, failed: 1, stoppedEarly: false, lapMs: 0 });
    expect(f.mock.calls.map(([, i]) => form(i).refresh_token).sort()).toEqual(["rt_down", "rt_ok", "rt_refused"]);
    expect(JSON.parse(kv._map.get("tenantB/integration:linear")!).oauth.refreshToken).toBe("rt_new");
    expect(JSON.parse(kv._map.get(`integration:linear:${ID}`)!).oauth.needsReconnect).toBe(true);
    expect(kv._map.has("linear-oauth:default:zzzzzzzzzz")).toBe(false);
    expect(kv._map.get("linear-oauth:default:kkkkkkkkkk")).toBe("1");
  });
  it("a connection already marked needsReconnect is not sent to Linear again", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": rec(oauth({ refreshIssuedAt: NOW - 25 * DAY, needsReconnect: true })), "linear-oauth:default:default": "1" });
    expect(await keepAliveLinear(e)).toEqual({ refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: false, lapMs: 0 });
    expect(f).not.toHaveBeenCalled();
  });
});

/**
 * Around 1,000 sign-ins, one run's record reads and refresh calls exhaust a Worker
 * invocation's subrequest and KV-operation budget. So a run stops at its own budget (each record
 * read and each refresh call counts one) and the next resumes after the last entry it processed,
 * in sorted index-key order, wrapping round to the start.
 */
describe("keepAliveLinear's budget and cursor", () => {
  const CURSOR = "linear-keep-alive:cursor";
  /** The entry the stored cursor resumes after. */
  const after = (kv: ReturnType<typeof fakeKV>) => (JSON.parse(kv._map.get(CURSOR)!) as { after: string }).after;
  const old = NOW - 21 * DAY;
  /** Five due sign-ins in the default tenant, indexed in an unsorted order. */
  const IDS = ["eeeeeeeeee", "aaaaaaaaaa", "cccccccccc", "bbbbbbbbbb", "dddddddddd"];
  /**
   * With LINEAR_REFRESH bound, where a refresh is one call to the object and so costs one; the real
   * LinearRefresh answers it. `bound: false` refreshes in process.
   */
  function due({ bound = true } = {}) {
    const init: Record<string, string> = {};
    for (const id of IDS) {
      init[`linear-oauth:default:${id}`] = "1";
      init[`integration:linear:${id}`] = rec(oauth({ refreshToken: `rt_${id}`, accessExpiresAt: NOW + 10 * 60 * MIN, refreshIssuedAt: old }));
    }
    const made = env(init);
    if (bound) {
      const ns = { idFromName: (n: string) => n, get: () => ({ fetch: (url: string, i?: RequestInit) => new LinearRefresh({} as never, made.e).fetch(new Request(url, i)) }) };
      (made.e as { LINEAR_REFRESH?: unknown }).LINEAR_REFRESH = ns;
    }
    return made;
  }
  /** Linear: every refresh succeeds; which refresh tokens it was handed, in order. */
  function linear() {
    const f = vi.fn(async (_u: string, _init: RequestInit) => tokenAnswer());
    vi.stubGlobal("fetch", f);
    return () => f.mock.calls.map(([, i]) => form(i).refresh_token!.slice(3, 4));
  }

  it("stops at the budget, saves where it stopped, and the next run resumes there, wrapping round", async () => {
    const { e, kv } = due();
    const refreshed = linear();
    // Two entries: a read and a refresh each.
    expect(await keepAliveLinear(e, NOW, { budget: 4 })).toEqual({ refreshed: 2, reconnect: 0, failed: 0, stoppedEarly: true, lapMs: 0 });
    expect(refreshed()).toEqual(["a", "b"]);
    expect(after(kv)).toBe("default:bbbbbbbbbb");
    expect(await keepAliveLinear(e, NOW, { budget: 4 })).toEqual({ refreshed: 2, reconnect: 0, failed: 0, stoppedEarly: true, lapMs: 0 });
    expect(refreshed()).toEqual(["a", "b", "c", "d"]);
    expect(after(kv)).toBe("default:dddddddddd");
    // e (a read and a refresh), then round to a and b, refreshed a moment ago: a read each.
    expect(await keepAliveLinear(e, NOW, { budget: 4 })).toEqual({ refreshed: 1, reconnect: 0, failed: 0, stoppedEarly: true, lapMs: 0 });
    expect(refreshed()).toEqual(["a", "b", "c", "d", "e"]);
    expect(after(kv)).toBe("default:bbbbbbbbbb");
  });

  it("an entry due when the budget runs out between its read and its refresh is read again next run", async () => {
    const { e, kv } = due();
    const refreshed = linear();
    expect(await keepAliveLinear(e, NOW, { budget: 3 })).toEqual({ refreshed: 1, reconnect: 0, failed: 0, stoppedEarly: true, lapMs: 0 });
    expect(after(kv)).toBe("default:aaaaaaaaaa");
    expect(await keepAliveLinear(e, NOW, { budget: 2 })).toEqual({ refreshed: 1, reconnect: 0, failed: 0, stoppedEarly: true, lapMs: 0 });
    expect(refreshed()).toEqual(["a", "b"]);
  });

  it("dropping an entry whose connection is gone counts as an operation too", async () => {
    const { e, kv } = due();
    kv._map.delete("integration:linear:aaaaaaaaaa");
    const refreshed = linear();
    // a: a read and the drop; b: a read, and no budget left for its refresh.
    expect(await keepAliveLinear(e, NOW, { budget: 3 })).toEqual({ refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: true, lapMs: 0 });
    expect(kv._map.has("linear-oauth:default:aaaaaaaaaa")).toBe(false);
    expect(refreshed()).toEqual([]);
    expect(after(kv)).toBe("default:aaaaaaaaaa");
  });

  it("a run that gets round every entry says so and clears the cursor", async () => {
    const { e, kv } = due();
    kv._map.set(CURSOR, JSON.stringify({ after: "default:cccccccccc", lapStartedAt: NOW }));
    const refreshed = linear();
    expect(await keepAliveLinear(e, NOW, { budget: 10 })).toEqual({ refreshed: 5, reconnect: 0, failed: 0, stoppedEarly: false, lapMs: 0 });
    // Starting after the cursor, then round.
    expect(refreshed()).toEqual(["d", "e", "a", "b", "c"]);
    expect(kv._map.has(CURSOR)).toBe(false);
  });

  it("a cursor naming an entry that is gone resumes at the next one after it", async () => {
    const { e, kv } = due();
    kv._map.set(CURSOR, JSON.stringify({ after: "default:bzzzzzzzzz", lapStartedAt: NOW }));
    const refreshed = linear();
    await keepAliveLinear(e, NOW, { budget: 2 });
    expect(refreshed()).toEqual(["c"]);
  });

  // Without the binding a refresh runs in this invocation, and its KV reads and
  // writes and its call to Linear all count against the same limits: eight, not one.
  it("without LINEAR_REFRESH, a refresh costs IN_PROCESS_REFRESH_COST", async () => {
    expect(IN_PROCESS_REFRESH_COST).toBe(8);
    const { e } = due({ bound: false });
    const refreshed = linear();
    // a: a read and a refresh (1 + 8); b: no budget left for its read.
    expect(await keepAliveLinear(e, NOW, { budget: 9 })).toMatchObject({ refreshed: 1, stoppedEarly: true });
    expect(refreshed()).toEqual(["a"]);
    // b: its read (1), and 8 is one short for its refresh.
    expect(await keepAliveLinear(e, NOW, { budget: 8 })).toMatchObject({ refreshed: 0, stoppedEarly: true });
    expect(refreshed()).toEqual(["a"]);
  });

  // The Node self-host has no per-invocation limit to protect, so its timer
  // passes a refresh cost of one.
  it("refreshCost overrides the weight", async () => {
    const { e } = due({ bound: false });
    const refreshed = linear();
    expect(await keepAliveLinear(e, NOW, { budget: 4, refreshCost: 1 })).toMatchObject({ refreshed: 2, stoppedEarly: true });
    expect(refreshed()).toEqual(["a", "b"]);
  });

  it("an in-process refresh makes IN_PROCESS_REFRESH_COST KV operations and calls, however many projects the tenant has", async () => {
    const init: Record<string, string> = { [`integration:linear:${ID}`]: rec(oauth({ refreshIssuedAt: old })), [`linear-oauth:default:${ID}`]: "1" };
    for (let i = 0; i < 30; i++) init[`project:p${i}`] = JSON.stringify({ origins: ["https://x.example"] });
    const { e, kv } = env(init);
    const ops: string[] = [];
    for (const m of ["get", "put", "delete", "list"] as const) {
      const orig = kv[m].bind(kv) as (...a: unknown[]) => Promise<unknown>;
      (kv as unknown as Record<string, unknown>)[m] = (...a: unknown[]) => { ops.push(m); return orig(...a); };
    }
    const f = vi.fn(async () => tokenAnswer()); vi.stubGlobal("fetch", f);
    for (const outcome of ["ok", "invalid_grant"] as const) {
      ops.length = 0; f.mockClear();
      if (outcome === "invalid_grant") f.mockResolvedValue(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
      kv._map.set(`integration:linear:${ID}`, rec(oauth({ refreshIssuedAt: old })));
      await refreshLinearConnection(e, DEFAULT_TENANT, ID, NOW);
      expect(ops.filter((o) => o === "list"), outcome).toEqual([]);
      // Exactly: the count IN_PROCESS_REFRESH_COST documents.
      expect(ops.length + f.mock.calls.length, outcome).toBe(IN_PROCESS_REFRESH_COST);
    }
  });

  it("the default budget is 800 operations", async () => {
    const init: Record<string, string> = {};
    // 801 young sign-ins: one read each, nothing to refresh.
    for (let i = 0; i < 801; i++) {
      const id = i.toString(36).padStart(10, "0");
      init[`linear-oauth:default:${id}`] = "1";
      init[`integration:linear:${id}`] = rec(oauth({ refreshIssuedAt: NOW - DAY }));
    }
    const { e, kv } = env(init);
    const gets = vi.spyOn(kv, "get");
    linear();
    const out = await keepAliveLinear(e, NOW);
    expect(out.stoppedEarly).toBe(true);
    const recordReads = gets.mock.calls.filter(([k]) => String(k).startsWith("integration:linear")).length;
    expect(recordReads).toBe(800);
    expect(after(kv)).toBe(`default:${(799).toString(36).padStart(10, "0")}`);
  });

  it("the cursor lives in the default store, outside the index the keep-alive lists", async () => {
    const { e, kv } = due();
    linear();
    await keepAliveLinear(e, NOW, { budget: 2 });
    expect(kv._map.has(CURSOR)).toBe(true);
    expect((await store.listOAuthConnections(e)).map((x) => x.id).sort()).toEqual([...IDS].sort());
  });
});

/**
 * One lap round every sign-in must finish well inside the ten days of slack (a refresh token lasts
 * 30, the keep-alive refreshes past 20), or idle sign-ins expire unseen. The cursor carries when
 * its lap started; a run reports how long the lap has run, and a lap past seven and a half days is
 * the signal, where "stopped at its budget" is routine.
 */
describe("keepAliveLinear's lap clock", () => {
  const CURSOR = "linear-keep-alive:cursor";
  /** `n` young sign-ins (one read each), and no Linear call expected. */
  function young(n: number) {
    const init: Record<string, string> = {};
    for (let i = 0; i < n; i++) {
      const id = i.toString(36).padStart(10, "0");
      init[`linear-oauth:default:${id}`] = "1";
      init[`integration:linear:${id}`] = rec(oauth({ accessExpiresAt: NOW + 10 * 60 * MIN, refreshIssuedAt: NOW - DAY }));
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no Linear call expected"); }));
    return env(init);
  }
  /** One run a day for `days` days at `budget`: which days' runs said the lap is too long. */
  async function daily(e: Env, days: number, budget: number) {
    const slow: number[] = [];
    const laps: number[] = [];
    for (let d = 0; d < days; d++) {
      const out = await keepAliveLinear(e, NOW + d * DAY, { budget });
      laps.push(out.lapMs);
      if (keepAliveLapTooLong(out)) slow.push(d);
    }
    return { slow, laps };
  }

  it("a lap that runs past seven and a half days says so, from the first run past it", async () => {
    // 20 sign-ins, 2 a day: the lap takes ten runs, days 0 to 9.
    const { e } = young(20);
    const { slow, laps } = await daily(e, 10, 2);
    expect(laps).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => d * DAY));
    expect(slow).toEqual([8, 9]);
  });

  it("laps that finish inside seven and a half days never do", async () => {
    // 10 sign-ins, 2 a day: a lap takes five runs, then the clock starts again.
    const { e, kv } = young(10);
    const { slow, laps } = await daily(e, 15, 2);
    expect(slow).toEqual([]);
    expect(laps).toEqual([0, 1, 2, 3, 4, 0, 1, 2, 3, 4, 0, 1, 2, 3, 4].map((d) => d * DAY));
    // The clock stored is the third lap's, started on day 10.
    expect(JSON.parse(kv._map.get(CURSOR)!).lapStartedAt).toBe(NOW + 10 * DAY);
  });

  it("stores the lap's start with the cursor", async () => {
    const { e, kv } = young(5);
    await keepAliveLinear(e, NOW, { budget: 2 });
    expect(JSON.parse(kv._map.get(CURSOR)!)).toEqual({ after: `default:${(1).toString(36).padStart(10, "0")}`, lapStartedAt: NOW });
    await keepAliveLinear(e, NOW + DAY, { budget: 2 });
    expect(JSON.parse(kv._map.get(CURSOR)!)).toEqual({ after: `default:${(3).toString(36).padStart(10, "0")}`, lapStartedAt: NOW });
  });

  it("a run that wraps round to the first entry reports the lap it finished, and stores a new one", async () => {
    const { e, kv } = young(5);
    const key = (i: number) => `default:${i.toString(36).padStart(10, "0")}`;
    kv._map.set(CURSOR, JSON.stringify({ after: key(3), lapStartedAt: NOW - 5 * DAY }));
    // 4, then round to 0, 1 and 2, and no budget for 3.
    const out = await keepAliveLinear(e, NOW, { budget: 4 });
    expect(out).toMatchObject({ stoppedEarly: true, lapMs: 5 * DAY });
    expect(JSON.parse(kv._map.get(CURSOR)!)).toEqual({ after: key(2), lapStartedAt: NOW });
  });

  it("a run that ended on the last entry leaves the next run a new lap", async () => {
    const { e, kv } = young(5);
    kv._map.set(CURSOR, JSON.stringify({ after: `default:${(4).toString(36).padStart(10, "0")}`, lapStartedAt: NOW - 9 * DAY }));
    const out = await keepAliveLinear(e, NOW, { budget: 2 });
    expect(out.lapMs).toBe(0);
    expect(JSON.parse(kv._map.get(CURSOR)!).lapStartedAt).toBe(NOW);
  });

  // A value that is not a JSON object names no position and no lap time. It must not throw: a
  // cursor that cannot be read is never replaced, so the same failure would repeat every day.
  it.each([
    ["an entry key on its own", `default:${(3).toString(36).padStart(10, "0")}`],
    ["text that is not JSON", "{not json"],
    ["JSON null", "null"],
    ["a JSON string", JSON.stringify(`default:${(3).toString(36).padStart(10, "0")}`)],
  ])("a cursor stored as %s starts a new lap at the first entry", async (_what, stored) => {
    const { e, kv } = young(5);
    kv._map.set(CURSOR, stored);
    const out = await keepAliveLinear(e, NOW + 3 * DAY, { budget: 2 });
    expect(out.lapMs).toBe(0);
    expect(JSON.parse(kv._map.get(CURSOR)!)).toEqual({ after: `default:${(1).toString(36).padStart(10, "0")}`, lapStartedAt: NOW + 3 * DAY });
  });

  it("a run that gets round every entry clears a cursor that is not a JSON object", async () => {
    const { e, kv } = young(5);
    kv._map.set(CURSOR, "{not json");
    expect(await keepAliveLinear(e, NOW, { budget: 10 })).toMatchObject({ stoppedEarly: false });
    expect(kv._map.has(CURSOR), "the unreadable value is left to be read again tomorrow").toBe(false);
  });

  // Runs are a day apart give or take seconds, so a lap whose last run is seven
  // runs after its first must not alert or not on that jitter: the line sits half a day off.
  it("the threshold is seven and a half days, clear of a daily run's jitter", () => {
    const counts = { refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: true };
    expect(keepAliveLapTooLong({ ...counts, lapMs: 7 * DAY + 30_000 })).toBe(false);
    expect(keepAliveLapTooLong({ ...counts, lapMs: 7.5 * DAY })).toBe(false);
    expect(keepAliveLapTooLong({ ...counts, lapMs: 7.5 * DAY + 1 })).toBe(true);
    expect(keepAliveLapTooLong({ ...counts, lapMs: 8 * DAY - 30_000 })).toBe(true);
  });

  it("a cursor it cannot read is said, and leaves the stored cursor and its clock alone", async () => {
    const { e, kv } = young(5);
    const stored = JSON.stringify({ after: `default:${(1).toString(36).padStart(10, "0")}`, lapStartedAt: NOW - 6 * DAY });
    kv._map.set(CURSOR, stored);
    const get = kv.get.bind(kv);
    kv.get = async (k: string) => { if (k === CURSOR) throw new Error("kv down"); return get(k); };
    const out = await keepAliveLinear(e, NOW, { budget: 2 });
    expect(out.stoppedEarly, "control: the run stopped early, so it would have saved a cursor").toBe(true);
    expect(kv._map.get(CURSOR)).toBe(stored);
    expect(logs).toContainEqual(["linear keep-alive: cursor unreadable; this run started at the first entry and saved no cursor"]);
  });
});

describe("exchangeLinearCode", () => {
  it("sends the authorization-code grant with the verifier and returns the tokens", async () => {
    const f = vi.fn().mockResolvedValue(tokenAnswer()); vi.stubGlobal("fetch", f);
    const { e } = env();
    expect(await exchangeLinearCode(e, "the_code", "the_verifier", "https://relay.example/admin/oauth/linear/callback"))
      .toEqual({ ok: true, tokens: { accessToken: "at_new", refreshToken: "rt_new", expiresIn: 86399 } });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TOKEN_URL);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(form(init)).toEqual({
      grant_type: "authorization_code", code: "the_code", redirect_uri: "https://relay.example/admin/oauth/linear/callback",
      client_id: "client_id_x", client_secret: "client_secret_x", code_verifier: "the_verifier",
    });
  });
  it("a 400 is denied; a throw or a 5xx is network", async () => {
    const { e } = env();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })));
    expect(await exchangeLinearCode(e, "the_code", "the_verifier", "https://r/cb")).toEqual({ ok: false, reason: "denied" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await exchangeLinearCode(e, "the_code", "the_verifier", "https://r/cb")).toEqual({ ok: false, reason: "network" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("x", { status: 502 })));
    expect(await exchangeLinearCode(e, "the_code", "the_verifier", "https://r/cb")).toEqual({ ok: false, reason: "network" });
  });
});

describe("revokeLinearToken", () => {
  it("posts the token and resolves even when fetch throws", async () => {
    const f = vi.fn().mockResolvedValue(new Response("", { status: 200 })); vi.stubGlobal("fetch", f);
    await revokeLinearToken("at_revoke");
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.linear.app/oauth/revoke");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(form(init)).toEqual({ token: "at_revoke" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(revokeLinearToken("at_revoke")).resolves.toBeUndefined();
  });
});

// A person who revokes the app in Linear kills the access token at once, though the record says it
// has hours left. Without this the relay would keep handing it out until it expired, filing would
// fail with "Linear HTTP 401", and nothing would ask anyone to reconnect. So a sign-in Linear
// refuses is refreshed once, forced past the freshness check, and the request is tried once more
// with the new token. A pasted key's refusal is left exactly as it was.
describe("a sign-in Linear refuses mid-use", () => {
  const GRAPHQL = "https://api.linear.app/graphql";
  const project: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"] };
  const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
  // Hours left by the record's own reckoning, so only a refusal can cause a refresh.
  const live = () => rec(oauth({ accessExpiresAt: NOW + 12 * 60 * MIN }));
  const filed = () => new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { id: "i", identifier: "T-1", url: "https://linear.app/t/issue/T-1" } } } }), { status: 200 });
  const refusals = {
    "a 401": () => new Response(JSON.stringify({ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }), { status: 401 }),
    "a GraphQL AUTHENTICATION_ERROR": () => new Response(JSON.stringify({ errors: [{ message: "not authenticated", extensions: { code: "AUTHENTICATION_ERROR" } }] }), { status: 200 }),
  };
  const invalidGrant = () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
  const authOf = (init: RequestInit | undefined) => (init?.headers as Record<string, string>)?.Authorization;
  const apiCalls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(([u]) => String(u) === GRAPHQL);
  /**
   * Linear: the old token refused with `refusal`, the new one answered with `ok`, the token
   * endpoint with `token`.
   */
  function linear(refusal: () => Response, ok: () => Response, token: () => Response | Promise<Response> = () => tokenAnswer()) {
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      if (u === TOKEN_URL) return token();
      if (u === GRAPHQL) return authOf(init) === "Bearer at_old" ? refusal() : ok();
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", f);
    return f;
  }

  describe.each(Object.entries(refusals))("filing, on %s", (_n, refusal) => {
    it("a revoked grant: one filing attempt, one forced refresh, marked for reconnecting, the plain sentence", async () => {
      const f = linear(refusal, filed, invalidGrant);
      const { e, kv } = env({ "integration:linear": live() });
      const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
      expect(err).toBeInstanceOf(PermanentError);
      expect(err.message).toBe("Linear access for this connection was removed. Reconnect it.");
      expect(apiCalls(f)).toHaveLength(1);
      expect(tokenCalls(f)).toHaveLength(1);
      expect(form(tokenCalls(f)[0]![1] as RequestInit)).toMatchObject({ grant_type: "refresh_token", refresh_token: "rt_old" });
      expect(JSON.parse(kv._map.get("integration:linear")!).oauth.needsReconnect).toBe(true);
    });
    it("a refusal a forced refresh cures: the issue is filed on the retry, with the new token", async () => {
      const f = linear(refusal, filed);
      const { e, kv } = env({ "integration:linear": live() });
      expect(await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT)).toBe("https://linear.app/t/issue/T-1");
      expect(apiCalls(f).map(([, init]) => authOf(init as RequestInit))).toEqual(["Bearer at_old", "Bearer at_new"]);
      expect(tokenCalls(f)).toHaveLength(1);
      expect(JSON.parse(kv._map.get("integration:linear")!).token).toBe("at_new");
    });
  });

  // The screenshot upload is the first call, and its failure is swallowed so the issue is still
  // filed; a renewal that failed there must not be followed by more calls with the refused token.
  it("refused on the screenshot upload with a revoked grant: one forced refresh, nothing else sent, the plain sentence", async () => {
    const f = linear(refusals["a 401"], filed, invalidGrant);
    const { e } = env({ "integration:linear": live() });
    const shot = new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });
    const err = await submitToLinear(e, { ...project, labelIds: ["label-1"] }, meta, shot, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear access for this connection was removed. Reconnect it.");
    expect(apiCalls(f)).toHaveLength(1);
    expect(tokenCalls(f)).toHaveLength(1);
    // Not mistaken for a stale label: the labels were never the problem.
    expect(logs.flat().map(String).join(" ")).not.toContain("retrying without labels");
  });

  it("a refusal after another caller already refreshed uses the newer token, with no refresh call", async () => {
    const { e, kv } = env({ "integration:linear": live() });
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      if (u === TOKEN_URL) return tokenAnswer();
      if (authOf(init) === "Bearer at_old") {
        // Another isolate's refresh lands between this filing reading the record and Linear answering.
        kv._map.set("integration:linear", rec(oauth({ refreshToken: "rt_new", accessExpiresAt: NOW + DAY, refreshIssuedAt: NOW }), "at_new"));
        return refusals["a 401"]();
      }
      return filed();
    });
    vi.stubGlobal("fetch", f);
    expect(await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT)).toBe("https://linear.app/t/issue/T-1");
    expect(apiCalls(f).map(([, init]) => authOf(init as RequestInit))).toEqual(["Bearer at_old", "Bearer at_new"]);
    expect(tokenCalls(f)).toHaveLength(0);
  });

  it("tried once more, not again: a retry Linear also refuses fails as a refusal does, after one refresh", async () => {
    const f = linear(refusals["a 401"], refusals["a 401"]);
    const { e } = env({ "integration:linear": live() });
    const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear HTTP 401");
    expect(apiCalls(f)).toHaveLength(2);
    expect(tokenCalls(f)).toHaveLength(1);
  });

  it("a forced refresh Linear cannot answer fails retryably, and marks nothing", async () => {
    const f = linear(refusals["a 401"], filed, () => new Response("down", { status: 503 }));
    const { e, kv } = env({ "integration:linear": live() });
    const before = kv._map.get("integration:linear");
    const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).not.toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear sign-in is temporarily unavailable");
    expect(apiCalls(f)).toHaveLength(1);
    expect(kv._map.get("integration:linear")).toBe(before);
  });

  it("a pasted key's 401: no token-endpoint call and no retry", async () => {
    const f = vi.fn(async (u: string) => (u === GRAPHQL ? refusals["a 401"]() : tokenAnswer()));
    vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": JSON.stringify({ token: "lin_api_x" }) });
    const err = await submitToLinear(e, project, meta, null, null, DEFAULT_TENANT).catch((x) => x);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toBe("Linear HTTP 401");
    expect(apiCalls(f)).toHaveLength(1);
    expect(tokenCalls(f)).toHaveLength(0);
  });

  it("two filings refused at once make one refresh call between them", async () => {
    let answer!: (r: Response) => void;
    const held = new Promise<Response>((r) => { answer = r; });
    const f = linear(refusals["a 401"], filed, () => held);
    const { e } = env({ "integration:linear": live() });
    const a = submitToLinear(e, project, meta, null, null, DEFAULT_TENANT);
    const b = submitToLinear(e, project, meta, null, null, DEFAULT_TENANT);
    await vi.waitFor(() => expect(tokenCalls(f)).toHaveLength(1));
    // Both refusals are in before Linear answers the refresh.
    await vi.waitFor(() => expect(apiCalls(f)).toHaveLength(2));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    answer(tokenAnswer());
    expect(await Promise.all([a, b])).toEqual(["https://linear.app/t/issue/T-1", "https://linear.app/t/issue/T-1"]);
    expect(tokenCalls(f)).toHaveLength(1);
  });

  async function login(e: Env): Promise<string> {
    await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
    const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
    return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
  }
  const teamsAnswer = () => new Response(JSON.stringify({ data: { teams: { pageInfo: { hasNextPage: false }, nodes: [{ id: "t1", name: "Eng", key: "ENG", projects: { pageInfo: { hasNextPage: false }, nodes: [] } }] } } }), { status: 200 });
  const viewerAnswer = () => new Response(JSON.stringify({ data: { viewer: { id: "u1", name: "Op" }, organization: { id: "o1", name: "Acme" } } }), { status: 200 });
  const teams = (e: Env, cookie: string) => handleAdmin(req("/admin/api/integrations/linear/default/teams", { headers: { Cookie: cookie } }), e);
  const test = (e: Env, cookie: string) => handleAdmin(req("/admin/api/integrations/linear/default/test", { method: "POST", headers: { Cookie: cookie }, body: "{}" }), e);

  it("the teams route: a refusal a forced refresh cures answers the teams", async () => {
    const { e } = env({ "integration:linear": live() }); const cookie = await login(e);
    const f = linear(refusals["a 401"], teamsAnswer);
    const res = await teams(e, cookie);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { teams: { id: string }[] }).teams.map((t) => t.id)).toEqual(["t1"]);
    expect(tokenCalls(f)).toHaveLength(1);
  });
  it("the teams route: a revoked grant answers as a sign-in already marked for reconnecting does", async () => {
    const { e, kv } = env({ "integration:linear": live() }); const cookie = await login(e);
    const f = linear(refusals["a 401"], teamsAnswer, invalidGrant);
    const res = await teams(e, cookie);
    expect(res.status).toBe(502);
    // Its own token: a sign-in has no key to copy again, so "key rejected" would be wrong.
    expect(await res.json()).toEqual({ error: "reconnect required" });
    expect(apiCalls(f)).toHaveLength(1);
    expect(JSON.parse(kv._map.get("integration:linear")!).oauth.needsReconnect).toBe(true);
  });
  it("the test route: a refusal a forced refresh cures is ok", async () => {
    const { e } = env({ "integration:linear": live() }); const cookie = await login(e);
    const f = linear(refusals["a GraphQL AUTHENTICATION_ERROR"], viewerAnswer);
    const res = await test(e, cookie);
    expect(await res.json()).toEqual({ ok: true, viewer: "Op" });
    expect(tokenCalls(f)).toHaveLength(1);
  });
  it("the test route: a revoked grant answers reconnect required and marks it", async () => {
    const { e, kv } = env({ "integration:linear": live() }); const cookie = await login(e);
    linear(refusals["a 401"], viewerAnswer, invalidGrant);
    const res = await test(e, cookie);
    expect(await res.json()).toEqual({ ok: false, error: "reconnect required" });
    expect(JSON.parse(kv._map.get("integration:linear")!).oauth.needsReconnect).toBe(true);
  });
  it("the routes, for a pasted key's 401: no token-endpoint call, answered auth failed", async () => {
    const { e } = env({ "integration:linear": JSON.stringify({ token: "lin_api_x" }) }); const cookie = await login(e);
    const f = vi.fn(async (u: string) => (u === GRAPHQL ? refusals["a 401"]() : tokenAnswer()));
    vi.stubGlobal("fetch", f);
    const t = await teams(e, cookie);
    expect(t.status).toBe(502);
    expect(await t.json()).toEqual({ error: "auth failed" });
    expect(await (await test(e, cookie)).json()).toEqual({ ok: false, error: "auth failed" });
    expect(apiCalls(f)).toHaveLength(2);
    expect(tokenCalls(f)).toHaveLength(0);
  });

  // The routes force a refresh on filing's rule: Linear refusing the token itself (a 401 or an
  // AUTHENTICATION_ERROR). A 403 is a refusal of the request, not of the token, so it answers auth
  // failed and spends no refresh.
  const forbidden = () => new Response(JSON.stringify({ errors: [{ message: "Forbidden", extensions: { code: "FORBIDDEN" } }] }), { status: 403 });
  describe.each([
    ["the teams route", teams, { status: 502, body: { error: "auth failed" } }],
    ["the test route", test, { status: 200, body: { ok: false, error: "auth failed" } }],
  ] as const)("%s", (_n, route, refusedAnswer) => {
    it("a 403: answers auth failed, and makes no refresh call", async () => {
      const { e, kv } = env({ "integration:linear": live() }); const cookie = await login(e);
      const before = kv._map.get("integration:linear");
      const f = linear(forbidden, route === teams ? teamsAnswer : viewerAnswer);
      const res = await route(e, cookie);
      expect(res.status).toBe(refusedAnswer.status);
      expect(await res.json()).toEqual(refusedAnswer.body);
      expect(tokenCalls(f)).toHaveLength(0);
      expect(apiCalls(f)).toHaveLength(1);
      expect(kv._map.get("integration:linear")).toBe(before);
    });
    it("a 401: exactly one refresh call", async () => {
      const { e } = env({ "integration:linear": live() }); const cookie = await login(e);
      const f = linear(refusals["a 401"], route === teams ? teamsAnswer : viewerAnswer);
      const res = await route(e, cookie);
      expect(res.status).toBe(200);
      expect(tokenCalls(f)).toHaveLength(1);
      expect(apiCalls(f).map(([, init]) => authOf(init as RequestInit))).toEqual(["Bearer at_old", "Bearer at_new"]);
    });
  });

  it("a forced refresh refreshes a record that still reads fresh", async () => {
    const f = vi.fn().mockResolvedValue(tokenAnswer()); vi.stubGlobal("fetch", f);
    const { e } = env({ "integration:linear": rec(oauth({ accessExpiresAt: NOW + DAY, refreshIssuedAt: NOW })) });
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default")).toEqual({ ok: true, authorization: "Bearer at_old" });
    expect(f).not.toHaveBeenCalled();
    expect(await refreshLinearConnection(e, DEFAULT_TENANT, "default", NOW, true)).toEqual({ ok: true, authorization: "Bearer at_new" });
    expect(tokenCalls(f)).toHaveLength(1);
  });
  it("refreshThroughLock carries force to the Durable Object, and only when forced", async () => {
    const stubFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, authorization: "Bearer from_do" })));
    const ns = { idFromName: () => "i", get: () => ({ fetch: stubFetch }) };
    const { e } = env({}, { LINEAR_REFRESH: ns as unknown as DurableObjectNamespace });
    await refreshThroughLock(e, DEFAULT_TENANT, ID);
    await refreshThroughLock(e, DEFAULT_TENANT, ID, { force: true });
    expect(stubFetch.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual([`https://refresh/default/${ID}`, `https://refresh/default/${ID}?force=1`]);
  });
});
