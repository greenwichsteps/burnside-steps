import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../src/index";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";

// The relay's entrypoint. Invocation logs are deliberately off, so without a try/catch around the
// fetch body a KV outage produces Cloudflare's generic error page with nothing anywhere saying
// which path failed.

const ctx = {} as ExecutionContext;
const ORIGIN = "https://acme.com";

/** A relay whose config store is down -- the outage this is meant to make visible. */
const brokenEnv = (): Env => ({
  PROJECT_MAP: undefined,
  LINEAR_TOKEN: "",
  CONFIG: {
    get: async () => { throw new Error("KV outage"); },
    put: async () => { throw new Error("KV outage"); },
    list: async () => { throw new Error("KV outage"); },
  },
} as unknown as Env);

const submit = (e: Env) =>
  worker.fetch(new Request("https://r.example.com/api/submit", {
    method: "POST", headers: { Origin: ORIGIN, "Content-Type": "multipart/form-data; boundary=x" }, body: "--x--",
  }), e, ctx);

let err: ReturnType<typeof vi.spyOn>;
beforeEach(() => { invalidateConfigCache(); err = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { err.mockRestore(); vi.unstubAllGlobals(); });

const logged = () => err.mock.calls.flat().map((a: unknown) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");

describe("an unhandled relay failure", () => {
  it("answers 500 rather than letting the platform's generic page through", async () => {
    expect((await submit(brokenEnv())).status).toBe(500);
  });

  it("answers with JSON, which is what the widget is parsing", async () => {
    const res = await submit(brokenEnv());
    expect(res.headers.get("Content-Type") ?? "").toContain("application/json");
  });

  it("records which path failed, since invocation logs are off", async () => {
    await submit(brokenEnv());
    expect(logged(), "nothing recorded the failure").toMatch(/unhandled/i);
    expect(logged(), "the record does not say which path failed").toContain("/api/submit");
  });

  // The record is for the operator, not a dossier on whoever happened to hit the outage.
  it("writes down neither the caller's address nor their headers", async () => {
    await worker.fetch(new Request("https://r.example.com/api/submit", {
      method: "POST",
      headers: { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.9", "User-Agent": "secret-agent", "Content-Type": "multipart/form-data; boundary=x" },
      body: "--x--",
    }), brokenEnv(), ctx);
    expect(logged(), "the caller's IP was logged").not.toContain("203.0.113.9");
    expect(logged(), "request headers were logged").not.toContain("secret-agent");
  });

  // Without CORS the browser reports an opaque network error and the reporter is told nothing --
  // the widget cannot even say "try again", because it never sees the response.
  it("still carries CORS headers, so the widget sees the error rather than a network failure", async () => {
    const res = await submit(brokenEnv());
    expect(res.headers.get("Access-Control-Allow-Origin"),
      "the 500 was not CORS-bearing, so the widget sees an opaque failure").toBe(ORIGIN);
  });

  // A checked origin echo would need a config read, which is very likely the thing that just
  // failed. A 500 that throws while building its own headers is no better than no 500 at all.
  it("does not throw a second time while building its own response", async () => {
    await expect(submit(brokenEnv())).resolves.toBeInstanceOf(Response);
  });

  it("leaves a healthy request alone", async () => {
    const e = { PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
    const res = await worker.fetch(new Request("https://r.example.com/nope"), e, ctx);
    expect(res.status).toBe(404);
    expect(logged()).not.toMatch(/unhandled/i);
  });
});
