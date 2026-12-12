import { describe, it, expect, afterEach, vi } from "vitest";
import { fetchRepos } from "../src/repo-listing";
import { INTERACTIVE_TIMEOUT_MS } from "../src/timeouts";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const gh = (items: { full_name?: unknown; name?: string }[], headers: Record<string, string> = {}) => json(items, 200, headers);
const stub = (...answers: (Response | Error)[]) => {
  // The init as fetchRepos builds it: a plain headers object, so a test can read one header.
  const m = vi.fn<(url: string, init: RequestInit & { headers: Record<string, string> }) => Promise<Response>>();
  for (const a of answers) a instanceof Error ? m.mockRejectedValueOnce(a) : m.mockResolvedValueOnce(a);
  vi.stubGlobal("fetch", m);
  return m;
};
afterEach(() => vi.unstubAllGlobals());

describe("fetchRepos github", () => {
  it("lists recent repositories with the key, keeping order", async () => {
    const m = stub(gh([{ full_name: "acme/web", name: "web" }, { full_name: "jdoe/api", name: "api" }]));
    const r = await fetchRepos("github", "ghp_x", {});
    expect(r).toEqual({ ok: true, repos: [{ path: "acme/web", name: "web" }, { path: "jdoe/api", name: "api" }], truncated: false });
    expect(m).toHaveBeenCalledTimes(1);
    expect(m.mock.calls[0]![0]).toBe("https://api.github.com/user/repos?sort=pushed&per_page=100");
    const h = m.mock.calls[0]![1].headers;
    expect(h.Authorization).toBe("Bearer ghp_x");
    expect(h.Accept).toBe("application/vnd.github+json");
    expect(h["User-Agent"]).toBeTruthy();
    expect(m.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });
  it("is truncated when a Link header has rel=next", async () => {
    stub(gh([{ full_name: "a/b", name: "b" }], { link: '<https://api.github.com/x?page=2>; rel="next"' }));
    expect((await fetchRepos("github", "t", {}) as { truncated: boolean }).truncated).toBe(true);
    stub(gh([{ full_name: "a/b", name: "b" }]));
    expect((await fetchRepos("github", "t", {}) as { truncated: boolean }).truncated).toBe(false);
  });
  it("searches across the login and the owners of recent repositories, busiest first", async () => {
    const recent = [["acme", "a1"], ["beta", "b1"], ["acme", "a2"], ["jdoe", "l1"], ["acme", "a3"]].map(([o, n]) => ({ full_name: `${o}/${n}`, name: n }));
    const m = stub(json({ login: "jdoe" }), gh(recent), json({ total_count: 1, incomplete_results: false, items: [{ full_name: "acme/old-site", name: "old-site" }] }));
    const r = await fetchRepos("github", "t", { q: "old" });
    expect(r).toEqual({ ok: true, repos: [{ path: "acme/old-site", name: "old-site" }], truncated: false });
    const urls = m.mock.calls.map((c) => String(c[0]));
    expect(urls.slice(0, 2).sort()).toEqual(["https://api.github.com/user", "https://api.github.com/user/repos?sort=pushed&per_page=100"].sort());
    const u = new URL(urls[2]!);
    expect(u.origin + u.pathname).toBe("https://api.github.com/search/repositories");
    expect(u.searchParams.get("q")).toBe("old in:name user:jdoe user:acme user:beta");
    expect(u.searchParams.get("per_page")).toBe("50");
    expect(m.mock.calls[2]![1].signal).toBeInstanceOf(AbortSignal);
  });
  it("is truncated when the search has more than it returned", async () => {
    stub(json({ login: "jdoe" }), gh([]), json({ total_count: 80, incomplete_results: false, items: [{ full_name: "jdoe/x", name: "x" }] }));
    expect((await fetchRepos("github", "t", { q: "x" }) as { truncated: boolean }).truncated).toBe(true);
    stub(json({ login: "jdoe" }), gh([]), json({ total_count: 1, incomplete_results: true, items: [{ full_name: "jdoe/x", name: "x" }] }));
    expect((await fetchRepos("github", "t", { q: "x" }) as { truncated: boolean }).truncated).toBe(true);
  });
  it("caps the search query at 256 characters on a whole user: qualifier", async () => {
    const recent = Array.from({ length: 40 }, (_, i) => ({ full_name: `organization-number-${String(i).padStart(2, "0")}/r`, name: "r" }));
    const m = stub(json({ login: "jdoe" }), gh(recent), json({ total_count: 0, items: [] }));
    const r = await fetchRepos("github", "t", { q: "old" });
    const q = new URL(String(m.mock.calls[2]![0])).searchParams.get("q")!;
    expect(q.length).toBeLessThanOrEqual(256);
    expect(q).toMatch(/ user:[^ ]+$/);
    expect(q.split(" user:").length - 1).toBeLessThan(41);
    expect(q.split(" ").every((p, i) => i < 2 || /^user:[^ ]+$/.test(p))).toBe(true);
    expect(r).toMatchObject({ ok: true, truncated: true });
  });
  it("does not repeat the login when it is also an owner", async () => {
    const m = stub(json({ login: "Jane" }), gh([{ full_name: "jane/a", name: "a" }]), json({ total_count: 0, items: [] }));
    await fetchRepos("github", "t", { q: "a" });
    expect(new URL(String(m.mock.calls[2]![0])).searchParams.get("q")).toBe("a in:name user:Jane");
  });
  it("a typed owner/repo path searches that owner for the name, without /user or the recent list", async () => {
    const m = stub(json({ total_count: 1, incomplete_results: false, items: [{ full_name: "acme/legacy-api", name: "legacy-api" }] }));
    const r = await fetchRepos("github", "t", { q: " acme /legacy-api" });
    expect(r).toEqual({ ok: true, repos: [{ path: "acme/legacy-api", name: "legacy-api" }], truncated: false });
    expect(m).toHaveBeenCalledTimes(1);
    const u = new URL(String(m.mock.calls[0]![0]));
    expect(u.origin + u.pathname).toBe("https://api.github.com/search/repositories");
    expect(u.searchParams.get("q")).toBe("legacy-api in:name user:acme");
    expect(u.searchParams.get("per_page")).toBe("50");
  });
  it("an owner with an empty name searches just that owner", async () => {
    const m = stub(json({ total_count: 0, items: [] }));
    await fetchRepos("github", "t", { q: "acme/" });
    expect(m).toHaveBeenCalledTimes(1);
    expect(new URL(String(m.mock.calls[0]![0])).searchParams.get("q")).toBe("user:acme");
  });
  it("a path with an empty owner is a plain name search", async () => {
    const m = stub(json({ login: "jdoe" }), gh([]), json({ total_count: 0, items: [] }));
    await fetchRepos("github", "t", { q: "/old" });
    expect(new URL(String(m.mock.calls[2]![0])).searchParams.get("q")).toBe("old in:name user:jdoe");
  });
  it.each(["a user:b/x", "my org/x"])("an owner part that is not a GitHub login (%j) is treated as an empty owner: no term from it reaches the search", async (typed) => {
    const m = stub(json({ login: "jdoe" }), gh([{ full_name: "acme/a", name: "a" }]), json({ total_count: 0, items: [] }));
    await fetchRepos("github", "t", { q: typed });
    expect(m).toHaveBeenCalledTimes(3);
    const q = new URL(String(m.mock.calls[2]![0])).searchParams.get("q")!;
    expect(q).toBe("x in:name user:jdoe user:acme");
    expect(q).not.toContain("user:b");
    expect(q).not.toMatch(/\borg\b/);
  });
  it("an invalid owner with no name part sends nothing and leaks no term", async () => {
    const m = stub();
    expect(await fetchRepos("github", "t", { q: "a user:b/" })).toEqual({ ok: true, repos: [], truncated: false });
    expect(m).not.toHaveBeenCalled();
  });
  it("an owner of 39 characters is searched; one of 40 is not", async () => {
    const ok39 = "a".repeat(39);
    const m = stub(json({ total_count: 0, items: [] }));
    await fetchRepos("github", "t", { q: `${ok39}/x` });
    expect(new URL(String(m.mock.calls[0]![0])).searchParams.get("q")).toBe(`x in:name user:${ok39}`);
    const m2 = stub(json({ login: "jdoe" }), gh([]), json({ total_count: 0, items: [] }));
    await fetchRepos("github", "t", { q: `${"a".repeat(40)}/x` });
    expect(new URL(String(m2.mock.calls[2]![0])).searchParams.get("q")).toBe("x in:name user:jdoe");
  });
  it("a search answer whose items is not an array is unavailable", async () => {
    stub(json({ total_count: 0, items: "nope" }));
    expect(await fetchRepos("github", "t", { q: "acme/x" })).toEqual({ ok: false, reason: "unavailable" });
    stub(json({ total_count: 0 }));
    expect(await fetchRepos("github", "t", { q: "acme/x" })).toEqual({ ok: false, reason: "unavailable" });
  });
  it("the timeout given to fetch is INTERACTIVE_TIMEOUT_MS", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      stub(gh([]));
      await fetchRepos("github", "t", {});
      stub(json([]));
      await fetchRepos("gitlab", "t", {});
      expect(spy.mock.calls).toEqual([[INTERACTIVE_TIMEOUT_MS], [INTERACTIVE_TIMEOUT_MS]]);
    } finally { spy.mockRestore(); }
  });
});

