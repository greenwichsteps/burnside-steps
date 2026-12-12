import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { handleGate } from "../src/gate";
import { handleSubmit } from "../src/ingress";
import worker from "../src/index";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";

const KEY = "0123456789abcdef01"; // 18 chars, >= 16
const base = { teamId: "t", origins: ["https://acme.com"], accessKey: KEY, keyParam: "burnside" };
const env = (overrides: Record<string, unknown> = {}) =>
  ({ PROJECT_MAP: { acme: { ...base, ...overrides } }, LINEAR_TOKEN: "" } as unknown as Env);
const gateReq = (body: unknown, origin = "https://acme.com") =>
  new Request("https://relay.example.com/api/gate", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// A body sent as a ReadableStream carries no Content-Length header — models a chunked
// transfer-encoding request, where Number(Content-Length ?? "0") === 0 skips a header-based cap.
const bigStream = (bytes: number) => {
  const chunk = new Uint8Array(64 * 1024).fill(0x41);
  let sent = 0;
  return new ReadableStream<Uint8Array>({ pull(ctrl) { if (sent >= bytes) { ctrl.close(); return; } ctrl.enqueue(chunk); sent += chunk.byteLength; } });
};

beforeEach(() => invalidateConfigCache());

describe("refused before the body is parsed: size caps without Content-Length, and the per-IP throttle", () => {
  it("rejects an oversized gate body streamed without Content-Length with 413", async () => {
    const req = new Request("https://relay.example.com/api/gate", { method: "POST", headers: { Origin: "https://acme.com", "Content-Type": "application/json" }, body: bigStream(5 * 1024 * 1024), duplex: "half" } as RequestInit);
    const res = await handleGate(req, env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(413);
  });
  it("rejects an oversized submit body streamed without Content-Length with 413", async () => {
    const req = new Request("https://relay.example.com/api/submit", { method: "POST", headers: { Origin: "https://acme.com", "Content-Type": "multipart/form-data; boundary=xyz" }, body: bigStream(10 * 1024 * 1024), duplex: "half" } as RequestInit);
    const res = await handleSubmit(req, env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(413);
  });
  it("throttles a submit flood per-IP before parsing when SUBMIT_IP_LIMITER is exhausted", async () => {
    const e = { ...env(), SUBMIT_IP_LIMITER: { limit: async () => ({ success: false }) } } as unknown as Env;
    const req = new Request("https://relay.example.com/api/submit", { method: "POST", headers: { Origin: "https://acme.com", "CF-Connecting-IP": "9.9.9.9", "Content-Type": "multipart/form-data; boundary=xyz" }, body: "irrelevant" });
    const res = await handleSubmit(req, e, "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(429);
  });
});

describe("handleGate", () => {
  it("returns ok for the correct key", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
  it("returns 400 for malformed JSON", async () => {
    const req = new Request("https://relay.example.com/api/gate", {
      method: "POST",
      headers: { Origin: "https://acme.com", "Content-Type": "application/json" },
      body: "{not json",
    });
    const res = await handleGate(req, env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(400);
  });
  it("returns 400 when projectId is missing", async () => {
    const res = await handleGate(gateReq({ key: KEY }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(400);
  });
  it("returns not-ok for a wrong key", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: "wrong" }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json()).toEqual({ ok: false });
  });
  it("returns not-ok for a same-length wrong key", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: "0123456789abcdef02" }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json()).toEqual({ ok: false });
  });
  it("returns not-ok when no key is sent", async () => {
    const res = await handleGate(gateReq({ projectId: "acme" }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json()).toEqual({ ok: false });
  });
  it("returns not-ok when the project has no access key", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }), env({ accessKey: undefined }), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json()).toEqual({ ok: false });
  });
  it("forbids a disallowed origin (403)", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }, "https://evil.com"), env(), "https://evil.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(403);
  });
  it("forbids an unknown project (403)", async () => {
    const res = await handleGate(gateReq({ projectId: "nope", key: "x" }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(403);
  });
  it("never echoes the key", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(JSON.stringify(await res.json())).not.toContain(KEY);
  });
  it("returns 429 with exactly { ok: false } when the rate limiter denies", async () => {
    const denyingEnv = { ...env(), GATE_LIMITER: { limit: async () => ({ success: false }) } } as Env;
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }), denyingEnv, "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false });
  });
  it("keys the rate limiter as gate:<projectId>:<ip>, using CF-Connecting-IP when present", async () => {
    const calls: { key: string }[] = [];
    const limitedEnv = {
      ...env(),
      GATE_LIMITER: { limit: async (o: { key: string }) => { calls.push(o); return { success: true }; } },
    } as Env;
    const req = new Request("https://relay.example.com/api/gate", {
      method: "POST",
      headers: { Origin: "https://acme.com", "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
      body: JSON.stringify({ projectId: "acme", key: KEY }),
    });
    await handleGate(req, limitedEnv, "https://acme.com", {}, DEFAULT_TENANT);
    expect(calls).toEqual([{ key: "gate:acme:1.2.3.4" }]);
  });
  it("falls back to the anon IP in the rate limiter key when CF-Connecting-IP is absent", async () => {
    const calls: { key: string }[] = [];
    const limitedEnv = {
      ...env(),
      GATE_LIMITER: { limit: async (o: { key: string }) => { calls.push(o); return { success: true }; } },
    } as Env;
    await handleGate(gateReq({ projectId: "acme", key: KEY }), limitedEnv, "https://acme.com", {}, DEFAULT_TENANT);
    expect(calls).toEqual([{ key: "gate:acme:anon" }]);
  });
  it("fails closed with { ok: false } (not a rejection) when config lookup throws", async () => {
    const throwingEnv = {} as Env;
    Object.defineProperty(throwingEnv, "PROJECT_MAP", { get() { throw new Error("KV outage"); } });
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }), throwingEnv, "https://acme.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false });
  });
  it("does not swallow a malformed-config error as ok:false", async () => {
    // origins is null on a corrupt record → project.origins.includes throws a TypeError.
    // The try/catch covers only the awaits, so this surfaces (the promise rejects) instead of
    // being masked as a normal { ok: false }.
    const badEnv = env({ origins: null as unknown as string[] });
    await expect(
      handleGate(gateReq({ projectId: "acme", key: KEY }), badEnv, "https://acme.com", {}, DEFAULT_TENANT),
    ).rejects.toThrow();
  });
});

