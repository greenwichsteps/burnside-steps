import { describe, it, expect, vi, afterEach } from "vitest";
import { loadRepos, matchesAny } from "../repo-lists";

// The loader and the match rule the project page's repository field uses.
describe("loadRepos", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) => {
    const f = vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", f);
    return f;
  };

  it("asks the connection's repos route, with no query when none is given", async () => {
    const f = answer(200, { repos: [{ path: "acme/web", name: "web" }], truncated: false });
    expect(await loadRepos("/admin/api", "github", "my conn")).toEqual({ ok: true, repos: [{ path: "acme/web", name: "web" }], truncated: false });
    expect(f.mock.calls[0]![0]).toBe("/admin/api/integrations/github/my%20conn/repos");
  });

  it("adds host and q as encoded parameters, and omits blank ones", async () => {
    const f = answer(200, { repos: [], truncated: true });
    await loadRepos("/admin/api", "gitlab", "c", { host: "gitlab.example.com", q: "a b&c" });
    expect(f.mock.calls[0]![0]).toBe("/admin/api/integrations/gitlab/c/repos?host=gitlab.example.com&q=a%20b%26c");
    await loadRepos("/admin/api", "gitlab", "c", { host: "", q: "   " });
    expect(f.mock.calls[1]![0]).toBe("/admin/api/integrations/gitlab/c/repos");
  });

  it("hands back the relay's error and status on a refusal", async () => {
    answer(502, { error: "auth failed" });
    expect(await loadRepos("/admin/api", "github", "c")).toEqual({ ok: false, error: "auth failed", status: 502 });
  });

  it("does not take a 200 without a repos array as an answer", async () => {
    answer(200, {});
    expect((await loadRepos("/admin/api", "github", "c")).ok).toBe(false);
  });

  it("survives a dropped connection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    expect(await loadRepos("/admin/api", "github", "c")).toMatchObject({ ok: false, status: 0 });
  });
});

describe("matchesAny", () => {
  const repos = [{ path: "acme/web", name: "web" }];
  it("ignores case and surrounding spaces", () => {
    expect(matchesAny("Acme/Web", repos)).toBe(true);
    expect(matchesAny("  acme/web  ", repos)).toBe(true);
  });
  it("matches a substring", () => expect(matchesAny("cme/w", repos)).toBe(true));
  it("rejects text that is in no path", () => expect(matchesAny("acme/zzz", repos)).toBe(false));
});
