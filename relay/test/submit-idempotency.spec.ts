// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleSubmit } from "../src/ingress";
import { invalidateConfigCache } from "../src/config-store";
import { __resetIdempotencyMemory } from "../src/idempotency";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";

// The seam. idempotency.ts can be correct in every particular and ingress still file a second
// issue. These go through handleSubmit.

const ORIGIN = "https://x.com";
// Realistic ids. The validator requires 8-64 chars of [A-Za-z0-9_-], so an id like "sub-1" -- five
// characters -- is silently dropped, and every idempotency case would test the no-id path instead.
// The floor is deliberate: a short id collides, and a collision inside a tenant
// replays somebody else's outcome to the wrong reporter.
const SUB_1 = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const SUB_2 = "9f8e7d6c-5b4a-4392-8172-6a5b4c3d2e1f";
const PROJECT = { teamId: "", origins: [ORIGIN], destination: { kind: "github" as const, owner: "a", repo: "b" } };

const env = (): Env => ({
  PROJECT_MAP: {}, LINEAR_TOKEN: "",
  CONFIG: (() => {
    const m = new Map<string, string>([["project:demo", JSON.stringify(PROJECT)],
                                       ["integration:github", JSON.stringify({ token: "ghp" })]]);
    return {
      async get(k: string) { return m.get(k) ?? null; },
      async put(k: string, v: string) { m.set(k, v); },
      async delete(k: string) { m.delete(k); },
      async list() { return { keys: [...m.keys()].map((name) => ({ name })), list_complete: true, cursor: "" }; },
    };
  })(),
} as unknown as Env);

const post = (e: Env, submissionId?: string) => {
  const fd = new FormData();
  fd.set("meta", JSON.stringify({
    projectId: "demo", title: "the header does not stay pinned", url: ORIGIN,
    viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0",
    ...(submissionId ? { submissionId } : {}),
  }));
  return handleSubmit(new Request("https://r.example.com/api/submit", { method: "POST", body: fd }),
    e, ORIGIN, {}, DEFAULT_TENANT);
};

// Stubbing fetch rather than the destination: getDestination returns a fresh object per call, so a
// spy on one never sees the one ingress builds. Counting real API calls is the better test anyway --
// "did a second issue get created" is a question about the network, not about our objects.
let issueCreates = 0;
let respond: () => Response;
beforeEach(() => {
  invalidateConfigCache();
  __resetIdempotencyMemory();
  issueCreates = 0;
  respond = () => new Response(JSON.stringify({ html_url: "https://tracker/1" }), {
    status: 201, headers: { "content-type": "application/json" },
  });
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => {
    if (String(u).includes("api.github.com")) { issueCreates++; return respond(); }
    return new Response("{}", { status: 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const filed = () => issueCreates;
/** A 2xx whose body cannot be read: the issue exists, and the relay cannot say so. */
const acceptedButUnreadable = () => new Response("<<truncated", { status: 201, headers: { "content-type": "application/json" } });
const refused = () => new Response("nope", { status: 503 });

describe("pressing Send again after a failure", () => {
  it("files a second issue when there is no submission id", async () => {
    // The behavior without an id, kept as the control. A client that sends none still files, and
    // still files twice, which is worth asserting rather than assuming.
    const e = env();
    await post(e);
    await post(e);
    expect(filed()).toBe(2);
  });

  it("does not file twice when the first attempt succeeded", async () => {
    const e = env();
    const first = await post(e, SUB_1);
    const second = await post(e, SUB_1);
    expect(filed(), "the retry filed a second issue").toBe(1);
    expect(await first.json()).toMatchObject({ ok: true, issueUrl: "https://tracker/1" });
    // The reporter gets the issue that exists rather than a duplicate or an error.
    expect(await second.json()).toMatchObject({ ok: true, issueUrl: "https://tracker/1" });
  });

  // The ambiguous case: a 2xx whose body cannot be read, so the issue may exist.
  it("does not file twice when the first attempt may have filed", async () => {
    const e = env();
    respond = acceptedButUnreadable;
    const first = await post(e, SUB_1);
    expect(first.status).toBe(502);
    expect(await first.json()).toMatchObject({ maybeFiled: true });

    respond = () => new Response(JSON.stringify({ html_url: "https://tracker/2" }), { status: 201, headers: { "content-type": "application/json" } });
    const second = await post(e, SUB_1);
    expect(filed(), "the retry filed the duplicate this exists to prevent").toBe(1);
    expect(await second.json()).toMatchObject({ maybeFiled: true });
  });

  // The other direction, and it matters as much: a definite refusal created nothing, so a retry
  // has to be able to work. Blocking it would turn a transient 503 into a permanently
  // un-submittable report.
  it("DOES let a retry through after a definite refusal", async () => {
    const e = env();
    respond = refused;
    expect((await post(e, SUB_1)).status).toBe(502);

    respond = () => new Response(JSON.stringify({ html_url: "https://tracker/3" }), { status: 201, headers: { "content-type": "application/json" } });
    const second = await post(e, SUB_1);
    expect(filed(), "a transient upstream failure made the report permanently unsendable").toBe(2);
    expect(await second.json()).toMatchObject({ ok: true, issueUrl: "https://tracker/3" });
  });

  it("treats a different submission as a different submission", async () => {
    const e = env();
    await post(e, SUB_1);
    await post(e, SUB_2);
    expect(filed(), "two reports were collapsed into one").toBe(2);
  });

  // A crash between starting and recording. Conservative: it may have been filed.
  it("answers could-not-confirm when a previous attempt never finished", async () => {
    const e = env();
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => {
      if (String(u).includes("api.github.com")) { issueCreates++; return new Promise<Response>(() => {}); }
      return new Response("{}", { status: 200 });
    }));
    void post(e, SUB_1);
    await new Promise((r) => setTimeout(r, 30));

    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => {
      if (String(u).includes("api.github.com")) { issueCreates++; return new Response(JSON.stringify({ html_url: "https://tracker/9" }), { status: 201, headers: { "content-type": "application/json" } }); }
      return new Response("{}", { status: 200 });
    }));
    const second = await post(e, SUB_1);
    expect(await second.json(), "an in-flight attempt was duplicated").toMatchObject({ maybeFiled: true });
  });
});

describe("what the id is allowed to be", () => {
  it("ignores a malformed id rather than refusing the report", async () => {
    const e = env();
    // It becomes a storage key, so it is bounded. Losing idempotency is a smaller harm than
    // losing someone's write-up, so a bad one is dropped rather than 400'd.
    const res = await post(e, "../../etc/passwd");
    expect(res.status, "a malformed id cost the reporter their report").toBe(200);
    await post(e, "../../etc/passwd");
    expect(filed(), "an unvalidated id was used as a key anyway").toBe(2);
  });

  it("ignores an id long enough to be a key-space problem, and still files the report", async () => {
    const e = env();
    await post(e, "x".repeat(500));
    await post(e, "x".repeat(500));
    expect(filed(), "an unbounded attacker-supplied string became a storage key").toBe(2);
  });
});
