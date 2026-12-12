// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleSubmit } from "../src/ingress";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache, listProjects } from "../src/config-store";
import { __resetIdempotencyMemory } from "../src/idempotency";
import { DEFAULT_TENANT } from "../src/storage";
import { req } from "./helpers/adminReq";
import type { Env } from "../src/types";

// The relay keeps one timestamp per project, written only after the destination
// accepted the issue. These go through handleSubmit and read back through the admin API.

const SITE = "https://x.com";
const SUB = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const PROJECT = { teamId: "", origins: [SITE], destination: { kind: "github" as const, owner: "a", repo: "b" } };
const SETUP = "test-setup-token-of-adequate-length";

function mkEnv(opts: { failFeedbackPut?: boolean } = {}): Env {
  const kv = fakeKV({ "project:demo": JSON.stringify(PROJECT), "integration:github": JSON.stringify({ token: "ghp" }) });
  const put = kv.put.bind(kv);
  if (opts.failFeedbackPut) kv.put = async (k: string, v: string) => { if (k.startsWith("feedback:")) throw new Error("KV put failed: 429"); return put(k, v); };
  return { PROJECT_MAP: {}, LINEAR_TOKEN: "", CONFIG: kv, ADMIN_SETUP_TOKEN: SETUP } as unknown as Env;
}

const post = (e: Env, submissionId?: string, defer?: (p: Promise<unknown>) => void) => {
  const fd = new FormData();
  fd.set("meta", JSON.stringify({
    projectId: "demo", title: "the header does not stay pinned", url: SITE,
    viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0",
    ...(submissionId ? { submissionId } : {}),
  }));
  return handleSubmit(new Request("https://r.example.com/api/submit", { method: "POST", body: fd }),
    e, SITE, {}, DEFAULT_TENANT, false, true, defer);
};

async function auth(e: Env) {
  await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: SETUP, password: "password1" }) }), e);
  const r = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
  return { Cookie: /__Host-bs_admin=[^;]+/.exec(r.headers.get("Set-Cookie")!)![0] };
}
type Row = { id: string; lastFeedbackAt?: number };
async function rows(e: Env, h: Record<string, string>): Promise<Row[]> {
  const res = await handleAdmin(req("/admin/api/projects", { headers: h }), e);
  return ((await res.json()) as { projects: Row[] }).projects;
}
const demo = async (e: Env, h: Record<string, string>) => (await rows(e, h)).find((r) => r.id === "demo");

let respond: () => Response;
beforeEach(() => {
  invalidateConfigCache();
  __resetIdempotencyMemory();
  respond = () => new Response(JSON.stringify({ html_url: "https://tracker/1" }), { status: 201, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => String(u).includes("api.github.com") ? respond() : new Response("{}", { status: 200 })));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("last feedback per project", () => {
  it("records lastFeedbackAt after the destination accepts the issue", async () => {
    const e = mkEnv(); const h = await auth(e);
    const before = Date.now();
    expect((await post(e)).status).toBe(200);
    const after = Date.now();
    const row = await demo(e, h);
    expect(row, "the demo project row is listed").toBeTruthy();
    expect(row!.lastFeedbackAt).toBeGreaterThanOrEqual(before);
    expect(row!.lastFeedbackAt).toBeLessThanOrEqual(after);
  });

  it("is absent for a project that never filed", async () => {
    const e = mkEnv(); const h = await auth(e);
    const row = await demo(e, h);
    expect(row, "the row is listed").toBeTruthy();
    expect("lastFeedbackAt" in row!).toBe(false);
  });

  it("a replayed submissionId does not move it", async () => {
    const e = mkEnv(); const h = await auth(e);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000_000);
      expect((await post(e, SUB)).status).toBe(200);
      const t1 = (await demo(e, h))!.lastFeedbackAt;
      expect(t1, "the first submit recorded it").toBe(1_000_000);
      vi.setSystemTime(2_000_000);
      const replay = await post(e, SUB);
      expect(await replay.json(), "the second call is the replay path").toMatchObject({ ok: true, replayed: true });
      expect((await demo(e, h))!.lastFeedbackAt).toBe(1_000_000);
    } finally { vi.useRealTimers(); }
  });

  it("a failed submit does not record it", async () => {
    const e = mkEnv(); const h = await auth(e);
    respond = () => new Response("nope", { status: 503 });
    expect((await post(e)).status, "the destination refused").toBe(502);
    expect((await demo(e, h))!.lastFeedbackAt).toBeUndefined();
  });

  it("a MaybeFiledError does not record it", async () => {
    const e = mkEnv(); const h = await auth(e);
    respond = () => new Response("<<truncated", { status: 201, headers: { "content-type": "application/json" } });
    const res = await post(e, SUB);
    expect(await res.json(), "the outcome was unconfirmed").toMatchObject({ maybeFiled: true });
    expect((await demo(e, h))!.lastFeedbackAt).toBeUndefined();
  });

  it("a throwing store put leaves the submission at 200", async () => {
    const e = mkEnv({ failFeedbackPut: true });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post(e);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, issueUrl: "https://tracker/1" });
  });

  it("deleting a project removes its record", async () => {
    const e = mkEnv(); const h = await auth(e);
    await post(e);
    expect((await demo(e, h))!.lastFeedbackAt, "recorded before the delete").toBeTypeOf("number");
    expect((await handleAdmin(req("/admin/api/projects/demo", { method: "DELETE", headers: h }), e)).status).toBe(200);
    const body = { id: "demo", name: "Demo", teamId: "t", origins: [SITE], mode: "on" };
    expect((await handleAdmin(req("/admin/api/projects", { method: "POST", headers: h, body: JSON.stringify(body) }), e)).status).toBe(200);
    const row = await demo(e, h);
    expect(row, "the recreated project is listed").toBeTruthy();
    expect(row!.lastFeedbackAt).toBeUndefined();
  });

  it("defer receives the write on success and not on failure", async () => {
    const e = mkEnv();
    const defer = vi.fn();
    await post(e, undefined, defer);
    expect(defer).toHaveBeenCalledTimes(1);
    expect(defer.mock.calls[0]![0]).toBeInstanceOf(Promise);
    const failing = vi.fn();
    respond = () => new Response("nope", { status: 503 });
    expect((await post(e, undefined, failing)).status).toBe(502);
    expect(failing).not.toHaveBeenCalled();
  });

  it("the record is not a project", async () => {
    const e = mkEnv();
    const sizeBefore = (await listProjects(e, DEFAULT_TENANT)).size;
    await post(e);
    expect((e.CONFIG as unknown as { _map: Map<string, string> })._map.has("feedback:demo"), "the record exists").toBe(true);
    invalidateConfigCache();
    expect((await listProjects(e, DEFAULT_TENANT)).size).toBe(sizeBefore);
  });
});

