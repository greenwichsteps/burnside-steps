import { describe, it, expect, beforeEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { getCredentials } from "../src/admin-auth";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";

function env(kv = fakeKV()) { return { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length" } as unknown as Env; }
async function login(e: Env): Promise<string> {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
}
beforeEach(() => invalidateConfigCache());

describe("admin-api auth", () => {
  it("reports needs-setup before any credentials exist", async () => {
    const res = await handleAdmin(req("/admin/api/session"), env());
    expect(await res.json()).toEqual({ setup: false, setupReady: true, authed: false });
  });
  it("setup then login issues a session cookie; session reports authed", async () => {
    const e = env();
    const cookie = await login(e);
    const res = await handleAdmin(req("/admin/api/session", { headers: { Cookie: cookie } }), e);
    // No setupReady once claimed. A claimed panel does not announce that its claim
    // credential is still configured.
    expect(await res.json()).toEqual({ setup: true, authed: true });
  });
  // The failure to fear is not "setup misbehaves" but "every admin route 500s, including the one
  // that recovers", so this asserts the way back in actually works rather than just that nothing
  // throws. A corrupt record is reachable by a truncated KV write or a hand-edited value.
  it("survives a corrupt credentials record, and setup can still recover the panel", async () => {
    const kv = fakeKV();
    const e = env(kv);
    await login(e);
    invalidateConfigCache();
    await kv.put("admin:credentials", '{"passwordHash":"abc');

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const session = await handleAdmin(req("/admin/api/session"), e);
      expect(session.status, "a corrupt record 500s every admin request").toBe(200);
      expect(await session.json()).toEqual({ setup: false, setupReady: true, authed: false });

      // The recovery itself, which is the point: setup is reachable again and still gated.
      const wrongToken = await handleAdmin(
        req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "nope", password: "password2" }) }),
        e,
      );
      expect(wrongToken.status, "recovery must not be an open door").toBe(403);

      const recovered = await handleAdmin(
        req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password2" }) }),
        e,
      );
      expect(recovered.status, "the operator cannot get back in").toBe(200);

      const after = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password2" }) }), e);
      expect(after.status).toBe(200);

      // Silent recovery is its own defect: the operator needs to know a record was discarded.
      expect(spy.mock.calls.flat().join(" ")).toContain("corrupt");
      // And the discarded value must not be echoed: it carries the password hash and salt.
      expect(spy.mock.calls.flat().join(" ")).not.toContain("passwordHash");
    } finally {
      spy.mockRestore();
    }
  });

  // Without this, replacing the `pw.length < 8` check with `if (false)` would leave the suite green
  // and an empty password would be accepted and hashed. The second assertion is the one that makes
  // this more than a status check: a partial write that stored a credential anyway would still
  // return 400.
  it("refuses to set up with a password under the minimum length", async () => {
    for (const password of ["short", "", "1234567"]) {
      const e = env();
      const res = await handleAdmin(
        req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password }) }),
        e,
      );
      expect(res.status, `password ${JSON.stringify(password)} was accepted`).toBe(400);
      expect(await getCredentials(e), "nothing may be stored by a rejected setup").toBeNull();
    }

    // Scoped: a setup that rejected everything would satisfy every line above.
    const ok = env();
    expect((await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), ok)).status).toBe(200);
  });

  // On a self-hosted relay the admin password is the ONLY credential, and LOGIN_LIMITER is the
  // documented compensation for PBKDF2 being pinned at workerd's iteration ceiling, so ignoring the
  // limiter's verdict must fail a test here, as it does for the sibling setup: bucket.
  it("rejects a login the limiter denied, even with the correct password", async () => {
    const e = env();
    await login(e); // establishes the credential this then fails to log in with

    const limited = { ...e, LOGIN_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } } as unknown as Env;
    const res = await handleAdmin(
      req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }),
      limited,
    );

    // The CORRECT password on purpose: a wrong one would 401 whether or not the limiter was
    // consulted, so it could not tell the two apart.
    expect(res.status, "the limiter's verdict was ignored").toBe(429);
    expect(res.headers.get("Set-Cookie"), "a throttled login must not issue a session").toBeNull();
  });

  it("still logs in when the limiter allows it", async () => {
    const e = env();
    await login(e);
    const allowed = { ...e, LOGIN_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) } } as unknown as Env;
    const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), allowed);
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toContain("__Host-bs_admin=");
  });

  it("rejects a second setup (409)", async () => {
    const e = env(); await login(e);
    const res = await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "x" }) }), e);
    expect(res.status).toBe(409);
  });
  it("rejects setup with a missing or wrong setupToken (403)", async () => {
    const e = env();
    const missing = await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
    expect(missing.status).toBe(403);
    const wrong = await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "nope", password: "password1" }) }), e);
    expect(wrong.status).toBe(403);
    const res = await handleAdmin(req("/admin/api/session"), e);
    expect(await res.json()).toEqual({ setup: false, setupReady: true, authed: false });
  });
  it("rejects setup entirely when ADMIN_SETUP_TOKEN is unset in env (403)", async () => {
    const e = { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
    const res = await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
    expect(res.status).toBe(403);
    expect((await res.json()) as { error: string }).toEqual({ error: "setup is disabled: set the ADMIN_SETUP_TOKEN secret" });
  });
  it("rejects a wrong password (401)", async () => {
    const e = env(); await login(e);
    const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "bad" }) }), e);
    expect(res.status).toBe(401);
  });
  it("gates a protected route without a session (401)", async () => {
    const e = env(); await login(e);
    const res = await handleAdmin(req("/admin/api/projects"), e);
    expect(res.status).toBe(401);
  });
  it("rejects a cross-origin mutation (403 CSRF)", async () => {
    const e = env(); const cookie = await login(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: { Cookie: cookie, Origin: "https://evil.com" }, body: "{}" }), e);
    expect(res.status).toBe(403);
  });
  it("setup issues a session cookie that authenticates the session", async () => {
    const e = env();
    const res = await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
    expect(res.status).toBe(200);
    const cookie = /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")?.[0];
    expect(cookie).toBeTruthy();
    const sess = await handleAdmin(req("/admin/api/session", { headers: { Cookie: cookie! } }), e);
    expect(await sess.json()).toEqual({ setup: true, authed: true });
  });

  it("session reports setupReady false when ADMIN_SETUP_TOKEN is unset", async () => {
    const e = { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
    const res = await handleAdmin(req("/admin/api/session"), e);
    expect(await res.json()).toEqual({ setup: false, setupReady: false, authed: false });
  });

  it("onboarding reports empty state for a fresh instance", async () => {
    const e = env(); const cookie = await login(e);
    const res = await handleAdmin(req("/admin/api/onboarding", { headers: { Cookie: cookie } }), e);
    expect(await res.json()).toEqual({ linearConfigured: false, projectCount: 0, importAvailable: false });
  });

  it("onboarding reflects linear token, project count, and env import availability", async () => {
    const e = { CONFIG: fakeKV(), PROJECT_MAP: { demo: { teamId: "t", origins: ["https://x.com"] } }, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length" } as unknown as Env;
    const cookie = await login(e);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 })));
    try { await handleAdmin(req("/admin/api/integrations/linear", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ token: "lin_abc" }) }), e); } finally { vi.unstubAllGlobals(); }
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ id: "acme", teamId: "team-uuid", origins: ["https://acme.com"] }) }), e);
    const res = await handleAdmin(req("/admin/api/onboarding", { headers: { Cookie: cookie } }), e);
    expect(await res.json()).toEqual({ linearConfigured: true, projectCount: 1, importAvailable: true });
  });
});

