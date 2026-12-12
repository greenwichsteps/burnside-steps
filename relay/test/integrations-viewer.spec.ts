import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache, getConnectionToken } from "../src/config-store";
import { mintTenantId, DEFAULT_TENANT } from "../src/storage";
import { handleAdminAuthed } from "../src/admin-api";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";
import { everything } from "./helpers/entitlements";

function env(extra: Record<string, unknown> = {}) { return { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length", ...extra } as unknown as Env; }
async function login(e: Env): Promise<string> {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
}
type Meta = { configured: boolean; last4?: string; addedAt?: number; viewer?: string; fromEnv?: boolean; envFallback?: boolean };
const api = (e: Env, cookie: string, path: string, method: string, body?: unknown) =>
  handleAdmin(req(`/admin/api/integrations${path}`, { method, headers: { Cookie: cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), e);
// The `default` connection of each tracker, in the flat shape these assertions read.
const pick = (l: Record<string, { connections: ({ id: string } & Omit<Meta, "configured">)[] }>, k: string): Meta => {
  const c = l[k]!.connections.find((x) => x.id === "default");
  return c ? { configured: true, ...c } : { configured: false };
};
const meta = async (e: Env, cookie: string) => {
  const l = await (await api(e, cookie, "", "GET")).json() as Parameters<typeof pick>[0];
  return { linear: pick(l, "linear"), github: pick(l, "github"), gitlab: pick(l, "gitlab") };
};
const getLinearToken = (e: Env) => getConnectionToken(e, "linear", undefined, DEFAULT_TENANT);

// Rejects when the caller's own AbortSignal fires: a `new Request(...)` copy's signal follows the
// original only through a weak reference, so listening on a copy can miss the abort after a GC.
function linearStub(mode: { name?: string } | "auth" | "network" | number | "authcode") {
  return vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => reject(new Error("aborted")));
    if (mode === "network") { reject(new Error("offline")); return; }
    if (typeof mode === "number") { resolve(new Response(JSON.stringify({ errors: [{ message: "later" }] }), { status: mode })); return; }
    if (mode === "authcode") { resolve(new Response(JSON.stringify({ errors: [{ extensions: { code: "AUTHENTICATION_ERROR" } }] }), { status: 400 })); return; }
    if (mode === "auth") { resolve(new Response(JSON.stringify({ errors: [{ message: "bad" }] }), { status: 401 })); return; }
    resolve(new Response(JSON.stringify({ data: { viewer: mode.name === undefined ? {} : { name: mode.name } } }), { status: 200 }));
  }));
}

beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("integrations name the Linear account", () => {
  it("POST saves the viewer name and GET returns it", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Jane Doe" }));
    const put = await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { connection: Meta }).connection.viewer).toBe("Jane Doe");
    const m = (await meta(e, c)).linear;
    expect(m.configured).toBe(true);
    expect(m.viewer).toBe("Jane Doe");
    expect(m.last4).toBe("1234");
    expect(typeof m.addedAt).toBe("number");
  });

  it("POST with a rejected key saves nothing", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub("auth"));
    const put = await api(e, c, "/linear", "POST", { token: "lin_bad" });
    expect(put.status).toBe(400);
    expect(await put.json()).toEqual({ error: "auth failed" });
    expect((await meta(e, c)).linear.configured).toBe(false);
  });

  it("POST when Linear is unreachable saves the key unverified", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub("network"));
    const put = await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ connection: expect.objectContaining({ id: "default", last4: "1234" }), verified: false });
    const m = (await meta(e, c)).linear;
    expect(m.configured).toBe(true);
    expect(m.viewer).toBeUndefined();
  });

  it("a refused key is 400 for 401 and for an AUTHENTICATION_ERROR body, and saves nothing", async () => {
    for (const mode of [401, "authcode"] as const) {
      const e = env(); const c = await login(e);
      vi.stubGlobal("fetch", linearStub(mode));
      const put = await api(e, c, "/linear", "POST", { token: "lin_bad" });
      expect(put.status, String(mode)).toBe(400);
      expect(await put.json()).toEqual({ error: "auth failed" });
      expect((await meta(e, c)).linear.configured).toBe(false);
    }
  });

  it("a 429 or 5xx from Linear saves the key unverified", async () => {
    for (const status of [429, 503]) {
      const e = env(); const c = await login(e);
      vi.stubGlobal("fetch", linearStub(status));
      const put = await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
      expect(put.status, String(status)).toBe(200);
      expect(await put.json()).toEqual({ connection: expect.objectContaining({ id: "default", last4: "1234" }), verified: false });
      const m = (await meta(e, c)).linear;
      expect(m.configured).toBe(true);
      expect(m.viewer).toBeUndefined();
    }
  });

  it("a viewer with no name is connected without a stored or sent name", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({}));
    const put = await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
    const added = (await put.json()) as { connection: Meta; verified?: boolean };
    expect(added.verified).toBeUndefined();
    expect(added.connection.viewer).toBeUndefined();
    expect((await meta(e, c)).linear).toMatchObject({ configured: true, last4: "1234" });
    expect((await meta(e, c)).linear.viewer).toBeUndefined();
    const t = await api(e, c, "/linear/default/test", "POST", {});
    expect(await t.json()).toEqual({ ok: true });
  });

  it("test with the stored key refreshes the viewer", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Old Name" }));
    await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
    const before = (await meta(e, c)).linear;
    vi.stubGlobal("fetch", linearStub({ name: "New Name" }));
    const t = await api(e, c, "/linear/default/test", "POST", {});
    expect(await t.json()).toEqual({ ok: true, viewer: "New Name" });
    const after = (await meta(e, c)).linear;
    expect(after.viewer).toBe("New Name");
    expect(after.last4).toBe("1234");
    expect(after.addedAt).toBe(before.addedAt);
  });

  it("test with a body token does not touch the stored viewer", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Stored" }));
    await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
    vi.stubGlobal("fetch", linearStub({ name: "Probe" }));
    await api(e, c, "/linear/default/test", "POST", { token: "lin_probe" });
    expect((await meta(e, c)).linear.viewer).toBe("Stored");
  });
});

