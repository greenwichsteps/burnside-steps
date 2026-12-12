import { describe, it, expect, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin, handleAdminAuthed } from "../src/admin-api";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";
import type { TenantId } from "../src/storage/types";
import { req } from "./helpers/adminReq";
import { capped } from "./helpers/entitlements";

const env = () => ({ CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length" } as unknown as Env);
async function auth(e: Env) {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const r = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return { Cookie: /__Host-bs_admin=[^;]+/.exec(r.headers.get("Set-Cookie")!)![0] };
}
const create = (e: Env, h: Record<string, string>, id: string) =>
  handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id, teamId: "t", origins: ["https://x.com"], mode: "on" }) }), e);

beforeEach(() => invalidateConfigCache());

// The relay's own entry passes SELF_HOSTED, which has no cap, so the cap is exercised through
// handleAdminAuthed with a host's plan capped at three.
const T = mintTenantId("t1");
const call = (e: Env, path: string, method: string, tenant: TenantId, payload?: unknown) =>
  handleAdminAuthed(new Request("https://relay.example" + path, { method, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}) }), e, path, method, tenant, capped(3));
const createCapped = (e: Env, id: string) => call(e, "/admin/api/projects", "POST", T, { id, teamId: "t", origins: ["https://x.com"], mode: "on" });
const putCapped = (e: Env, id: string, teamId: string) => call(e, `/admin/api/projects/${id}`, "PUT", T, { teamId, origins: ["https://x.com"], mode: "on" });

describe("project cap (a host's plan with a cap of three)", () => {
  it("allows 3 projects and rejects a 4th new one with a limit message", async () => {
    const e = env();
    expect((await createCapped(e, "a")).status).toBe(200);
    expect((await createCapped(e, "b")).status).toBe(200);
    expect((await createCapped(e, "c")).status).toBe(200);
    const fourth = await createCapped(e, "d");
    expect(fourth.status).toBe(403);
    // A fixed token the dashboard can map, with the limit beside it.
    expect(await fourth.json()).toEqual({ error: "project limit reached", max: 3 });
  });
  it("never blocks updating an existing project at the cap", async () => {
    const e = env();
    await createCapped(e, "a"); await createCapped(e, "b"); await createCapped(e, "c");
    expect((await putCapped(e, "a", "t2")).status).toBe(200);
    // POST doesn't rewrite an existing id: it is refused as taken, not as over the cap.
    const again = await createCapped(e, "a");
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("project id taken");
  });
  it("blocks a PUT that creates a new id past the cap, but allows PUT to an existing id", async () => {
    const e = env();
    await createCapped(e, "a"); await createCapped(e, "b"); await createCapped(e, "c");
    const putNew = await putCapped(e, "d", "t");
    expect(putNew.status).toBe(403);
    expect(await putNew.json()).toEqual({ error: "project limit reached", max: 3 });
    expect((await putCapped(e, "a", "t2")).status).toBe(200);
  });
});

describe("project cap (self-hosted)", () => {
  it("has no cap: a fourth project on the default tenant is accepted", async () => {
    const e = env(); const h = await auth(e);
    for (const id of ["a", "b", "c", "d"]) expect((await create(e, h, id)).status).toBe(200);
  });
});

describe("GET /admin/api/entitlements", () => {
  it("returns every-feature entitlements for a self-hosted relay when authed", async () => {
    const e = env(); const h = await auth(e);
    const r = await handleAdmin(req("/admin/api/entitlements", { headers: h }), e);
    expect(r.status).toBe(200);
    // Infinity does not survive JSON: it serializes as null.
    expect(await r.json()).toEqual({ maxProjects: null, removeBranding: true, theming: true });
  });
  it("returns the plan the host's resolver gives", async () => {
    const plan = { maxProjects: 7, removeBranding: true, theming: false };
    const r = await handleAdminAuthed(new Request("https://relay.example/admin/api/entitlements"), env(), "/admin/api/entitlements", "GET", T, () => Promise.resolve(plan));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(plan);
  });
  it("401 when unauthed", async () => {
    expect((await handleAdmin(req("/admin/api/entitlements"), env())).status).toBe(401);
  });
});
