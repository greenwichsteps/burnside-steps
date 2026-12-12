// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleSubmit } from "../src/ingress";
import { invalidateConfigCache } from "../src/config-store";
import { __resetIdempotencyMemory } from "../src/idempotency";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";

// The cap must not trust Content-Length, because a chunked request omits it. ingress.ts counts the
// body as it streams rather than buffering it (the reason is beside that code), and these pin that
// the count, not the header, is what refuses an oversized body.

const ORIGIN = "https://x.com";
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

// `duplex: "half"` is required whenever the body is a stream. Not in the DOM types, and undici
// throws without it rather than defaulting.
const send = (body: BodyInit, headers: Record<string, string> = {}) =>
  handleSubmit(new Request("https://r.example.com/api/submit", {
    method: "POST", body, headers, ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit), env(), ORIGIN, {}, DEFAULT_TENANT);

/** A body larger than the 8MB cap, produced as a stream so the test never holds it either. */
const oversizedStream = (mb: number) => {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= mb) { c.close(); return; }
      sent++; c.enqueue(new Uint8Array(1024 * 1024));
    },
  });
};

const validForm = () => {
  const fd = new FormData();
  fd.set("meta", JSON.stringify({
    projectId: "demo", title: "a real report", url: ORIGIN,
    viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0",
  }));
  return fd;
};

beforeEach(() => {
  invalidateConfigCache();
  __resetIdempotencyMemory();
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) =>
    String(u).includes("api.github.com")
      ? new Response(JSON.stringify({ html_url: "https://t/1" }), { status: 201, headers: { "content-type": "application/json" } })
      : new Response("{}", { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe("the body cap", () => {
  it("accepts an ordinary submission", async () => {
    expect((await send(validForm())).status).toBe(200);
  });

  it("refuses one past the cap with 413, not a parse error", async () => {
    const res = await send(oversizedStream(9), { "Content-Type": "multipart/form-data; boundary=x" });
    expect(res.status, "an oversized body was reported as malformed rather than too large").toBe(413);
    expect(await res.json()).toMatchObject({ error: "payload too large" });
  });

  // A chunked request carries no Content-Length, so a header-only guard would wave this through
  // and let formData buffer the whole thing. The streaming count is the real guard, and any rewrite
  // of it could lose that.
  it("refuses an oversized body that declares no Content-Length", async () => {
    const req = new Request("https://r.example.com/api/submit", {
      method: "POST", body: oversizedStream(9),
      headers: { "Content-Type": "multipart/form-data; boundary=x" },
      // @ts-expect-error duplex is required for a streaming body and is not in the DOM types
      duplex: "half",
    });
    expect(req.headers.get("Content-Length"), "the fixture declares a length, so it tests the fast path instead").toBeNull();
    expect((await handleSubmit(req, env(), ORIGIN, {}, DEFAULT_TENANT)).status).toBe(413);
  });

  it("still rejects a declared oversize before reading anything", async () => {
    const res = await send("x", { "Content-Length": String(99 * 1024 * 1024), "Content-Type": "multipart/form-data; boundary=x" });
    expect(res.status).toBe(413);
  });

  // The distinction the flag exists for: an over-cap body and a malformed one both surface out of
  // formData() as the same opaque failure, and they are different answers to the caller.
  it("still calls a malformed body malformed", async () => {
    const res = await send("not multipart at all", { "Content-Type": "multipart/form-data; boundary=x" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "expected multipart/form-data" });
  });
});
