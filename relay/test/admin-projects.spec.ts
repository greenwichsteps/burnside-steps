import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache, writeProject, getConnectionToken } from "../src/config-store";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";

const env = (kv = fakeKV()) => ({ CONFIG: kv, PROJECT_MAP: { demo: { teamId: "t1", origins: ["https://a.com"] } }, LINEAR_TOKEN: "env-token", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length" } as unknown as Env);
async function auth(e: Env) {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
  const r = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return { Cookie: /__Host-bs_admin=[^;]+/.exec(r.headers.get("Set-Cookie")!)![0] };
}
beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("admin projects + integrations", () => {
  it("creates, lists, updates and deletes a project", async () => {
    const e = env(); const h = await auth(e);
    const create = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", name: "Acme", teamId: "tA", origins: ["https://acme.com"], mode: "on" }) }), e);
    expect(create.status).toBe(200);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const listBody = (await list.json()) as { projects: { id: string }[] };
    expect(listBody.projects.map((p) => p.id)).toContain("acme");
    const upd = await handleAdmin(req("/admin/api/projects/acme", { method: "PUT", headers: h, body: JSON.stringify({ name: "Acme Inc", teamId: "tA", origins: ["https://acme.com"], mode: "on" }) }), e);
    expect(upd.status).toBe(200);
    const del = await handleAdmin(req("/admin/api/projects/acme", { method: "DELETE", headers: h }), e);
    expect(del.status).toBe(200);
  });
  // A project is stored from a list of named fields, so a field the panel does not send never
  // reaches storage, whatever its value.
  it("stores only the project's named fields, on create and on update", async () => {
    const kv = fakeKV(); const e = env(kv); const h = await auth(e);
    const base = { name: "Acme", teamId: "tA", origins: ["https://acme.com"], mode: "on" };
    const extra = { unknownField: 1, other: "javascript:alert(1)" };
    const create = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", ...base, ...extra }) }), e);
    expect(create.status, "control: the create was accepted").toBe(200);
    const created = JSON.parse((await kv.get("project:acme"))!) as Record<string, unknown>;
    expect(created.name, "control: the record was stored").toBe("Acme");
    expect(Object.keys(created)).not.toEqual(expect.arrayContaining(["unknownField"]));
    expect(Object.keys(created)).not.toEqual(expect.arrayContaining(["other"]));
    const upd = await handleAdmin(req("/admin/api/projects/acme", { method: "PUT", headers: h, body: JSON.stringify({ ...base, name: "Acme Inc", ...extra }) }), e);
    expect(upd.status, "control: the update was accepted").toBe(200);
    const updated = JSON.parse((await kv.get("project:acme"))!) as Record<string, unknown>;
    expect(updated.name, "control: the update was stored").toBe("Acme Inc");
    expect(Object.keys(updated).filter((k) => k in extra)).toEqual([]);
  });
  // One id rule: whatever POST accepts, PUT and DELETE must route, so the longest id
  // (40 characters) created by POST is also reachable by both. The route keeps no copy of its own.
  it("a 40-character id created by POST is reachable by PUT and DELETE", async () => {
    const e = env(); const h = await auth(e);
    const id = "a".repeat(39) + "1";
    const cfg = { name: "Long", teamId: "tA", origins: ["https://acme.com"], mode: "on" };
    expect((await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id, ...cfg }) }), e)).status, "control: created").toBe(200);
    expect((await handleAdmin(req(`/admin/api/projects/${id}`, { method: "PUT", headers: h, body: JSON.stringify(cfg) }), e)).status).toBe(200);
    expect((await handleAdmin(req(`/admin/api/projects/${id}`, { method: "DELETE", headers: h }), e)).status).toBe(200);
    const list = (await (await handleAdmin(req("/admin/api/projects", { headers: h }), e)).json()) as { projects: { id: string }[] };
    expect(list.projects.map((p) => p.id), "it is gone").not.toContain(id);
  });
  it("a 41-character or uppercase id in the path is not routed to PUT or DELETE", async () => {
    const e = env(); const h = await auth(e);
    const cfg = { name: "X", teamId: "tA", origins: ["https://acme.com"], mode: "on" };
    const seen: number[] = [];
    for (const id of ["a".repeat(41), "Acme"]) {
      for (const method of ["PUT", "DELETE"]) {
        const r = await handleAdmin(req(`/admin/api/projects/${id}`, { method, headers: h, ...(method === "PUT" ? { body: JSON.stringify(cfg) } : {}) }), e);
        seen.push(r.status);
      }
    }
    expect(seen).toEqual([404, 404, 404, 404]);
    const list = (await (await handleAdmin(req("/admin/api/projects", { headers: h }), e)).json()) as { projects: { id: string }[] };
    expect(list.projects.map((p) => p.id), "control: the list answers, and nothing was written").not.toContain("a".repeat(41));
  });
  // The validation half: reject the shape at the point of STORAGE, so a traversal never becomes a
  // stored config in the first place. The encoding at the call site is the second layer, for a
  // config already in storage that never passed this check.
  it("rejects a github owner or repo that is not a plain name", async () => {
    const e = env(); const h = await auth(e);
    const bad = ["x/../..", "..", ".", "a b", "owner/repo", "-leading-dash", ""];
    for (const owner of bad) {
      const res = await handleAdmin(
        req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gh", name: "G", teamId: "tA", origins: ["https://acme.com"], mode: "on", destination: { kind: "github", owner, repo: "web" } }) }),
        e,
      );
      expect(res.status, `owner ${JSON.stringify(owner)} was accepted`).toBe(400);
    }
    // And the same field on the other side of the pair, so the check cannot be half-applied.
    const badRepo = await handleAdmin(
      req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gh", name: "G", teamId: "tA", origins: ["https://acme.com"], mode: "on", destination: { kind: "github", owner: "acme", repo: "x/../.." } }) }),
      e,
    );
    expect(badRepo.status).toBe(400);
  });

  it("accepts the owner and repo shapes GitHub actually issues", async () => {
    const e = env(); const h = await auth(e);
    // Created and deleted one at a time: every case uses the id `gh`, and a second POST of a taken id
    // answers 409 for a reason that has nothing to do with the names under test.
    for (const [owner, repo] of [["acme", "web"], ["acme-co", "web.app_1"], ["a", "b"], ["A0", "x-y.z_1"]]) {
      const res = await handleAdmin(
        req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gh", name: "G", teamId: "tA", origins: ["https://acme.com"], mode: "on", destination: { kind: "github", owner, repo } }) }),
        e,
      );
      expect(res.status, `${owner}/${repo} was rejected`).toBe(200);
      await handleAdmin(req("/admin/api/projects/gh", { method: "DELETE", headers: h }), e);
    }
  });

  it("rejects an invalid project (bad mode / no origins-as-array)", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "x", teamId: "t", origins: "nope", mode: "wat" }) }), e);
    expect(res.status).toBe(400);
  });
  it("rejects a gitlab destination whose host is an SSRF target or not a bare hostname", async () => {
    const e = env(); const h = await auth(e);
    for (const host of ["169.254.169.254", "127.0.0.1", "10.0.0.5", "localhost", "attacker.tld:8080/x#", "http://evil.com", "evil.com/../x"]) {
      const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gl", origins: ["https://x.com"], destination: { kind: "gitlab", projectId: "1", host } }) }), e);
      expect(res.status, host).toBe(400);
    }
    // A bare hostname is not sufficient on its own. It has to be allow-listed,
    // because no pattern over NAMES distinguishes a GitLab the operator runs from a domain an
    // attacker owns and points somewhere private. Rejected here, accepted below once named.
    const unlisted = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gl2", origins: ["https://x.com"], destination: { kind: "gitlab", projectId: "1", host: "gitlab.example.com" } }) }), e);
    expect(unlisted.status, "an un-allow-listed host was accepted at the point of storage").toBe(400);

    const allowed = { ...e, GITLAB_ALLOWED_HOSTS: "gitlab.example.com" } as unknown as Env;
    const h2 = await auth(allowed);
    const ok = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h2, body: JSON.stringify({ id: "gl2", origins: ["https://x.com"], destination: { kind: "gitlab", projectId: "1", host: "gitlab.example.com" } }) }), allowed);
    expect(ok.status).toBe(200);

    // gitlab.com needs no configuration, which is what keeps the common case unchanged.
    const dotcom = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gl3", origins: ["https://x.com"], destination: { kind: "gitlab", projectId: "1", host: "gitlab.com" } }) }), e);
    expect(dotcom.status).toBe(200);
  });
  it("rate limits the setup endpoint when the limiter rejects", async () => {
    const e = { ...env(), LOGIN_LIMITER: { limit: async () => ({ success: false }) } } as unknown as Env;
    const res = await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
    expect(res.status).toBe(429);
  });
  it("caps and validates the origins array", async () => {
    const e = env(); const h = await auth(e);
    const tooMany = Array.from({ length: 51 }, (_, i) => `https://h${i}.com`);
    expect((await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "o1", origins: tooMany, teamId: "t", mode: "on" }) }), e)).status).toBe(400);
    for (const bad of ["not-a-url", "https://acme.com/path", "ftp://acme.com", "https://acme.com/"]) {
      const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "o2", origins: [bad], teamId: "t", mode: "on" }) }), e);
      expect(res.status, bad).toBe(400);
    }
    expect((await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "o3", origins: ["https://acme.com", "http://localhost:3000"], teamId: "t", mode: "on" }) }), e)).status).toBe(200);
  });
  it("reports integration status and sets the Linear token (masked)", async () => {
    const e = env(); const h = await auth(e);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 })));
    // LINEAR_TOKEN is set, so `default` is the env key; a token PUT to it stores one that shadows it.
    await handleAdmin(req("/admin/api/integrations/linear/default", { method: "PUT", headers: h, body: JSON.stringify({ token: "lin_secrettoken" }) }), e);
    vi.unstubAllGlobals();
    const res = await handleAdmin(req("/admin/api/integrations", { headers: h }), e);
    const body = (await res.json()) as { linear: { connections: unknown[] } };
    expect(body.linear).toEqual({ connections: [{ id: "default", kind: "key", last4: "oken", addedAt: expect.any(Number), viewer: "Op", envFallback: true, projects: ["demo"] }] });
    expect(JSON.stringify(body)).not.toContain("lin_secrettoken");
  });
  it("tests the Linear connection using the stored token", async () => {
    const e = env(); const h = await auth(e);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 })));
    await handleAdmin(req("/admin/api/integrations/linear/default", { method: "PUT", headers: h, body: JSON.stringify({ token: "lin_x" }) }), e);
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await handleAdmin(req("/admin/api/integrations/linear/default/test", { method: "POST", headers: h }), e);
    expect(await res.json()).toEqual({ ok: true, viewer: "Op" });
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers, "the stored key, not the env one").toMatchObject({ Authorization: "lin_x" });
    vi.unstubAllGlobals();
  });
  it("imports env config into KV", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/import-env", { method: "POST", headers: h }), e);
    expect(await res.json()).toEqual({ ok: true, projects: 1, token: true });
  });
  it("stores accessKey and keyParam on a project", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", teamId: "tA", origins: ["https://acme.com"], accessKey: "0123456789abcdef01", keyParam: "burnside" }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; accessKey?: string; keyParam?: string }[] };
    const acme = body.projects.find((p) => p.id === "acme")!;
    expect(acme.accessKey).toBe("0123456789abcdef01");
    expect(acme.keyParam).toBe("burnside");
  });
  it("rejects an access key shorter than 16 chars (400)", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "x", teamId: "t", origins: ["https://x.com"], accessKey: "tooshort" }) }), e);
    expect(res.status).toBe(400);
  });
  it("accepts an access key of exactly 16 chars", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "b16", teamId: "t", origins: ["https://x.com"], accessKey: "0123456789abcdef" }) }), e);
    expect(res.status).toBe(200);
  });
  it("rejects an access key of 15 chars", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "b15", teamId: "t", origins: ["https://x.com"], accessKey: "0123456789abcde" }) }), e);
    expect(res.status).toBe(400);
  });
  it("rejects a non-string accessKey", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "bn", teamId: "t", origins: ["https://x.com"], accessKey: 12345678901234567 }) }), e);
    expect(res.status).toBe(400);
  });
  it("omits an empty-string accessKey rather than storing it", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "be", teamId: "t", origins: ["https://x.com"], accessKey: "" }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; accessKey?: string }[] };
    const be = body.projects.find((p) => p.id === "be")!;
    expect(be.accessKey).toBeUndefined();
  });
  it("rejects a malformed keyParam (400)", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "x", teamId: "t", origins: ["https://x.com"], keyParam: "bad param!" }) }), e);
    expect(res.status).toBe(400);
  });
  // Key mode needs its key: without one it shows the widget to nobody.
  it("refuses mode 'key' with no access key (400)", async () => {
    const e = env(); const h = await auth(e);
    for (const accessKey of [undefined, ""]) {
      const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "km", teamId: "t", origins: ["https://x.com"], mode: "key", accessKey }) }), e);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "access key required" });
    }
  });
  it("accepts mode 'key' on a project", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "km", teamId: "t", origins: ["https://x.com"], mode: "key", accessKey: "k".repeat(16) }) }), e);
    expect(res.status).toBe(200);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; mode?: string }[] };
    expect(body.projects.find((p) => p.id === "km")!.mode).toBe("key");
  });
  it("rejects a project id outside [a-z0-9-] (400)", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "Bad_ID!", teamId: "t", origins: ["https://x.com"] }) }), e);
    expect(res.status).toBe(400);
  });
  it("stores tags, slugifying ids from name, dropping empty names and duplicate ids", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "tg", teamId: "t", origins: ["https://x.com"], tags: [{ name: "Bug" }, { name: "Checkout Flow" }, { name: "" }] }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; tags?: { id: string; name: string }[] }[] };
    const tg = body.projects.find((p) => p.id === "tg")!;
    expect(tg.tags).toEqual([{ id: "bug", name: "Bug" }, { id: "checkout-flow", name: "Checkout Flow" }]);
  });
  it("drops a tag whose slugified id duplicates an earlier one", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "tgdup", teamId: "t", origins: ["https://x.com"], tags: [{ name: "Bug" }, { id: "bug", name: "Duplicate" }] }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; tags?: { id: string; name: string }[] }[] };
    const tg = body.projects.find((p) => p.id === "tgdup")!;
    expect(tg.tags).toEqual([{ id: "bug", name: "Bug" }]);
  });
  it("caps tag name length (50 chars) and vocabulary size (50 tags)", async () => {
    const e = env(); const h = await auth(e);
    const longName = "x".repeat(80);
    const many = Array.from({ length: 60 }, (_, i) => ({ name: `tag-${i}` }));
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "caps", teamId: "t", origins: ["https://x.com"], tags: [{ name: longName }, ...many] }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; tags?: { id: string; name: string }[] }[] };
    const tg = body.projects.find((p) => p.id === "caps")!;
    expect(tg.tags!.length).toBe(50); // vocabulary capped at 50
    expect(tg.tags![0]!.name.length).toBe(50); // name truncated to 50
  });
  it("keeps a stored destination token across a blank save as a connection, and never echoes it", async () => {
    const e = env(); const h = await auth(e);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ login: "octo" }), { status: 200 })));
    // Unconverted: a project saved with its own destination token rather than a connection.
    await writeProject(e, "ght", { teamId: "", origins: ["https://x.com"], destination: { kind: "github", owner: "acme", repo: "web", token: "ghp_secret" } }, DEFAULT_TENANT);
    // Edit an unrelated field (origins) with a blank token: the key must not be lost.
    await handleAdmin(req("/admin/api/projects/ght", { method: "PUT", headers: h, body: JSON.stringify({ id: "ght", origins: ["https://x.com", "https://y.com"], destination: { kind: "github", owner: "acme", repo: "web" } }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const raw = await list.text();
    expect(raw).not.toContain("ghp_secret"); // the full token is never serialized to the browser
    const body = JSON.parse(raw) as { projects: { id: string; destination?: { token?: string; hasToken?: boolean; connection?: string } }[] };
    const dest = body.projects.find((p) => p.id === "ght")!.destination!;
    expect(dest.token).toBeUndefined();
    expect(dest.hasToken).toBeUndefined(); // converted: the key now lives in a connection
    expect(dest.connection).toBeTruthy();
    expect(await getConnectionToken(e, "github", dest.connection, DEFAULT_TENANT)).toBe("ghp_secret");
  });
  it("trims whitespace around the github owner/repo", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "ghtrim", origins: ["https://x.com"], destination: { kind: "github", owner: " acme ", repo: " web " } }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; destination?: { owner?: string; repo?: string } }[] };
    const gh = body.projects.find((p) => p.id === "ghtrim")!;
    expect(gh.destination!.owner).toBe("acme");
    expect(gh.destination!.repo).toBe("web");
  });
  it("stores a github destination without a top-level teamId", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "gh", origins: ["https://x.com"], destination: { kind: "github", owner: "acme", repo: "web", labels: ["bug"] } }) }), e);
    expect(res.status).toBe(200);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; destination?: { kind: string; owner?: string } }[] };
    expect(body.projects.find((p) => p.id === "gh")!.destination).toMatchObject({ kind: "github", owner: "acme", repo: "web" });
  });
  it("rejects a github destination missing owner/repo (400)", async () => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "bad", origins: ["https://x.com"], destination: { kind: "github", owner: "acme" } }) }), e);
    expect(res.status).toBe(400);
  });
  it("stores and masks a github instance token", async () => {
    const e = env(); const h = await auth(e);
    // A GitHub that didn't answer: the key is saved unchecked (a 401 is refused outright).
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 503 })));
    await handleAdmin(req("/admin/api/integrations/github", { method: "POST", headers: h, body: JSON.stringify({ token: "ghp_test1234" }) }), e);
    vi.unstubAllGlobals();
    const res = await handleAdmin(req("/admin/api/integrations", { headers: h }), e);
    const body = (await res.json()) as { github?: { connections: unknown[] } };
    expect(body.github).toEqual({ connections: [{ id: "default", kind: "key", name: "GitHub ····1234", last4: "1234", addedAt: expect.any(Number), projects: [] }] });
  });

  /**
   * The consent switch is stored per project and its only consumer is the panel building the embed
   * snippet, so the round trip through the API is the whole mechanism.
   *
   * Without this, deleting the field from parseProject would leave every panel test green, because
   * they all drive the editor against a stubbed fetch and never touch the store: the seam between a
   * UI that is right and a server that never learned.
   */
  it("stores requireConsent and gives it back", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", teamId: "tA", origins: ["https://acme.com"], requireConsent: true }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; requireConsent?: boolean }[] };
    expect(body.projects.find((p) => p.id === "acme")?.requireConsent,
      "the setting never reached the store, so the panel would show an unticked box").toBe(true);
  });

  it("does not set it for a project that did not ask", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "plain", teamId: "tA", origins: ["https://a.com"] }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; requireConsent?: boolean }[] };
    expect(body.projects.find((p) => p.id === "plain")?.requireConsent).toBeUndefined();
  });

  // A save is a full replace server-side, so an operator unticking the box has to actually clear
  // it. A truthy-but-not-true value must not sneak it back on either.
  it("clears it when the project is saved without it", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", teamId: "tA", origins: ["https://acme.com"], requireConsent: true }) }), e);
    await handleAdmin(req("/admin/api/projects/acme", { method: "PUT", headers: h, body: JSON.stringify({ teamId: "tA", origins: ["https://acme.com"] }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; requireConsent?: boolean }[] };
    expect(body.projects.find((p) => p.id === "acme")?.requireConsent,
      "unticking the box did not turn it off").toBeUndefined();
  });

  it("ignores a value that is not exactly true", async () => {
    const e = env(); const h = await auth(e);
    await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", teamId: "tA", origins: ["https://acme.com"], requireConsent: "yes" }) }), e);
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const body = (await list.json()) as { projects: { id: string; requireConsent?: unknown }[] };
    expect(body.projects.find((p) => p.id === "acme")?.requireConsent).toBeUndefined();
  });

  // Same storage pattern as requireConsent: only a literal true is stored.
  describe("hideBadge storage", () => {
    const stored = async (extra: Record<string, unknown>) => {
      // Each call is a fresh store under the same tenant: the project list cache must not carry over.
      invalidateConfigCache();
      const e = env(); const h = await auth(e);
      await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "acme", teamId: "tA", origins: ["https://acme.com"], ...extra }) }), e);
      const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
      const p = ((await list.json()) as { projects: Record<string, unknown>[] }).projects.find((x) => x.id === "acme");
      expect(p, "control: the project was stored").toBeDefined();
      return p!;
    };
    it("stores hideBadge only when true", async () => {
      expect((await stored({ hideBadge: true })).hideBadge).toBe(true);
      expect("hideBadge" in (await stored({ hideBadge: false }))).toBe(false);
      expect("hideBadge" in (await stored({}))).toBe(false);
      expect("hideBadge" in (await stored({ hideBadge: "yes" }))).toBe(false);
    });
  });
});