describe("DELETE /admin/api/integrations/:kind/:id", () => {
  it("clears each integration, and a second DELETE also succeeds", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Jane" }));
    for (const name of ["linear", "github", "gitlab"] as const) {
      await api(e, c, `/${name}`, "POST", { token: `tok_${name}_1234` });
      expect((await meta(e, c))[name].configured, `${name} configured before`).toBe(true);
      if (name === "linear") expect(await getLinearToken(e), "cache warmed").toBe("tok_linear_1234");
      const d1 = await api(e, c, `/${name}/default`, "DELETE");
      expect(d1.status).toBe(200);
      expect(await d1.json()).toEqual({ ok: true });
      expect((await meta(e, c))[name].configured, `${name} after delete`).toBe(false);
      if (name === "linear") expect(await getLinearToken(e), "cached token dropped").toBeFalsy();
      expect((await api(e, c, `/${name}/default`, "DELETE")).status).toBe(200);
    }
  });

  it("deleting one integration leaves the others", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Jane" }));
    await api(e, c, "/linear", "POST", { token: "lin_abcd1234" });
    await api(e, c, "/github", "POST", { token: "ghp_abcd1234" });
    await api(e, c, "/github/default", "DELETE");
    const m = await meta(e, c);
    expect(m.github.configured).toBe(false);
    expect(m.linear.configured).toBe(true);
  });

  it("an env token reports fromEnv and survives DELETE", async () => {
    const e = env({ LINEAR_TOKEN: "lin_fromenv9999" }); const c = await login(e);
    const m = (await meta(e, c)).linear;
    expect(m).toMatchObject({ configured: true, fromEnv: true, last4: "9999" });
    expect((await api(e, c, "/linear/default", "DELETE")).status).toBe(200);
    expect((await meta(e, c)).linear).toMatchObject({ configured: true, fromEnv: true });
  });

  it("after Import the stored copy reports envFallback, and DELETE hands the key back to the env", async () => {
    const e = env({ LINEAR_TOKEN: "lin_fromenv9999" }); const c = await login(e);
    expect((await meta(e, c)).linear.envFallback, "control: nothing stored yet, so no fallback flag").toBeUndefined();
    expect((await handleAdmin(req("/admin/api/import-env", { method: "POST", headers: { Cookie: c } }), e)).status).toBe(200);
    const m = (await meta(e, c)).linear;
    expect(m).toMatchObject({ configured: true, envFallback: true, last4: "9999" });
    expect(m.fromEnv, "a stored record is not read as the env key itself").toBeUndefined();
    expect((await api(e, c, "/linear/default", "DELETE")).status).toBe(200);
    expect((await meta(e, c)).linear).toMatchObject({ configured: true, fromEnv: true });
  });

  it("with no LINEAR_TOKEN a stored key has no envFallback", async () => {
    const e = env(); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Jane" }));
    await api(e, c, "/linear", "POST", { token: "lin_stored1234" });
    expect((await meta(e, c)).linear).toMatchObject({ configured: true, last4: "1234" });
    expect((await meta(e, c)).linear.envFallback).toBeUndefined();
  });

  it("a stored key shadows the env token and is not fromEnv", async () => {
    const e = env({ LINEAR_TOKEN: "lin_fromenv9999" }); const c = await login(e);
    vi.stubGlobal("fetch", linearStub({ name: "Jane" }));
    await api(e, c, "/linear/default", "PUT", { token: "lin_stored1234" });
    const m = (await meta(e, c)).linear;
    expect(m.last4).toBe("1234");
    expect(m.fromEnv).toBeUndefined();
  });

  it("is tenant-scoped", async () => {
    const e = env();
    vi.stubGlobal("fetch", linearStub({ name: "Jane" }));
    const call = (path: string, method: string, tenant: string, body?: unknown) =>
      handleAdminAuthed(new Request(`https://relay.example/admin/api/integrations${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), e, `/admin/api/integrations${path}`, method, mintTenantId(tenant), everything);
    await call("/github", "POST", "tA", { token: "ghp_aaaa1111" });
    await call("/github", "POST", "tB", { token: "ghp_bbbb2222" });
    await call("/github/default", "DELETE", "tA");
    const a = pick(await (await call("", "GET", "tA")).json() as Parameters<typeof pick>[0], "github");
    const b = pick(await (await call("", "GET", "tB")).json() as Parameters<typeof pick>[0], "github");
    expect(a.configured).toBe(false);
    expect(b).toMatchObject({ configured: true, last4: "2222" });
  });
});