describe("worker routes /api/gate", () => {
  const ctx = {} as ExecutionContext;
  it("handles the OPTIONS preflight and dispatches POST", async () => {
    const opt = await worker.fetch(new Request("https://relay.example.com/api/gate", { method: "OPTIONS", headers: { Origin: "https://acme.com" } }), env(), ctx);
    expect(opt.status).toBe(204);
    const res = await worker.fetch(gateReq({ projectId: "acme", key: KEY }), env(), ctx);
    expect(await res.json()).toEqual({ ok: true });
  });
  it("returns 413 for an oversized Content-Length without reaching the JSON parse", async () => {
    // Body is malformed JSON: if the size guard didn't short-circuit before the parse,
    // this would surface as a 400 from handleGate instead of a 413 from the guard.
    const req = new Request("https://relay.example.com/api/gate", {
      method: "POST",
      headers: { Origin: "https://acme.com", "Content-Type": "application/json", "Content-Length": "5000" },
      body: "{not valid json",
    });
    const res = await worker.fetch(req, env(), ctx);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false });
  });
});


// The widget extracts its key from the page's query string and posts that one value. A body that
// carries the page's query string instead is refused even when the right key is in it: reading it
// would put every parameter on the customer's page through the relay.
describe("the gate checks `key` and nothing else", () => {
  it.each([
    ["the default parameter", {}, `?burnside=${KEY}`],
    ["a custom parameter", { keyParam: "letmein" }, `?letmein=${KEY}`],
  ])("refuses a whole query string in place of the key, even one carrying the right key (%s)", async (_what, over, query) => {
    const res = await handleGate(gateReq({ projectId: "acme", query }), env(over), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json(), "the gate read the key out of a query string").toEqual({ ok: false });
  });

  it("accepts the key on its own", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: KEY }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json(), "control: the same project and key, sent as `key`").toEqual({ ok: true });
  });

  // A widget on a page with no matching parameter sends `key: ""`. An empty key is a refusal, not
  // a reason to look anywhere else in the body.
  it("refuses an empty key, whatever else the body carries", async () => {
    const res = await handleGate(gateReq({ projectId: "acme", key: "", query: `?burnside=${KEY}` }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json()).toEqual({ ok: false });
  });

  // The array is the case that matters: String([KEY]) is KEY, so a gate that coerced would open.
  it.each([
    ["an array holding the key", [KEY]],
    ["an object", { toString: "x" }],
  ])("treats a non-string key as absent rather than coercing it (%s)", async (_what, key) => {
    const res = await handleGate(gateReq({ projectId: "acme", key }), env(), "https://acme.com", {}, DEFAULT_TENANT);
    expect(await res.json()).toEqual({ ok: false });
  });
});