// redactParams (the operator's own parameter names to scrub from issues) and the flat labelIds are
// not on the dashboard's form, so a parseProject that didn't carry them would drop them on the
// first save from the dashboard, with nothing to say so: reports would then carry values the
// operator had asked to redact.
describe("saving a project keeps what the dashboard does not edit", () => {
  const listed = async (e: Env, h: Record<string, string>, id: string) => {
    const body = (await (await handleAdmin(req("/admin/api/projects", { headers: h }), e)).json()) as { projects: (Record<string, unknown> & { id: string })[] };
    return body.projects.find((p) => p.id === id)!;
  };
  const stored = async (e: Env, h: Record<string, string>) => {
    await writeProject(e, "acme", { teamId: "tA", origins: ["https://acme.com"], redactParams: ["tenant", "cust_id"], labelIds: ["lbl-1"] }, DEFAULT_TENANT);
    invalidateConfigCache();
    expect((await listed(e, h, "acme")).redactParams, "control: stored before the save").toEqual(["tenant", "cust_id"]);
  };
  // What the dashboard sends: its own fields, nothing else.
  const dashboardSave = { name: "Acme", teamId: "tA", origins: ["https://acme.com"], mode: "on" };

  it("keeps redactParams and labelIds through a dashboard save that does not mention them", async () => {
    const e = env(); const h = await auth(e);
    await stored(e, h);
    const r = await handleAdmin(req("/admin/api/projects/acme", { method: "PUT", headers: h, body: JSON.stringify(dashboardSave) }), e);
    expect(r.status).toBe(200);
    invalidateConfigCache();
    const p = await listed(e, h, "acme");
    expect(p.redactParams).toEqual(["tenant", "cust_id"]);
    expect(p.labelIds).toEqual(["lbl-1"]);
  });

  it("stores redactParams a save does send, and an empty list clears them", async () => {
    const e = env(); const h = await auth(e);
    await stored(e, h);
    await handleAdmin(req("/admin/api/projects/acme", { method: "PUT", headers: h, body: JSON.stringify({ ...dashboardSave, redactParams: ["session"] }) }), e);
    invalidateConfigCache();
    expect((await listed(e, h, "acme")).redactParams).toEqual(["session"]);
    await handleAdmin(req("/admin/api/projects/acme", { method: "PUT", headers: h, body: JSON.stringify({ ...dashboardSave, redactParams: [] }) }), e);
    invalidateConfigCache();
    expect((await listed(e, h, "acme")).redactParams).toBeUndefined();
  });

  it("refuses redactParams that are not a list of short parameter names", async () => {
    const e = env(); const h = await auth(e);
    for (const bad of ["tenant", [1], [""], ["has space"], ["x".repeat(65)], Array.from({ length: 51 }, (_, i) => `p${i}`)]) {
      const r = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "bad", ...dashboardSave, redactParams: bad }) }), e);
      expect(r.status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
  });

  it("creates a project with redactParams when they are sent", async () => {
    const e = env(); const h = await auth(e);
    const r = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ id: "fresh", ...dashboardSave, redactParams: ["tenant"] }) }), e);
    expect(r.status).toBe(200);
    invalidateConfigCache();
    expect((await listed(e, h, "fresh")).redactParams).toEqual(["tenant"]);
  });
});


