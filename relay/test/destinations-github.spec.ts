import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { getDestination } from "../src/destinations";
import { invalidateConfigCache } from "../src/config-store";
import { fakeKV } from "./helpers/fakeKV";
import { PermanentError } from "../src/destinations/outcome";
import type { Env, ProjectConfig, Meta } from "../src/types";

const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
const project = (over: Partial<ProjectConfig> = {}): ProjectConfig => ({ teamId: "", origins: [], destination: { kind: "github", owner: "acme", repo: "web", labels: ["bug"], assignees: ["copilot"] }, ...over });
const ua = "Mozilla/5.0 Chrome/126";
const okIssue = () => new Response(JSON.stringify({ html_url: "https://github.com/acme/web/issues/7" }), { status: 201, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { invalidateConfigCache(); fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

function env(over: Record<string, unknown> = {}): Env {
  return { PROJECT_MAP: {}, LINEAR_TOKEN: "", CONFIG: fakeKV({ "integration:github": JSON.stringify({ token: "ghp_inst" }) }), ...over } as unknown as Env;
}

describe("github destination", () => {
  it("creates an issue with title/body/labels/assignees and returns html_url", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const url = await getDestination(project()).submit({ env: env(), project: project(), meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    expect(url).toBe("https://github.com/acme/web/issues/7");
    const [reqUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(reqUrl).toBe("https://api.github.com/repos/acme/web/issues");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer ghp_inst");
    const sent = JSON.parse(init.body as string);
    expect(sent.title).toBe("bug");
    expect(sent.labels).toEqual(["bug"]);
    expect(sent.assignees).toEqual(["copilot"]);
  });
  it("prefers a per-project token over the instance token", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const p = project({ destination: { kind: "github", owner: "acme", repo: "web", token: "ghp_proj" } });
    await getDestination(p).submit({ env: env(), project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).toMatchObject({ Authorization: "Bearer ghp_proj" });
  });
  it("embeds an R2-hosted screenshot when a bucket is bound", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const r2 = { put: vi.fn(async () => {}), get: vi.fn() };
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    await getDestination(project()).submit({ env: env({ SHOTS: r2 }), project: project(), meta, screenshot: blob, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(sent.body).toContain("https://r.example.com/api/shot/");
    expect(r2.put).toHaveBeenCalledOnce();
  });
  it("degrades to a screenshot-unavailable note when no R2 is bound", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    await getDestination(project()).submit({ env: env(), project: project(), meta, screenshot: blob, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(sent.body).toContain("_Screenshot unavailable._");
    expect(sent.body).not.toContain("/api/shot/");
  });
  // The blob is written before the issue exists, so a failed create leaves an object nothing
  // references: it takes up storage, and no issue links to it for anyone to find or remove it.
  describe("an issue that was never created", () => {
    const JPEG = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
    const r2 = () => {
      const map = new Map<string, unknown>();
      return { map, async put(k: string, v: unknown) { map.set(k, v); }, async get(k: string) { return map.get(k) ?? null; }, async delete(k: string) { map.delete(k); } };
    };

    it("reclaims the screenshot when GitHub refuses the issue", async () => {
      const bucket = r2();
      fetchMock.mockResolvedValueOnce(new Response("no", { status: 422 }));
      await expect(getDestination(project()).submit({ env: env({ SHOTS: bucket }), project: project(), meta, screenshot: JPEG(), ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }))
        .rejects.toThrow();
      expect(bucket.map.size, "the object outlived the issue that never existed").toBe(0);
    });

    // Reclaiming is a courtesy; reporting what actually went wrong is not. A bucket that refuses
    // the delete must not turn "GitHub refused your issue" into a storage error nobody can act on.
    it("still reports the upstream failure when the reclaim itself fails", async () => {
      const bucket = { ...r2(), async delete() { throw new Error("R2 unavailable"); } };
      fetchMock.mockResolvedValueOnce(new Response("no", { status: 422 }));
      await expect(getDestination(project()).submit({ env: env({ SHOTS: bucket }), project: project(), meta, screenshot: JPEG(), ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }))
        .rejects.toThrow(/GitHub issue create failed: 422/);
    });

    // Attributable to the failure: the same request that succeeds must KEEP the object, or the
    // issue it was just embedded in points at nothing.
    it("keeps it when the issue is created", async () => {
      const bucket = r2();
      fetchMock.mockResolvedValueOnce(okIssue());
      await getDestination(project()).submit({ env: env({ SHOTS: bucket }), project: project(), meta, screenshot: JPEG(), ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
      expect(bucket.map.size).toBe(1);
    });

    // The case a delete-on-any-failure rule gets wrong. A thrown fetch is a timeout or a dropped
    // connection: GitHub may well have created the issue, and its body already links this object.
    // Deleting on any throw would break the image in a real issue to reclaim a few hundred KB.
    it("keeps it when the request failed without an answer", async () => {
      const bucket = r2();
      fetchMock.mockRejectedValueOnce(new Error("network"));
      await expect(getDestination(project()).submit({ env: env({ SHOTS: bucket }), project: project(), meta, screenshot: JPEG(), ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }))
        .rejects.toThrow();
      expect(bucket.map.size, "an ambiguous failure must not delete something an issue may reference").toBe(1);
    });

    // Same reasoning: 2xx means created, whatever the body looked like.
    it("keeps it when a 2xx came back with no url in it", async () => {
      const bucket = r2();
      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 201, headers: { "content-type": "application/json" } }));
      await expect(getDestination(project()).submit({ env: env({ SHOTS: bucket }), project: project(), meta, screenshot: JPEG(), ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }))
        .rejects.toThrow();
      expect(bucket.map.size).toBe(1);
    });
  });

  it("throws when no token is configured", async () => {
    const noTokEnv = { PROJECT_MAP: {}, LINEAR_TOKEN: "", CONFIG: fakeKV() } as unknown as Env;
    await expect(getDestination(project()).submit({ env: noTokEnv, project: project(), meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT })).rejects.toThrow("no GitHub key is connected");
  });
  describe("connections", () => {
    const two = () => env({ CONFIG: fakeKV({ "integration:github": JSON.stringify({ token: "ghp_one" }), "integration:github:abcdefghij": JSON.stringify({ token: "ghp_two" }) }) });
    const submit = (e: Env, p: ProjectConfig) => getDestination(p).submit({ env: e, project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    it("files through the named connection", async () => {
      fetchMock.mockResolvedValueOnce(okIssue());
      const p = project({ destination: { kind: "github", owner: "acme", repo: "web", connection: "abcdefghij" } });
      await submit(two(), p);
      expect(((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>)["Authorization"]).toBe("Bearer ghp_two");
    });
    it("missing connection never falls back", async () => {
      const p = project({ destination: { kind: "github", owner: "acme", repo: "web", connection: "zzzzzzzzzz" } });
      const err = await submit(two(), p).catch((e) => e);
      expect(err).toBeInstanceOf(PermanentError);
      expect(err.message).toBe("the connection this project uses was removed");
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it("own token still wins", async () => {
      fetchMock.mockResolvedValueOnce(okIssue());
      const p = project({ destination: { kind: "github", owner: "acme", repo: "web", token: "ghp_own", connection: "abcdefghij" } });
      await submit(two(), p);
      expect(((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>)["Authorization"]).toBe("Bearer ghp_own");
    });
  });
  it("merges the selected tag's name with the static labels", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const p = { teamId: "", origins: [], destination: { kind: "github", owner: "acme", repo: "web", labels: ["triage"] }, tags: [{ id: "bug", name: "Bug" }] } as ProjectConfig;
    await getDestination(p).submit({ env: env(), project: p, meta: { ...meta, tags: ["bug"] }, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(sent.labels).toEqual(["triage", "Bug"]);
  });
  // The error carries the status, not the platform's response body. That body is free text from a
  // third party, and this error is logged. The status is ours to report and still says what
  // happened; the upstream's own explanation is the cost, and it is a real one.
  it("reports the status on a non-2xx issue create, without the platform's response body", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Validation Failed: repo not found", { status: 422 }));
    const err = await getDestination(project()).submit({ env: env(), project: project(), meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }).catch((e: Error) => e);
    expect(String(err)).toMatch(/issue create failed: 422$/);
    expect(String(err), "the platform's response body reached the error").not.toContain("repo not found");
  });
  it("marks the screenshot as upload-failed when R2 put throws", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const r2 = { put: vi.fn(async () => { throw new Error("r2 down"); }), get: vi.fn() };
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    await getDestination(project()).submit({ env: env({ SHOTS: r2 }), project: project(), meta, screenshot: blob, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(sent.body).toContain("_Screenshot upload failed._");
    expect(sent.body).not.toContain("_Screenshot unavailable._");
  });
});

// owner and repo are interpolated into the api.github.com path this call presents the stored PAT
// to, so a stored `x/../../user/repos` re-points which API that token reaches. parseDestination
// rejects those at the point of storage -- but a config already in storage may never have passed
// that check, so the call site encodes as well.
describe("github owner and repo are encoded at the call site", () => {
  it("percent-encodes a traversal attempt instead of re-pointing the request", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const evil = project({ destination: { kind: "github", owner: "x/../..", repo: "web" } });
    await getDestination(evil).submit({ env: env(), project: evil, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });

    const [reqUrl] = fetchMock.mock.calls[0] as [string];
    // The property is the RESOLVED target, not the spelling: whatever escaping is used, the path
    // this token is presented to must still be a repos/{owner}/{repo}/issues path.
    expect(new URL(reqUrl).pathname, "the traversal escaped the repo path").toMatch(/^\/repos\/[^/]+\/[^/]+\/issues$/);
    expect(reqUrl).not.toContain("/../");
  });

  it("leaves an ordinary owner and repo readable", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    const p = project({ destination: { kind: "github", owner: "acme-co", repo: "web.app_1" } });
    await getDestination(p).submit({ env: env(), project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    // Encoding must not mangle the names GitHub actually issues, or every real repo breaks.
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe("https://api.github.com/repos/acme-co/web.app_1/issues");
  });
});

describe("github failures that aren't refusals", () => {
  const submit = (m: Meta = meta) => getDestination(project()).submit({ env: env(), project: project(), meta: m, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });

  it("a 403 rate limit is 'try later', not a permanent refusal", async () => {
    for (const headers of [{ "retry-after": "60" }, { "x-ratelimit-remaining": "0" }] as Record<string, string>[]) {
      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 403, headers }));
      const err = await submit().catch((e) => e);
      expect(err, JSON.stringify(headers)).toBeInstanceOf(Error);
      expect(err, "a rate limit read as a revoked token").not.toBeInstanceOf(PermanentError);
    }
    // Control: a plain 403 is still a refusal.
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    expect(await submit().catch((e) => e)).toBeInstanceOf(PermanentError);
  });

  it("a gateway 502 or 504 may have filed the issue, so it isn't reported as definitely not filed", async () => {
    for (const status of [502, 504]) {
      fetchMock.mockResolvedValueOnce(new Response("", { status }));
      const err = await submit().catch((e) => e);
      expect(err.name, String(status)).toBe("MaybeFiledError");
    }
  });

  it("a report that would pass GitHub's body limit drops its oldest console lines to fit", async () => {
    fetchMock.mockResolvedValueOnce(okIssue());
    // Every field at its relay limit, in the character that escaping grows most: 66,535 characters.
    const consoleLog = Array.from({ length: 50 }, (_, i) => ({ level: "error", ts: i, text: `${i}:` + "&".repeat(490) }));
    await submit({ ...meta, url: "https://x.com/" + "a".repeat(2000), description: "&".repeat(5000), quote: "&".repeat(2000), reporterName: "&".repeat(100), consoleLog });
    const body = JSON.parse((fetchMock.mock.calls.at(-1)![1] as RequestInit).body as string).body as string;
    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body, "the newest console line was dropped").toContain("49:");
  });
});

// A tag's color should reach GitHub as it reaches Linear. GitHub creates a label it
// hasn't seen in its default gray when an issue names it, so the relay creates a missing tag label
// with the tag's color first. A label that already exists is the repository's, and is left alone.
describe("github tag labels in the tag's color", () => {
  const tagged = (tags: ProjectConfig["tags"] = [{ id: "bug", name: "Bug", color: "#D64545" }, { id: "idea", name: "Idea" }]) =>
    ({ teamId: "", origins: [], destination: { kind: "github", owner: "acme", repo: "web", labels: ["triage"] }, tags }) as ProjectConfig;
  const labelsUrl = "https://api.github.com/repos/acme/web/labels";
  const route = (labelResponse: () => Response | Promise<Response>) =>
    fetchMock.mockImplementation(async (u: string) => (u === labelsUrl ? labelResponse() : okIssue()));
  const submit = (e: Env, p = tagged(), tags = ["bug", "idea"]) =>
    getDestination(p).submit({ env: e, project: p, meta: { ...meta, tags }, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
  const calls = () => fetchMock.mock.calls.map(([u, init]) => [u as string, JSON.parse(((init as RequestInit).body as string) ?? "null")]);

  it("creates a missing tag label in the tag's color, before the issue names it", async () => {
    route(() => new Response("{}", { status: 201 }));
    await submit(env());
    const made = calls();
    expect(made.map(([u]) => u)).toEqual([labelsUrl, "https://api.github.com/repos/acme/web/issues"]);
    expect(made[0]![1]).toEqual({ name: "Bug", color: "d64545" });
    expect(made[1]![1].labels).toEqual(["triage", "Bug", "Idea"]);
  });

  // The label call starts before the screenshot upload, so call order alone can't show the issue
  // waits for it. Held open here: an issue sent before the label exists gets GitHub's gray one.
  it("doesn't name the label in an issue until the label exists", async () => {
    let release!: (r: Response) => void;
    route(() => new Promise<Response>((r) => { release = r; }));
    const done = submit(env());
    await new Promise((r) => setTimeout(r, 20));
    expect(calls().map(([u]) => u), "filed the issue before the label was made").toEqual([labelsUrl]);
    release(new Response("{}", { status: 201 }));
    await done;
    expect(calls().map(([u]) => u)).toEqual([labelsUrl, "https://api.github.com/repos/acme/web/issues"]);
  });

  it("leaves a label that already exists as the repository has it", async () => {
    route(() => new Response(JSON.stringify({ message: "Validation Failed", errors: [{ resource: "Label", code: "already_exists", field: "name" }] }), { status: 422 }));
    const url = await submit(env());
    expect(url).toBe("https://github.com/acme/web/issues/7");
    const methods = fetchMock.mock.calls.map(([u, init]) => `${(init as RequestInit).method} ${u}`);
    expect(methods, "recolored or touched a label the repository already had").toEqual([`POST ${labelsUrl}`, "POST https://api.github.com/repos/acme/web/issues"]);
  });

  it("still files the issue when the label can't be made", async () => {
    for (const fail of [() => new Response("{}", { status: 403 }), () => { throw new TypeError("network down"); }]) {
      fetchMock.mockReset();
      route(fail);
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await submit(env())).toBe("https://github.com/acme/web/issues/7");
    }
  });

  it("remembers labels it made or found, so the next report doesn't ask again", async () => {
    route(() => new Response("{}", { status: 201 }));
    const e = env();
    await submit(e);
    fetchMock.mockClear();
    await submit(e);
    expect(calls().map(([u]) => u)).toEqual(["https://api.github.com/repos/acme/web/issues"]);
  });

  // Without this case, treating GitHub's "already_exists" as a failure would leave the suite green,
  // while every report asked again and logged a refusal for a label that was there.
  it("remembers a label it found already there, without logging a refusal", async () => {
    route(() => new Response(JSON.stringify({ message: "Validation Failed", errors: [{ resource: "Label", code: "already_exists", field: "name" }] }), { status: 422 }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = env();
    await submit(e);
    fetchMock.mockClear();
    await submit(e);
    expect(calls().map(([u]) => u)).toEqual(["https://api.github.com/repos/acme/web/issues"]);
    expect(logged).not.toHaveBeenCalled();
  });

  it("asks again after a failure, since nothing was made", async () => {
    route(() => new Response("{}", { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const e = env();
    await submit(e);
    fetchMock.mockClear();
    await submit(e);
    expect(calls().map(([u]) => u)).toContain(labelsUrl);
  });

  it("makes nothing for a tag without a color, an unpicked tag, or the project's own labels", async () => {
    route(() => new Response("{}", { status: 201 }));
    await submit(env(), tagged(), ["idea"]);
    expect(calls().map(([u]) => u), "Idea has no color, Bug wasn't picked, triage is the project's").toEqual(["https://api.github.com/repos/acme/web/issues"]);
  });
});