describe("fetchRepos gitlab", () => {
  it("lists recent projects with PRIVATE-TOKEN and no redirects", async () => {
    const m = stub(json([{ path_with_namespace: "acme/web", name: "Web" }], 200, { "x-next-page": "2" }));
    const r = await fetchRepos("gitlab", "glpat", {});
    expect(r).toEqual({ ok: true, repos: [{ path: "acme/web", name: "Web" }], truncated: true });
    expect(m.mock.calls[0]![0]).toBe("https://gitlab.com/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100");
    expect(m.mock.calls[0]![1].headers["PRIVATE-TOKEN"]).toBe("glpat");
    expect(m.mock.calls[0]![1].redirect).toBe("manual");
    expect(m.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });
  it("is not truncated when x-next-page is empty or absent", async () => {
    stub(json([], 200, { "x-next-page": "" }));
    expect((await fetchRepos("gitlab", "t", {}) as { truncated: boolean }).truncated).toBe(false);
    stub(json([]));
    expect((await fetchRepos("gitlab", "t", {}) as { truncated: boolean }).truncated).toBe(false);
  });
  it("uses the given host and searches", async () => {
    const m = stub(json([]));
    await fetchRepos("gitlab", "t", { host: "git.acme.io", q: "web" });
    expect(m.mock.calls[0]![0]).toBe("https://git.acme.io/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100&search=web");
  });
  it("a typed path searches by the last segment and keeps only projects whose path contains it", async () => {
    const m = stub(json([{ path_with_namespace: "Acme/Legacy-API", name: "Legacy API" }, { path_with_namespace: "other/legacy-api", name: "legacy-api" }]));
    const r = await fetchRepos("gitlab", "t", { q: "acme/legacy" });
    expect(m.mock.calls[0]![0]).toBe("https://gitlab.com/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100&search=legacy");
    expect(r).toMatchObject({ ok: true, repos: [{ path: "Acme/Legacy-API" }] });
    expect((r as { repos: unknown[] }).repos).toHaveLength(1);
  });
  it("a typed path ending in / searches the segment before it", async () => {
    const m = stub(json([{ path_with_namespace: "grp/sub/x", name: "x" }, { path_with_namespace: "grp2/y", name: "y" }]));
    const r = await fetchRepos("gitlab", "t", { q: "grp/sub/" });
    expect(m.mock.calls[0]![0]).toBe("https://gitlab.com/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100&search=sub");
    expect((r as { repos: { path: string }[] }).repos.map((x) => x.path)).toEqual(["grp/sub/x"]);
  });
  it("maps 401 to auth, 429 to rate and 500 to unavailable", async () => {
    stub(json({}, 401)); expect(await fetchRepos("gitlab", "t", {})).toEqual({ ok: false, reason: "auth" });
    stub(json({}, 429)); expect(await fetchRepos("gitlab", "t", {})).toEqual({ ok: false, reason: "rate" });
    stub(json({}, 500)); expect(await fetchRepos("gitlab", "t", {})).toEqual({ ok: false, reason: "unavailable" });
  });
  it("treats a 3xx as unavailable", async () => {
    stub(new Response(null, { status: 302, headers: { location: "https://evil.example" } }));
    expect(await fetchRepos("gitlab", "t", {})).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("fetchRepos shape and failures", () => {
  it("drops malformed items and rejects a non-array body", async () => {
    stub(gh([{ full_name: "a/b", name: "b" }, { full_name: 5 }, { name: "x" }]));
    expect(await fetchRepos("github", "t", {})).toMatchObject({ ok: true, repos: [{ path: "a/b", name: "b" }] });
    stub(json([{ path_with_namespace: "a/b", name: "B" }, { path_with_namespace: null }]));
    expect(await fetchRepos("gitlab", "t", {})).toMatchObject({ ok: true, repos: [{ path: "a/b", name: "B" }] });
    stub(json({ message: "no" }));
    expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "unavailable" });
  });
  it("maps failures", async () => {
    stub(json({}, 401)); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "auth" });
    stub(json({}, 403, { "x-ratelimit-remaining": "0" })); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "rate" });
    stub(json({}, 429)); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "rate" });
    stub(json({}, 403)); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "auth" });
    stub(json({}, 403, { "retry-after": "60" })); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "rate" });
    stub(json({}, 403, { "x-ratelimit-remaining": "4999" })); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "auth" });
    stub(new Error("boom")); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "network" });
    stub(json({}, 500)); expect(await fetchRepos("github", "t", {})).toEqual({ ok: false, reason: "unavailable" });
  });
  it("reports a failure of the search step", async () => {
    stub(json({ login: "jdoe" }), gh([]), json({}, 403, { "x-ratelimit-remaining": "0" }));
    expect(await fetchRepos("github", "t", { q: "x" })).toEqual({ ok: false, reason: "rate" });
    stub(json({}, 401), gh([]));
    expect(await fetchRepos("github", "t", { q: "x" })).toEqual({ ok: false, reason: "auth" });
  });
});
