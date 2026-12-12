// @vitest-environment node
import { describe, it, expect } from "vitest";
import worker from "../src/index";
import { SECURITY_HEADERS } from "../src/index";

// Without the worker setting them, a deployed relay would answer:
//
//   GET https://relay.example.com/widget.js                 -> full policy (an asset)
//   GET https://relay.example.com/api/widget-config?...     -> no security headers at all
//
// relay/wrangler.jsonc puts /api/* and /admin/api/* in run_worker_first, and relay/public/_headers
// (written by scripts/copy-assets.mjs) applies to ASSET responses only. So the worker has to state
// the policy itself, on a surface that includes the authenticated admin API.
//
// This also covers the Node self-host, which routes API paths through this same worker.fetch and
// only its assets through serveStatic -- so the two deployments share one code path rather than
// two that can drift.

const env = () => ({ CONFIG: undefined, SHOTS: undefined } as unknown as Parameters<typeof worker.fetch>[1]);
const ctx = {} as ExecutionContext;
const get = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://relay.example.com${path}`, init), env(), ctx);

const SHAPES: [name: string, go: () => Promise<Response>][] = [
  ["an unmatched path", () => get("/api/nope")],
  ["the admin API without a session", () => get("/admin/api/projects")],
  ["a widget-config with no origin", () => get("/api/widget-config?project=p")],
  ["a ticket request with no origin", () => get("/api/ticket?project=p")],
  ["a method the route refuses", () => get("/api/submit", { method: "GET" })],
];

describe("the relay's worker responses carry its headers too", () => {
  it.each(SHAPES)("%s does not sniff", async (_n, go) => {
    expect((await go()).headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it.each(SHAPES)("%s cannot be framed", async (_n, go) => {
    expect((await go()).headers.get("X-Frame-Options")).toBe("DENY");
  });

  it.each(SHAPES)("%s constrains script execution", async (_n, go) => {
    const csp = (await go()).headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp, "'unsafe-inline' in script-src undoes it").not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  // The point of one code path for both deployments: two copies of a policy is two
  // policies, eventually. copy-assets.mjs writes the asset half; this is the worker half.
  it("states the same policy the asset half does", async () => {
    const { HEADERS } = await import("../scripts/copy-assets.mjs");
    const assetCsp = /Content-Security-Policy: (.+)/.exec(HEADERS as string)?.[1]?.trim();
    expect(assetCsp, "read no policy out of _headers").toBeTruthy();
    expect(SECURITY_HEADERS["Content-Security-Policy"],
      "the worker and the assets on one origin disagree about what may execute").toBe(assetCsp);
  });
});

describe("adding them breaks nothing", () => {
  it("keeps the status code and body", async () => {
    const res = await get("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });

  it("keeps a 405's own reason", async () => {
    const res = await get("/api/submit", { method: "GET" });
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual({ ok: false, error: "method not allowed" });
  });

  // The header this must not eat. The 500 path echoes CORS for whatever Origin asked, deliberately
  // and unconditionally -- its comment explains at length that without it the widget sees an opaque
  // network error and the reporter is told nothing. Dropping it here would undo that silently.
  //
  // This is also the only relay response in reach that carries a header worth preserving, so it is
  // the only test here that can tell a clobbering wrapper from a correct one.
  it("keeps the CORS the 500 path sets on purpose", async () => {
    // /admin/api/projects with no CONFIG store throws inside route() and lands in the catch.
    // The Origin is what makes the catch echo CORS: it does so unconditionally when one is
    // present, which is the deliberate exception its comment explains.
    const res = await get("/admin/api/projects", {
      headers: { Origin: "https://customer.example.com" },
    });
    expect(res.status, "this env should fail inside route(), reaching the catch").toBe(500);
    expect(res.headers.get("Access-Control-Allow-Origin"),
      "the widget would see an opaque network error and report nothing")
      .toBe("https://customer.example.com");
    expect(res.headers.get("X-Content-Type-Options"), "and it still gets the headers").toBe("nosniff");
  });
});
