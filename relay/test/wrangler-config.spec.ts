import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { limitersReadBy } from "./helpers/limiters";
import { readJsonc } from "./helpers/worker-runtime";

const relayUrl = new URL("../wrangler.jsonc", import.meta.url);
const cfg = readFileSync(relayUrl, "utf8");

const rootPkgUrl = new URL("../../package.json", import.meta.url);
const rootPkg = JSON.parse(readFileSync(rootPkgUrl, "utf8")) as { scripts: Record<string, string> };

interface RateLimit { name: string; namespace_id: string; simple: { limit: number; period: number } }
const limits = (c: Record<string, unknown>): RateLimit[] => (c.ratelimits as RateLimit[] | undefined) ?? [];
const names = (c: Record<string, unknown>): string[] => limits(c).map((r) => r.name);

describe("wrangler config", () => {
  it("binds CONFIG KV, LOGIN_LIMITER, and runs the worker first for /admin/api", () => {
    expect(cfg).toContain('"binding": "CONFIG"');
    expect(cfg).toContain('"LOGIN_LIMITER"');
    expect(cfg).toContain('"/admin/api/*"');
  });

  // Linear sends the browser back to /admin/oauth/linear/callback. A path the assets
  // layer answers never reaches the worker's router, so without this the callback is a 404.
  it("runs the worker first for the Linear sign-in callback", () => {
    const first = (readJsonc(relayUrl).assets as { run_worker_first?: string[] } | undefined)?.run_worker_first;
    expect(first).toContain("/admin/oauth/*");
  });

  // Workers Logs are opt-in: without this block console output is retained nowhere and is
  // visible only to someone running `wrangler tail` at that instant. Several mitigations are
  // written as though a log line can be read later, so "it is logged" is not a mitigation at all
  // without this.
  //
  // invocation_logs stays FALSE deliberately, and the assertion below is as load-bearing as the
  // enable. The invocation log carries the request, response, metadata and headers; the relay uses
  // a visitor's IP only for rate limits (docs/data.mdx), and whether CF-Connecting-IP survives into
  // that captured header set is not documented. Custom console output carries no IP (no console.*
  // statement in the relay references one), so logging only that keeps the IP out of the logs
  // without needing the question answered.
  it("enables Workers Logs without capturing request metadata", () => {
    const obs = readJsonc(relayUrl).observability as { enabled?: boolean; logs?: { invocation_logs?: boolean } } | undefined;
    expect(obs?.enabled).toBe(true);
    expect(obs?.logs?.invocation_logs).toBe(false);
  });

  it("declares every rate limiter the relay source reads", () => {
    const read = limitersReadBy(new URL("../src/", import.meta.url));
    expect(read.length).toBeGreaterThan(0); // guard against the scan silently matching nothing
    expect(names(readJsonc(relayUrl)).sort()).toEqual(expect.arrayContaining(read));
  });

  // namespace_id is account-wide: two bindings sharing an id pool their counters, even across
  // Workers, so a copy-paste collision would let one limiter's traffic consume another's budget.
  it("gives every rate limiter its own namespace_id", () => {
    const ids = limits(readJsonc(relayUrl)).map((r) => r.namespace_id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toHaveLength(new Set(ids).size);
  });

  // The Workers rate-limit API accepts only these two windows; anything else fails at deploy.
  it("uses a period the rate-limit API accepts", () => {
    for (const r of limits(readJsonc(relayUrl))) expect([10, 60]).toContain(r.simple.period);
  });

  it("declares no vars.PROJECT_MAP: a fresh operator creates projects in the admin panel", () => {
    expect((readJsonc(relayUrl).vars as Record<string, unknown> | undefined)?.PROJECT_MAP).toBeUndefined();
  });

  // Without this, `pnpm dev` seeds nothing into local KV and the demo widget 403s in gate.ts
  // (relay/wrangler.jsonc declares no vars.PROJECT_MAP).
  it("dev seeds the demo project into local KV", () => {
    expect(rootPkg.scripts.dev).toContain("seed-dev-kv.mjs");
  });
});
