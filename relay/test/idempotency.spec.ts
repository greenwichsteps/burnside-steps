// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import {
  recallSubmission, markPending, recordSubmission, forgetSubmission, __resetIdempotencyMemory,
} from "../src/idempotency";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";

// A throw from destination.submit does not mean nothing was filed: a truncated body on a GitHub
// 201, a missing web_url on a GitLab 2xx. The widget re-enables Send, so without a submission id on
// the path a retry after a successful-but-unreported file would create a second issue and a second
// R2 object.
//
// `maybeFiled` tells the reporter we could not confirm it. That is honest and it does not make the
// retry safe. This does.

const KV = () => {
  const map = new Map<string, string>();
  const ttls = new Map<string, number>();
  return Object.assign({
    async get(k: string) { return map.get(k) ?? null; },
    async put(k: string, v: string, o?: { expirationTtl?: number }) {
      map.set(k, v); if (o?.expirationTtl) ttls.set(k, o.expirationTtl);
    },
    async delete(k: string) { map.delete(k); },
  }, { _map: map, _ttls: ttls });
};

const workers = () => ({ CONFIG: KV() } as unknown as Env & { CONFIG: ReturnType<typeof KV> });
/** No CONFIG binding is how the Node self-host arrives here. */
const selfHost = () => ({} as unknown as Env);

beforeEach(() => __resetIdempotencyMemory());

describe.each([["Workers KV", workers], ["the self-host's in-process map", selfHost]])(
  "on %s", (_name, mk) => {
    it("knows nothing about a first attempt", async () => {
      expect(await recallSubmission(mk(), mintTenantId("t"), "sub-1")).toBeNull();
    });

    it("replays a filed outcome instead of letting it be filed again", async () => {
      const env = mk();
      await recordSubmission(env, mintTenantId("t"), "sub-1", { issueUrl: "https://tracker/1" });
      expect(await recallSubmission(env, mintTenantId("t"), "sub-1")).toEqual({ issueUrl: "https://tracker/1" });
    });

    // The isolate died, or the deadline passed, between starting and recording. It MAY have been
    // filed, so the answer is "we cannot confirm" rather than filing again.
    it("answers a pending attempt conservatively", async () => {
      const env = mk();
      await markPending(env, mintTenantId("t"), "sub-1");
      expect(await recallSubmission(env, mintTenantId("t"), "sub-1")).toEqual({ maybeFiled: true });
    });

    it("replays a could-not-confirm outcome as could-not-confirm", async () => {
      const env = mk();
      await recordSubmission(env, mintTenantId("t"), "sub-1", { maybeFiled: true });
      expect(await recallSubmission(env, mintTenantId("t"), "sub-1")).toEqual({ maybeFiled: true });
    });

    // A definite refusal created nothing. Leaving the record would turn a transient upstream 503
    // into a permanently un-submittable report, which is worse than the duplicate being prevented.
    it("forgets a definite refusal so a real retry can succeed", async () => {
      const env = mk();
      await markPending(env, mintTenantId("t"), "sub-1");
      await forgetSubmission(env, mintTenantId("t"), "sub-1");
      expect(await recallSubmission(env, mintTenantId("t"), "sub-1")).toBeNull();
    });

    it("keeps tenants apart", async () => {
      const env = mk();
      await recordSubmission(env, mintTenantId("a"), "sub-1", { issueUrl: "https://tracker/a" });
      expect(await recallSubmission(env, mintTenantId("b"), "sub-1"), "one tenant saw another's submission")
        .toBeNull();
    });

    // Not knowing must let the submission proceed. The cost is the duplicate this prevents, in the
    // window where storage is also down; the opposite refuses someone's report because a cache was
    // unavailable.
    it("fails open when the store throws", async () => {
      const env = { CONFIG: { get() { throw new Error("kv down"); } } } as unknown as Env;
      expect(await recallSubmission(env, mintTenantId("t"), "sub-1")).toBeNull();
    });

    it("never throws out of a write", async () => {
      const env = { CONFIG: { put() { throw new Error("kv down"); } } } as unknown as Env;
      await expect(markPending(env, mintTenantId("t"), "sub-1")).resolves.toBeUndefined();
    });
  },
);

describe("the record expires", () => {
  it("sets a TTL on Workers rather than keeping it forever", async () => {
    const env = workers();
    await recordSubmission(env, mintTenantId("t"), "sub-1", { issueUrl: "u" });
    const ttl = [...env.CONFIG._ttls.values()][0];
    expect(ttl, "no TTL: the store grows without bound").toBeGreaterThan(0);
    expect(ttl, "kept longer than a reporter's session could plausibly last")
      .toBeLessThanOrEqual(60 * 60 * 48);
  });

  it("expires on the self-host too, where there is no TTL to set", async () => {
    const env = selfHost();
    const t0 = 1_000_000;
    await recordSubmission(env, mintTenantId("t"), "sub-1", { issueUrl: "u" }, t0);
    expect(await recallSubmission(env, mintTenantId("t"), "sub-1", t0 + 1000)).toEqual({ issueUrl: "u" });
    // A day and a second later.
    expect(await recallSubmission(env, mintTenantId("t"), "sub-1", t0 + 60 * 60 * 24 * 1000 + 1000),
      "the in-process map never forgets, so a long-running self-host grows forever").toBeNull();
  });
});