// A tracker that refuses every report must not leave the dashboard saying nothing.
describe("a tracker that refuses reports", () => {
  type FRow = Row & { lastFailureAt?: number };
  const row = async (e: Env, h: Record<string, string>) => (await rows(e, h)).find((r) => r.id === "demo") as FRow;

  it("a refusal retrying can't fix shows on the project, and a later report that gets through clears it", async () => {
    const e = mkEnv(); const h = await auth(e);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000);
      respond = () => new Response("{}", { status: 401 }); // a revoked key
      expect((await post(e)).status).toBe(502);
      expect((await row(e, h)).lastFailureAt).toBe(1_000);
      vi.setSystemTime(2_000);
      respond = () => new Response(JSON.stringify({ html_url: "https://tracker/1" }), { status: 201, headers: { "content-type": "application/json" } });
      expect((await post(e)).status).toBe(200);
      expect("lastFailureAt" in (await row(e, h)), "a report got through; the warning stayed").toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("a passing upstream error isn't shown: it fixes itself", async () => {
    const e = mkEnv(); const h = await auth(e);
    respond = () => new Response("{}", { status: 503 });
    expect((await post(e)).status).toBe(502);
    expect("lastFailureAt" in (await row(e, h))).toBe(false);
  });
});

describe("the refusal record and a change of destination", () => {
  type FRow = Row & { lastFailureAt?: number };
  const row = async (e: Env, h: Record<string, string>) => (await rows(e, h)).find((r) => r.id === "demo") as FRow;
  const put = (e: Env, h: Record<string, string>, repo: string) => handleAdmin(req("/admin/api/projects/demo", { method: "PUT", headers: h, body: JSON.stringify({ origins: [SITE], destination: { kind: "github", owner: "a", repo } }) }), e);

  it("saving the same destination keeps it; pointing the project elsewhere clears it", async () => {
    const e = mkEnv(); const h = await auth(e);
    respond = () => new Response("{}", { status: 401 });
    expect((await post(e)).status).toBe(502);
    expect((await row(e, h)).lastFailureAt, "control: the refusal is shown").toBeTypeOf("number");
    expect((await put(e, h, "b")).status).toBe(200);
    expect((await row(e, h)).lastFailureAt, "an unrelated save cleared it").toBeTypeOf("number");
    expect((await put(e, h, "c")).status).toBe(200);
    expect("lastFailureAt" in (await row(e, h)), "the old tracker's refusal outlived the move").toBe(false);
  });
});
