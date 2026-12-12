import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin, handleAdminAuthed } from "../src/admin-api";
import { invalidateConfigCache } from "../src/config-store";
import { mintTenantId } from "../src/storage";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";
import { everything } from "./helpers/entitlements";

function env(kv = fakeKV()) { return { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length" } as unknown as Env; }
async function login(e: Env): Promise<string> {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
}
const viewerOk = () => vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 }));
async function store(e: Env, cookie: string, token: string) {
  vi.stubGlobal("fetch", viewerOk());
  await handleAdmin(req("/admin/api/integrations/linear", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ token }) }), e);
  vi.unstubAllGlobals();
}
const getTeams = (e: Env, cookie: string) => handleAdmin(req("/admin/api/integrations/linear/default/teams", { headers: { Cookie: cookie } }), e);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const page = (hasNextPage: boolean) => ({ hasNextPage });
const team = (id: string, name: string, projects: { id: string; name: string }[], more = false) =>
  ({ id, name, key: id.toUpperCase(), projects: { pageInfo: page(more), nodes: projects } });
const answer = (nodes: unknown[], more = false) => json({ data: { teams: { pageInfo: page(more), nodes } } });

beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("GET /admin/api/integrations/linear/:id/teams", () => {
  it("lists teams and projects from the stored key, sorted by name", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "lin_stored");
    const fetchMock = vi.fn().mockResolvedValue(answer([
      team("z1", "Zeta", [{ id: "p2", name: "Beta" }, { id: "p1", name: "Alpha" }]),
      team("a1", "Alpha", [{ id: "p4", name: "Y" }, { id: "p3", name: "X" }]),
    ]));
    vi.stubGlobal("fetch", fetchMock);
    const res = await getTeams(e, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      teams: [
        { id: "a1", name: "Alpha", key: "A1", projects: [{ id: "p3", name: "X" }, { id: "p4", name: "Y" }] },
        { id: "z1", name: "Zeta", key: "Z1", projects: [{ id: "p1", name: "Alpha" }, { id: "p2", name: "Beta" }] },
      ],
      truncated: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "lin_stored" });
  });

  it("says when the listing was cut short", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "lin_stored");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer([team("a1", "Alpha", [])], true)));
    expect(((await (await getTeams(e, cookie)).json()) as { truncated: boolean }).truncated).toBe(true);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer([team("a1", "Alpha", []), team("b1", "Beta", [], true)])));
    expect(((await (await getTeams(e, cookie)).json()) as { truncated: boolean }).truncated).toBe(true);
  });

  it("refuses with no stored key, and never calls Linear", async () => {
    const e = env(); const cookie = await login(e);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await getTeams(e, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "no token configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const cases: [string, () => Promise<Response>, string][] = [
    ["HTTP 401", async () => json({}, 401), "auth failed"],
    ["AUTHENTICATION_ERROR", async () => json({ errors: [{ extensions: { code: "AUTHENTICATION_ERROR" } }] }), "auth failed"],
    ["fetch rejects", async () => { throw new Error("boom"); }, "network error"],
    ["HTTP 500", async () => json({}, 500), "linear teams unavailable"],
    ["RATELIMITED", async () => json({ errors: [{ extensions: { code: "RATELIMITED" } }] }), "linear teams unavailable"],
    ["no data.teams.nodes", async () => json({ data: {} }), "linear teams unavailable"],
  ];
  it.each(cases)("classifies $0 as $2", async (_name, respond, error) => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "lin_stored");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(respond));
    const res = await getTeams(e, cookie);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error });
  });

  it("never echoes the key or Linear's error text", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "lin_stored");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ errors: [{ message: "token lin_stored is bad" }] }, 400)));
    const spies = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const res = await getTeams(e, cookie);
      expect(res.status, "the route must answer, or the leak checks below pass vacuously").toBe(502);
      const text = JSON.stringify(await res.json());
      expect(text).not.toContain("lin_stored");
      expect(text).not.toContain("is bad");
      const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
      expect(logged).not.toContain("lin_stored");
      expect(logged).not.toContain("is bad");
    } finally { spies.forEach((s) => s.mockRestore()); }
  });

  it("is scoped to the tenant", async () => {
    const e = env();
    vi.stubGlobal("fetch", viewerOk());
    for (const [t, key] of [["t1", "lin_key_one"], ["t2", "lin_key_two"]] as const) {
      await handleAdminAuthed(new Request("https://relay.example/admin/api/integrations/linear", { method: "POST", body: JSON.stringify({ token: key }) }), e, "/admin/api/integrations/linear", "POST", mintTenantId(t), everything);
    }
    const fetchMock = vi.fn().mockImplementation(async () => answer([]));
    vi.stubGlobal("fetch", fetchMock);
    for (const [i, [t, key]] of ([["t1", "lin_key_one"], ["t2", "lin_key_two"], ["t1", "lin_key_one"]] as const).entries()) {
      const res = await handleAdminAuthed(new Request("https://relay.example/admin/api/integrations/linear/default/teams"), e, "/admin/api/integrations/linear/default/teams", "GET", mintTenantId(t), everything);
      expect(res.status).toBe(200);
      expect((fetchMock.mock.calls[i]![1] as RequestInit).headers, t).toMatchObject({ Authorization: key });
    }
  });

  it("skips malformed team and project nodes and keeps the good ones", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "lin_stored");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer([
      null, 7, { id: "x" },
      team("a1", "Alpha", [{ id: "p1", name: "Good" }, { id: "p2" } as never, null as never, { id: "p3", name: "Ok" }]),
    ])));
    const res = await getTeams(e, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ teams: [{ id: "a1", name: "Alpha", key: "A1", projects: [{ id: "p1", name: "Good" }, { id: "p3", name: "Ok" }] }], truncated: false });
  });
});