// POST is not an upsert: a new project whose id matches an existing one must not replace it.
describe("creating a project", () => {
  it("refuses an id that's taken, and leaves the existing project as it was", async () => {
    const e = env(); const h = await auth(e);
    const post = (body: Record<string, unknown>) => handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify(body) }), e);
    expect((await post({ id: "acme", name: "Acme", teamId: "tA", origins: ["https://acme.com"] })).status).toBe(200);
    const again = await post({ id: "acme", name: "Other", teamId: "tB", origins: ["https://other.com"] });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("project id taken");
    invalidateConfigCache();
    const list = (await (await handleAdmin(req("/admin/api/projects", { headers: h }), e)).json()) as { projects: { id: string; name?: string; origins?: string[] }[] };
    const acme = list.projects.find((p) => p.id === "acme")!;
    expect(acme.name).toBe("Acme");
    expect(acme.origins).toEqual(["https://acme.com"]);
  });
});

// Every field has a ceiling: an unbounded name or tag color would be stored, cached per isolate
// beside other tenants' records, and the color served to every visitor.
describe("project saves are bounded", () => {
  const base = { id: "cap", teamId: "t", origins: ["https://x.com"] };
  const post = async (extra: object) => {
    const e = env(); const h = await auth(e);
    const res = await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify({ ...base, ...extra }) }), e);
    return { e, h, res };
  };

  it("refuses a name over 100 characters, and a control at 100 is kept", async () => {
    expect((await post({ name: "n".repeat(101) })).res.status).toBe(400);
    expect((await post({ name: "n".repeat(100) })).res.status).toBe(200);
  });

  it("keeps a tag color only when it is a six-digit hex", async () => {
    const { e, h } = await post({ tags: [{ name: "Bug", color: "#d33d33" }, { name: "Huge", color: "#" + "a".repeat(5000) }, { name: "Css", color: "red;background:url(x)" }] });
    const list = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
    const tags = ((await list.json()) as { projects: { id: string; tags?: { name: string; color?: string }[] }[] }).projects.find((p) => p.id === "cap")!.tags!;
    expect(tags.map((t) => [t.name, t.color])).toEqual([["Bug", "#d33d33"], ["Huge", undefined], ["Css", undefined]]);
  });

  it("refuses an oversized destination field, label list or body", async () => {
    expect((await post({ teamId: undefined, destination: { kind: "linear", teamId: "t".repeat(201) } })).res.status).toBe(400);
    expect((await post({ teamId: undefined, destination: { kind: "github", owner: "o", repo: "r", labels: Array(51).fill("x") } })).res.status).toBe(400);
    expect((await post({ teamId: undefined, destination: { kind: "github", owner: "o", repo: "r", labels: ["x".repeat(101)] } })).res.status).toBe(400);
    expect((await post({ teamId: undefined, destination: { kind: "github", owner: "o", repo: "r", labels: ["bug"] } })).res.status, "control").toBe(200);
    expect((await post({ padding: "p".repeat(70 * 1024) })).res.status, "a body past 64 KB is not read").toBe(400);
  });
});
