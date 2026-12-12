import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { getDestination } from "../src/destinations";
import { invalidateConfigCache } from "../src/config-store";
import { fakeKV } from "./helpers/fakeKV";
import { PermanentError } from "../src/destinations/outcome";
import type { Env, ProjectConfig, Meta } from "../src/types";

const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
const project = (over: Partial<ProjectConfig> = {}): ProjectConfig => ({ teamId: "", origins: [], destination: { kind: "gitlab", projectId: "acme/web", labels: ["bug"] }, ...over });
const ua = "Mozilla/5.0 Chrome/126";
const uploadOk = () => new Response(JSON.stringify({ markdown: "![screenshot](/uploads/abc/screenshot.jpg)", url: "/uploads/abc/screenshot.jpg" }), { status: 201, headers: { "content-type": "application/json" } });
const issueOk = () => new Response(JSON.stringify({ web_url: "https://gitlab.com/acme/web/-/issues/3" }), { status: 201, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { invalidateConfigCache(); fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

function env(over: Record<string, unknown> = {}): Env {
  return { PROJECT_MAP: {}, LINEAR_TOKEN: "", CONFIG: fakeKV({ "integration:gitlab": JSON.stringify({ token: "glpat-inst" }) }), ...over } as unknown as Env;
}

describe("gitlab destination", () => {
  it("refuses to submit to an invalid/SSRF host without making any request", async () => {
    const p = project({ destination: { kind: "gitlab", projectId: "1", host: "169.254.169.254" } });
    await expect(getDestination(p).submit({ env: env(), project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("uploads the screenshot then creates an issue, returns web_url", async () => {
    fetchMock.mockResolvedValueOnce(uploadOk()).mockResolvedValueOnce(issueOk());
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    const url = await getDestination(project()).submit({ env: env(), project: project(), meta, screenshot: blob, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    expect(url).toBe("https://gitlab.com/acme/web/-/issues/3");
    const [upUrl, upInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(upUrl).toBe("https://gitlab.com/api/v4/projects/acme%2Fweb/uploads");
    expect((upInit.headers as Record<string, string>)["PRIVATE-TOKEN"]).toBe("glpat-inst");
    const [issueUrl, issueInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(issueUrl).toBe("https://gitlab.com/api/v4/projects/acme%2Fweb/issues");
    const sent = JSON.parse(issueInit.body as string);
    expect(sent.title).toBe("bug");
    expect(sent.labels).toBe("bug");
    expect(sent.description).toContain("/uploads/abc/screenshot.jpg");
  });
  // A self-managed host has to be named in GITLAB_ALLOWED_HOSTS first. The host is
  // fetched with a PRIVATE-TOKEN attached, and no pattern over NAMES can tell a GitLab the
  // operator runs from a domain an attacker owns and points at 169.254.169.254.
  it("honors a self-managed host the operator allow-listed", async () => {
    fetchMock.mockResolvedValueOnce(issueOk());
    const p = project({ destination: { kind: "gitlab", projectId: "42", host: "gitlab.example.com" } });
    await getDestination(p).submit({ env: env({ GITLAB_ALLOWED_HOSTS: "gitlab.example.com" }), project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe("https://gitlab.example.com/api/v4/projects/42/issues");
  });

  it("refuses the same host when nobody allow-listed it", async () => {
    const p = project({ destination: { kind: "gitlab", projectId: "42", host: "gitlab.example.com" } });
    await expect(getDestination(p).submit({ env: env(), project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }))
      .rejects.toThrow(/allow-listed/);
  });
  it("prefers a per-project token over the instance token", async () => {
    fetchMock.mockResolvedValueOnce(issueOk());
    const p = project({ destination: { kind: "gitlab", projectId: "acme/web", labels: ["bug"], token: "glpat-proj" } });
    await getDestination(p).submit({ env: env(), project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).toMatchObject({ "PRIVATE-TOKEN": "glpat-proj" });
  });
  it("throws when no token is configured", async () => {
    const noTok = { PROJECT_MAP: {}, LINEAR_TOKEN: "", CONFIG: fakeKV() } as unknown as Env;
    await expect(getDestination(project()).submit({ env: noTok, project: project(), meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT })).rejects.toThrow("no GitLab key is connected");
  });
  describe("connections", () => {
    const two = () => env({ CONFIG: fakeKV({ "integration:gitlab": JSON.stringify({ token: "glpat-one" }), "integration:gitlab:abcdefghij": JSON.stringify({ token: "glpat-two" }) }) });
    const submit = (e: Env, p: ProjectConfig) => getDestination(p).submit({ env: e, project: p, meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    it("files through the named connection", async () => {
      fetchMock.mockResolvedValueOnce(issueOk());
      const p = project({ destination: { kind: "gitlab", projectId: "acme/web", connection: "abcdefghij" } });
      await submit(two(), p);
      expect((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).toMatchObject({ "PRIVATE-TOKEN": "glpat-two" });
    });
    it("missing connection never falls back", async () => {
      const p = project({ destination: { kind: "gitlab", projectId: "acme/web", connection: "zzzzzzzzzz" } });
      const err = await submit(two(), p).catch((e) => e);
      expect(err).toBeInstanceOf(PermanentError);
      expect(err.message).toBe("the connection this project uses was removed");
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it("own token still wins", async () => {
      fetchMock.mockResolvedValueOnce(issueOk());
      const p = project({ destination: { kind: "gitlab", projectId: "acme/web", token: "glpat-own", connection: "abcdefghij" } });
      await submit(two(), p);
      expect((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).toMatchObject({ "PRIVATE-TOKEN": "glpat-own" });
    });
  });
  it("merges the selected tag's name into the comma-joined labels", async () => {
    fetchMock.mockResolvedValueOnce(issueOk());
    const p = { teamId: "", origins: [], destination: { kind: "gitlab", projectId: "acme/web", labels: ["triage"] }, tags: [{ id: "bug", name: "Bug" }] } as ProjectConfig;
    await getDestination(p).submit({ env: env(), project: p, meta: { ...meta, tags: ["bug"] }, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(sent.labels).toBe("triage,Bug");
  });
  // The error carries the status, not the platform's response body. That body is free text from a
  // third party -- GitLab echoes what the visitor wrote -- and this error is logged. The status is
  // ours to report and still says what happened; the upstream's own explanation is the cost, and
  // it is a real one.
  it("reports the status on a non-2xx issue create, without the platform's response body", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Validation Failed: repo not found", { status: 422 }));
    const err = await getDestination(project()).submit({ env: env(), project: project(), meta, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }).catch((e: Error) => e);
    expect(String(err)).toMatch(/issue create failed: 422$/);
    expect(String(err), "the platform's response body reached the error").not.toContain("repo not found");
  });
  it("marks the screenshot as upload-failed when the upload response is not ok", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 })).mockResolvedValueOnce(issueOk());
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    await getDestination(project()).submit({ env: env(), project: project(), meta, screenshot: blob, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
    const sent = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    expect(sent.description).toContain("_Screenshot upload failed._");
    expect(sent.description).not.toContain("_Screenshot unavailable._");
  });
});

// As for GitHub: GitLab creates a label it hasn't seen in its default color when an issue
// names it, so the relay creates a missing tag label in the tag's color first, and leaves an
// existing one as the project has it.
describe("gitlab tag labels in the tag's color", () => {
  const tagged = () => ({ teamId: "", origins: [], destination: { kind: "gitlab", projectId: "acme/web", labels: ["triage"] }, tags: [{ id: "bug", name: "Bug", color: "#d64545" }, { id: "idea", name: "Idea" }] }) as ProjectConfig;
  const base = "https://gitlab.com/api/v4/projects/acme%2Fweb";
  const route = (labelResponse: () => Response | Promise<Response>) =>
    fetchMock.mockImplementation(async (u: string) => (u === `${base}/labels` ? labelResponse() : issueOk()));
  const submit = (e: Env, tags = ["bug", "idea"]) =>
    getDestination(tagged()).submit({ env: e, project: tagged(), meta: { ...meta, tags }, screenshot: null, ua, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });
  const calls = () => fetchMock.mock.calls.map(([u, init]) => [u as string, (init as RequestInit).method, JSON.parse(((init as RequestInit).body as string) ?? "null")]);

  it("creates a missing tag label in the tag's color, before the issue names it", async () => {
    route(() => new Response("{}", { status: 201 }));
    await submit(env());
    const made = calls();
    expect(made.map(([u]) => u)).toEqual([`${base}/labels`, `${base}/issues`]);
    expect(made[0]![2]).toEqual({ name: "Bug", color: "#d64545" });
    expect(made[1]![2].labels).toBe("triage,Bug,Idea");
  });

  it("doesn't name the label in an issue until the label exists", async () => {
    let release!: (r: Response) => void;
    route(() => new Promise<Response>((r) => { release = r; }));
    const done = submit(env());
    await new Promise((r) => setTimeout(r, 20));
    expect(calls().map(([u]) => u), "filed the issue before the label was made").toEqual([`${base}/labels`]);
    release(new Response("{}", { status: 201 }));
    await done;
    expect(calls().map(([u]) => u)).toEqual([`${base}/labels`, `${base}/issues`]);
  });

  it("leaves a label that already exists as the project has it", async () => {
    route(() => new Response(JSON.stringify({ message: "Label already exists" }), { status: 409 }));
    expect(await submit(env())).toBe("https://gitlab.com/acme/web/-/issues/3");
    expect(calls().map(([u, m]) => `${m} ${u}`)).toEqual([`POST ${base}/labels`, `POST ${base}/issues`]);
  });

  it("still files the issue when the label can't be made", async () => {
    for (const fail of [() => new Response("{}", { status: 403 }), () => { throw new TypeError("network down"); }]) {
      fetchMock.mockReset();
      route(fail);
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await submit(env())).toBe("https://gitlab.com/acme/web/-/issues/3");
    }
  });

  it("remembers labels it made or found, so the next report doesn't ask again", async () => {
    route(() => new Response("{}", { status: 409 }));
    const e = env();
    await submit(e);
    fetchMock.mockClear();
    await submit(e);
    expect(calls().map(([u]) => u)).toEqual([`${base}/issues`]);
  });

  // The label call carries the PRIVATE-TOKEN too, so it must not follow a redirect any more
  // than the issue call does.
  it("doesn't follow a redirect with the token", async () => {
    route(() => new Response("{}", { status: 201 }));
    await submit(env());
    expect((fetchMock.mock.calls[0]![1] as RequestInit).redirect).toBe("manual");
  });
});
