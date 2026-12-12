import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";

function env(extra: Record<string, unknown> = {}) { return { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length", ...extra } as unknown as Env; }
async function login(e: Env): Promise<string> {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const res = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return /__Host-bs_admin=[^;]+/.exec(res.headers.get("Set-Cookie") || "")![0];
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function store(e: Env, cookie: string, kind: "github" | "gitlab", token: string, name?: string): Promise<string> {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ login: "op", username: "op" })));
  const res = await handleAdmin(req(`/admin/api/integrations/${kind}`, { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ token, ...(name ? { name } : {}) }) }), e);
  vi.unstubAllGlobals();
  return ((await res.json()) as { connection: { id: string } }).connection.id;
}
const get = (e: Env, cookie: string, path: string) => handleAdmin(req(`/admin/api/integrations/${path}`, { headers: { Cookie: cookie } }), e);
const ghRepos = () => json([{ full_name: "o/b", name: "b" }, { full_name: "o/a", name: "a" }]);
const url = (m: ReturnType<typeof vi.fn>, i = 0) => String(m.mock.calls[i]![0]);

beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("GET /admin/api/integrations/<github|gitlab>/:id/repos", () => {
  it("lists GitHub repos from the stored default key; the key goes out, never back", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "github", "ghp_stored");
    const f = vi.fn().mockResolvedValue(ghRepos());
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "github/default/repos");
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(JSON.parse(text)).toEqual({ repos: [{ path: "o/b", name: "b" }, { path: "o/a", name: "a" }], truncated: false });
    expect(text).not.toContain("ghp_stored");
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer ghp_stored" });
  });

  it("lists from a named connection id", async () => {
    const e = env(); const cookie = await login(e);
    await store(e, cookie, "github", "ghp_one");
    const id = await store(e, cookie, "github", "ghp_two", "Second");
    expect(id).not.toBe("default");
    const f = vi.fn().mockResolvedValue(ghRepos());
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, `github/${id}/repos`);
    expect(res.status).toBe(200);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: "Bearer ghp_two" });
  });

  it("refuses an invalid connection id without fetching", async () => {
    const e = env(); const cookie = await login(e);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "github/..%2Fx/repos");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid connection" });
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses GitLab with no stored key", async () => {
    const e = env(); const cookie = await login(e);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "gitlab/default/repos");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "no token configured" });
    expect(f).not.toHaveBeenCalled();
  });

  it.each(["a", "x".repeat(101), " a "])("refuses a search of %j as invalid, without fetching", async (q) => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "github", "ghp_stored");
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, `github/default/repos?q=${encodeURIComponent(q)}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid search" });
    expect(f).not.toHaveBeenCalled();
  });

  it("trims the search before sending it", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "gitlab", "glpat_stored");
    const f = vi.fn().mockResolvedValue(json([]));
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, `gitlab/default/repos?q=${encodeURIComponent(" ab ")}`);
    expect(res.status).toBe(200);
    expect(url(f)).toContain("&search=ab");
    expect(url(f)).not.toContain("search=%20");
  });

  it("trims the GitHub search before sending it: q=\" ab \" reaches GitHub as ab", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "github", "ghp_stored");
    const f = vi.fn().mockImplementation(async (u: unknown) => String(u).includes("/search/") ? json({ total_count: 0, items: [] }) : String(u).endsWith("/user") ? json({ login: "op" }) : ghRepos());
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, `github/default/repos?q=${encodeURIComponent(" ab ")}`);
    expect(res.status).toBe(200);
    const search = f.mock.calls.map((c) => String(c[0])).find((u) => u.includes("/search/"))!;
    expect(new URL(search).searchParams.get("q")).toMatch(/^ab in:name /);
  });

  it("checks the GitLab host before reading the key: no key and an unlisted host is the host error", async () => {
    const e = env(); const cookie = await login(e);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "gitlab/default/repos?host=git.evil.test");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "GitLab host is not allow-listed" });
    expect(f).not.toHaveBeenCalled();
  });

  it.each(["", "&host="])("sends a GitLab listing with an empty or absent host to gitlab.com (%j)", async (suffix) => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "gitlab", "glpat_stored");
    const f = vi.fn().mockResolvedValue(json([{ path_with_namespace: "g/p", name: "p" }]));
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, `gitlab/default/repos?x=1${suffix}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ repos: [{ path: "g/p", name: "p" }], truncated: false });
    expect(f).toHaveBeenCalledTimes(1);
    expect(url(f).startsWith("https://gitlab.com/")).toBe(true);
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ "PRIVATE-TOKEN": "glpat_stored" });
  });

  it("refuses a GitLab host that is not allow-listed, and never fetches", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "gitlab", "glpat_stored");
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "gitlab/default/repos?host=git.evil.test");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "GitLab host is not allow-listed" });
    expect(f).not.toHaveBeenCalled();
  });

  it("sends to an allow-listed GitLab host", async () => {
    const e = env({ GITLAB_ALLOWED_HOSTS: "git.evil.test" }); const cookie = await login(e); await store(e, cookie, "gitlab", "glpat_stored");
    const f = vi.fn().mockResolvedValue(json([]));
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "gitlab/default/repos?host=git.evil.test");
    expect(res.status).toBe(200);
    expect(url(f).startsWith("https://git.evil.test/")).toBe(true);
  });

  it("ignores a host for GitHub", async () => {
    const e = env(); const cookie = await login(e); await store(e, cookie, "github", "ghp_stored");
    const f = vi.fn().mockResolvedValue(ghRepos());
    vi.stubGlobal("fetch", f);
    const res = await get(e, cookie, "github/default/repos?host=git.unlisted.test");
    expect(res.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    expect(url(f).startsWith("https://api.github.com/")).toBe(true);
  });

  const cases: [string, "github" | "gitlab", Response | Error, string][] = [
    ["auth", "github", json({}, 401), "auth failed"],
    ["network", "github", new Error("boom"), "network error"],
    ["rate", "github", json({}, 429), "rate limited"],
    ["unavailable (GitHub)", "github", json({}, 500), "github repos unavailable"],
    ["unavailable (GitLab)", "gitlab", json({}, 500), "gitlab repos unavailable"],
  ];
  it.each(cases)("maps $0 to $3", async (_n, kind, outcome, error) => {
    const e = env(); const cookie = await login(e); await store(e, cookie, kind, "tok_stored");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => { if (outcome instanceof Error) throw outcome; return outcome.clone(); }));
    const res = await get(e, cookie, `${kind}/default/repos`);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error });
  });

  it("is not a route for Linear: it answers as any unknown admin path does", async () => {
    const e = env(); const cookie = await login(e);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const unknown = await get(e, cookie, "linear/default/nope");
    const res = await get(e, cookie, "linear/default/repos");
    expect(unknown.status).toBe(404);
    expect(res.status).toBe(unknown.status);
    expect(await res.json()).toEqual(await unknown.json());
    expect(f).not.toHaveBeenCalled();
  });
});
