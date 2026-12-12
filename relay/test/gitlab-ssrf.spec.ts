import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isAllowedGitlabHost, submitToGitlab } from "../src/destinations/gitlab";
import type { Env, Meta, ProjectConfig } from "../src/types";
import { mintTenantId } from "../src/storage";

// The GitLab host check is an ALLOWLIST. A denylist of localhost and private IPv4 literals lets
// everything else through and does not resolve names, so `gitlab.corp.internal` passes, and so
// does any public hostname whose A record points somewhere private -- which is a thing an attacker
// controls entirely, for free, on a domain they own.
//
// The host is interpolated straight into the API base URL and fetched with PRIVATE-TOKEN attached.
//
// Both fetches also refuse redirects: with the default `redirect: "follow"`, even a
// legitimate-looking host could 302 the token and the uploaded screenshot anywhere it liked. A
// destination allowlist does not help if the destination is free to forward.

const ALLOWED_ENV = (hosts?: string): Env =>
  ({ PROJECT_MAP: {}, LINEAR_TOKEN: "", ...(hosts ? { GITLAB_ALLOWED_HOSTS: hosts } : {}) } as unknown as Env);

describe("which GitLab hosts are reachable at all", () => {
  it("allows gitlab.com with no configuration", () => {
    expect(isAllowedGitlabHost("gitlab.com", undefined)).toBe(true);
  });

  // A denylist's hole, and the reason this is an allowlist: no amount of pattern-matching on
  // a NAME tells you where it resolves.
  it("refuses an internal-looking name that a denylist would pass", () => {
    expect(isAllowedGitlabHost("gitlab.corp.internal", undefined)).toBe(false);
  });

  // The sharper version: a name an attacker owns, resolving wherever they choose. Nothing about
  // the string is suspicious, which is the point.
  it("refuses an ordinary public hostname nobody configured", () => {
    expect(isAllowedGitlabHost("gitlab.attacker.example", undefined)).toBe(false);
  });

  it("allows a host the operator configured", () => {
    expect(isAllowedGitlabHost("gitlab.acme.com", "gitlab.acme.com")).toBe(true);
  });

  it("allows several, comma separated, ignoring spacing", () => {
    const list = "gitlab.acme.com, git.acme.co.uk ,gitlab.example";
    for (const h of ["gitlab.acme.com", "git.acme.co.uk", "gitlab.example"]) {
      expect(isAllowedGitlabHost(h, list), h).toBe(true);
    }
  });

  it("still allows gitlab.com once the operator has configured others", () => {
    expect(isAllowedGitlabHost("gitlab.com", "gitlab.acme.com")).toBe(true);
  });

  it("matches the host exactly, not as a suffix", () => {
    expect(isAllowedGitlabHost("evil-gitlab.com", "gitlab.com")).toBe(false);
    expect(isAllowedGitlabHost("gitlab.com.attacker.example", "gitlab.com")).toBe(false);
  });

  it("compares case-insensitively, since hostnames are", () => {
    expect(isAllowedGitlabHost("GitLab.Acme.COM", "gitlab.acme.com")).toBe(true);
  });

  // Checked behind the allowlist as well: an operator who allow-lists an IP
  // literal should still not be able to point us at loopback or a metadata service.
  it.each(["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "172.16.0.1", "0.0.0.0", "localhost"])(
    "refuses %s even when it is on the allowlist", (host) => {
      expect(isAllowedGitlabHost(host, host)).toBe(false);
    });

  it("refuses anything that is not a bare host, however it is dressed up", () => {
    for (const h of ["https://gitlab.com", "gitlab.com/path", "user@gitlab.com", "gitlab.com?a=b", "gitlab.com#x", "[::1]"]) {
      expect(isAllowedGitlabHost(h, h), h).toBe(false);
    }
  });
});

describe("what the destination is allowed to do with the token", () => {
  const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
  const project: ProjectConfig = { teamId: "", origins: [] };
  const dest = { kind: "gitlab" as const, projectId: "42", token: "glpat-x" };
  const input = (env: Env, screenshot: Blob | null = null) =>
    ({ env, project, meta, screenshot, ua: null, relayOrigin: "https://r.example.com", tenantId: mintTenantId("default") });

  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ web_url: "https://gitlab.com/a/b/-/issues/1", url: "/u/x.jpg" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("refuses to fetch a host that is not allow-listed", async () => {
    await expect(submitToGitlab(input(ALLOWED_ENV()), { ...dest, host: "gitlab.corp.internal" })).rejects.toThrow();
    expect(fetchMock, "a request went out to a host we had already decided was not reachable").not.toHaveBeenCalled();
  });

  it("reaches an allow-listed host", async () => {
    await submitToGitlab(input(ALLOWED_ENV("gitlab.acme.com")), { ...dest, host: "gitlab.acme.com" });
    expect(String(fetchMock.mock.calls[0]![0])).toContain("gitlab.acme.com");
  });

  // An allowlist is a statement about where the FIRST request goes. Following a redirect hands
  // the same PRIVATE-TOKEN, and the uploaded screenshot, to a host nobody allow-listed.
  it("does not follow redirects on either call", async () => {
    await submitToGitlab(input(ALLOWED_ENV(), new Blob(["x"], { type: "image/jpeg" })), dest).catch(() => {});
    expect(fetchMock.mock.calls.length, "the upload path was not reached, so this checks only half of it").toBeGreaterThan(1);
    for (const [url, init] of fetchMock.mock.calls as [string, RequestInit | undefined][]) {
      expect(init?.redirect, `${url} would follow a redirect carrying PRIVATE-TOKEN`).toBe("manual");
    }
  });

  it("treats a 3xx as a failure rather than a success it cannot see", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://attacker.example/" } }));
    await expect(submitToGitlab(input(ALLOWED_ENV()), dest)).rejects.toThrow();
  });
});