describe("admin-api linear test-before-persist", () => {
  it("validates a token supplied in the request body without persisting it", async () => {
    const e = env(); const cookie = await login(e);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { viewer: { name: "Ada" } } }), { status: 200, headers: { "content-type": "application/json" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await handleAdmin(req("/admin/api/integrations/linear/default/test", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ token: "lin_probe" }) }), e);
      expect(await res.json()).toEqual({ ok: true, viewer: "Ada" });
      expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "lin_probe" });
    } finally { vi.unstubAllGlobals(); }
    // the probe token must NOT have been stored
    const integ = await handleAdmin(req("/admin/api/integrations", { headers: { Cookie: cookie } }), e);
    expect((await integ.json() as { linear: unknown }).linear).toEqual({ connections: [] });
  });

  it("falls back to the stored token when the body has none", async () => {
    const e = env(); const cookie = await login(e);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 })));
    try { await handleAdmin(req("/admin/api/integrations/linear", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ token: "lin_stored" }) }), e); } finally { vi.unstubAllGlobals(); }
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { viewer: { name: "Stored" } } }), { status: 200, headers: { "content-type": "application/json" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await handleAdmin(req("/admin/api/integrations/linear/default/test", { method: "POST", headers: { Cookie: cookie }, body: "{}" }), e);
      expect(await res.json()).toEqual({ ok: true, viewer: "Stored" });
      expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "lin_stored" });
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("admin-api project theme validation", () => {
  it("rejects a theme.accent that is not a strict six-digit hex (400)", async () => {
    const e = env(); const cookie = await login(e);
    for (const accent of ["red", "#fff", "rgb(1,2,3)", 42]) {
      const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ id: "acme", teamId: "team-uuid", origins: ["https://acme.com"], theme: { accent } }) }), e);
      expect(res.status, JSON.stringify(accent)).toBe(400);
    }
  });

  it("accepts a valid theme.accent and stores it", async () => {
    const e = env(); const cookie = await login(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ id: "acme", teamId: "team-uuid", origins: ["https://acme.com"], theme: { accent: "#0a2540" } }) }), e);
    expect(res.status).toBe(200);
    const list = await handleAdmin(req("/admin/api/projects", { headers: { Cookie: cookie } }), e);
    const body = (await list.json()) as { projects: { id: string; theme?: { accent: string } }[] };
    expect(body.projects.find((p) => p.id === "acme")!.theme).toEqual({ accent: "#0a2540" });
  });

  it("saving a project with no theme key at all still succeeds, unchanged", async () => {
    const e = env(); const cookie = await login(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ id: "acme", teamId: "team-uuid", origins: ["https://acme.com"] }) }), e);
    expect(res.status).toBe(200);
    const list = await handleAdmin(req("/admin/api/projects", { headers: { Cookie: cookie } }), e);
    const body = (await list.json()) as { projects: { id: string; theme?: { accent: string } }[] };
    expect(body.projects.find((p) => p.id === "acme")!.theme).toBeUndefined();
  });
});
