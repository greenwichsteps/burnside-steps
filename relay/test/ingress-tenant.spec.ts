import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleWidgetConfig, handleSubmit, limiterKey } from "../src/ingress";
import { everything } from "./helpers/entitlements";
import { handleGate } from "../src/gate";
import { writeProject, addConnection, invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";

const env = () => ({
  CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "",
  SUBMIT_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
  GATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
} as unknown as Env);

const goodMeta = (projectId: string) => ({ projectId, title: "bug", url: "https://a.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0" });
const submitReq = (projectId: string, origin = "https://a.com") => {
  const f = new FormData();
  f.set("meta", JSON.stringify(goodMeta(projectId)));
  return new Request("https://relay.dev/api/submit", { method: "POST", body: f, headers: { Origin: origin } });
};
const submitReqWithShot = (projectId: string, origin = "https://a.com") => {
  const f = new FormData();
  f.set("meta", JSON.stringify(goodMeta(projectId)));
  // A real JPEG SOI, so a skip reported here is attributable to the policy under test
  // rather than to the part failing the relay's content-type check.
  const bytes = new Uint8Array(64);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  f.set("screenshot", new Blob([bytes], { type: "image/jpeg" }), "shot.jpg");
  return new Request("https://relay.dev/api/submit", { method: "POST", body: f, headers: { Origin: origin } });
};
const cfgReq = (projectId: string, origin = "https://a.com") =>
  new Request(`https://relay.dev/api/widget-config?project=${projectId}`, { headers: { Origin: origin } });
const gateReq = (projectId: string, key: string, origin = "https://a.com") =>
  new Request("https://relay.dev/api/gate", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ projectId, key }) });

beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("public-ingress tenant isolation", () => {
  it("builds default-unprefixed and tenant-prefixed rate-limit keys", () => {
    expect(limiterKey("submit", mintTenantId("default"), "acme")).toBe("submit:acme");
    expect(limiterKey("submit", mintTenantId("t1"), "acme")).toBe("submit:t1:acme");
  });

  it("scopes the submit rate-limit per-IP only when the caller opts in; per-project by default", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "t", origins: ["https://a.com"] }, mintTenantId("t1"));
    await addConnection(e, "linear", { token: "tok" }, mintTenantId("t1"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "u" } } } }), { status: 200 })));
    const req = () => {
      const f = new FormData();
      f.set("meta", JSON.stringify(goodMeta("acme")));
      return new Request("https://relay.dev/api/submit", { method: "POST", body: f, headers: { Origin: "https://a.com", "CF-Connecting-IP": "9.9.9.9" } });
    };
    const limit = e.SUBMIT_LIMITER!.limit as ReturnType<typeof vi.fn>;
    await handleSubmit(req(), e, "https://a.com", {}, mintTenantId("t1"));
    expect(limit).toHaveBeenLastCalledWith({ key: "submit:t1:acme" });
    await handleSubmit(req(), e, "https://a.com", {}, mintTenantId("t1"), true);
    expect(limit).toHaveBeenLastCalledWith({ key: "submit:t1:acme:9.9.9.9" });
  });

  it("resolves widget-config for the project's own tenant only", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "t", origins: ["https://a.com"] }, mintTenantId("t1"));
    expect((await handleWidgetConfig(cfgReq("acme"), e, mintTenantId("t1"), everything)).status).toBe(200);
    expect((await handleWidgetConfig(cfgReq("acme"), e, mintTenantId("t2"), everything)).status).toBe(403);
  });

  it("gates against the project's own tenant only", async () => {
    const e = env();
    const KEY = "0123456789abcdef01";
    await writeProject(e, "acme", { teamId: "t", origins: ["https://a.com"], accessKey: KEY, keyParam: "burnside" }, mintTenantId("t1"));
    expect(await (await handleGate(gateReq("acme", KEY), e, "https://a.com", {}, mintTenantId("t1"))).json()).toEqual({ ok: true });
    expect((await handleGate(gateReq("acme", KEY), e, "https://a.com", {}, mintTenantId("t2"))).status).toBe(403);
  });

  it("delivers a submit using the resolving tenant's Linear token", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "team-t1", origins: ["https://a.com"] }, mintTenantId("t1"));
    await addConnection(e, "linear", { token: "tok-t1" }, mintTenantId("t1"));
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      seen.push((init?.headers as Record<string, string>)?.Authorization ?? "");
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/ENG-1" } } } }), { status: 200 });
    }));
    const res = await handleSubmit(submitReq("acme"), e, "https://a.com", {}, mintTenantId("t1"));
    expect(res.status).toBe(200);
    expect(seen[0]).toBe("tok-t1");
  });

  // Not accepting screenshots degrades rather than refuses. The issue must STILL be filed, which is
  // the same shape as the oversized-screenshot path. Asserting only that shotSkipped is set
  // would pass if the whole submission had been rejected, so assert the issueUrl too.
  // On a GitHub project, the only kind whose screenshots the relay stores.
  it("still files the issue but reports shotSkipped when screenshots are not accepted", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "", origins: ["https://a.com"], destination: { kind: "github", owner: "o", repo: "r" } }, mintTenantId("t1"));
    await addConnection(e, "github", { token: "ghp-t1" }, mintTenantId("t1"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ html_url: "https://github.com/o/r/issues/1" }), { status: 201, headers: { "content-type": "application/json" } })));

    const res = await handleSubmit(submitReqWithShot("acme"), e, "https://a.com", {}, mintTenantId("t1"), false, false);
    const body = await res.json() as { ok: boolean; issueUrl?: string; shotSkipped?: boolean; shotSkippedReason?: string };

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.issueUrl).toBe("https://github.com/o/r/issues/1"); // still filed
    expect(body.shotSkipped).toBe(true);
    // The widget tells the reporter it's the site's storage.
    expect(body.shotSkippedReason).toBe("storage");
  });

  // Linear and GitLab keep the screenshot themselves, so the relay not accepting screenshots into
  // its own storage is no reason to drop theirs.
  it("still sends a Linear project's screenshot when screenshots are not accepted", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "t", origins: ["https://a.com"] }, mintTenantId("t1"));
    await addConnection(e, "linear", { token: "tok-t1" }, mintTenantId("t1"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/ENG-1" } } } }),
      { status: 200 },
    )));
    const res = await handleSubmit(submitReqWithShot("acme"), e, "https://a.com", {}, mintTenantId("t1"), false, false);
    expect(res.status).toBe(200);
    expect((await res.json() as { shotSkipped?: boolean }).shotSkipped, "a Linear screenshot was dropped for the relay's own storage").toBeUndefined();
  });

  // The identical GitHub request with screenshots accepted must NOT report a skip, so the flag is
  // attributable to the parameter rather than to the fixture.
  it("does not report shotSkipped when screenshots are accepted", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "", origins: ["https://a.com"], destination: { kind: "github", owner: "o", repo: "r" } }, mintTenantId("t1"));
    await addConnection(e, "github", { token: "ghp-t1" }, mintTenantId("t1"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ html_url: "https://github.com/o/r/issues/1" }), { status: 201, headers: { "content-type": "application/json" } })));

    const res = await handleSubmit(submitReqWithShot("acme"), e, "https://a.com", {}, mintTenantId("t1"), false, true);
    const body = await res.json() as { issueUrl?: string; shotSkipped?: boolean };
    expect(body.issueUrl).toBe("https://github.com/o/r/issues/1");
    expect(body.shotSkipped, "a GitHub screenshot was skipped although screenshots are accepted").toBeUndefined();
  });
});
