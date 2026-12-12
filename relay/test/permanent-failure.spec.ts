// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleSubmit } from "../src/ingress";
import { isPermanent, PermanentError, MaybeFiledError } from "../src/destinations/outcome";
import { writeProject, invalidateConfigCache } from "../src/config-store";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";

/**
 * A destination whose credential is revoked returns 401 forever. Collapsing every destination
 * failure into one bit -- `maybeFiled`, which is about DUPLICATE RISK -- would make a permanent
 * refusal and a transient blip produce identical output: the reporter is told "Couldn't send. Try
 * again." and retries something that cannot work, and the operator, the only person who can fix
 * it, is never told at all.
 *
 * The relay knows: `status` is on the error. These assert it keeps that knowledge across the
 * boundary, in both directions:
 *
 *   - the response says `permanent` so the widget can stop promising a retry will help
 *   - `env.onDestinationFailure` fires so the operator's deployment can raise an alarm
 *
 * The hook is injected rather than imported, following `makeBlobStore` and `makeConfigStore`: the
 * relay has no business carrying an alerting stack, so a deployment that wants alerts supplies one.
 */

const RELAY = "https://relay.example.com";
const SITE = "https://acme.com";

const submitReq = () => {
  const f = new FormData();
  f.set("meta", JSON.stringify({ projectId: "demo", title: "bug", url: `${SITE}/`, viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0" }));
  return new Request(`${RELAY}/api/submit`, { method: "POST", body: f, headers: { Origin: SITE } });
};

let env: Env;
const setup = async (over: Partial<Env> = {}) => {
  env = { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "t", ...over } as unknown as Env;
  invalidateConfigCache();
  await writeProject(env, "demo", { teamId: "T", origins: [SITE] }, DEFAULT_TENANT);
  invalidateConfigCache();
};
beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

/** Linear answering with a status, through the real destination path. */
const linearReplies = (status: number) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })));

describe("classifying an upstream failure", () => {
  it("calls a refusal permanent", () => {
    expect(isPermanent(new PermanentError("nope"))).toBe(true);
  });

  // Anything not explicitly permanent stays retryable, which is the safe direction: telling
  // somebody to try again when they need not is a smaller harm than telling them not to bother
  // when it would have worked.
  it("does not call anything else permanent", () => {
    expect(isPermanent(new Error("boom"))).toBe(false);
    expect(isPermanent(new MaybeFiledError("maybe"))).toBe(false);
    expect(isPermanent(undefined)).toBe(false);
  });
});

describe("what the reporter is told", () => {
  it("marks a 401 permanent, so the widget can stop offering a retry", async () => {
    await setup();
    linearReplies(401);
    const res = await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(res.status).toBe(502);
    expect(await res.json(), "a revoked token is reported as worth retrying")
      .toMatchObject({ ok: false, permanent: true });
  });

  it("leaves a 503 retryable, because it is", async () => {
    await setup();
    linearReplies(503);
    const res = await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect((await res.json() as { permanent?: boolean }).permanent).toBeUndefined();
  });

  // 429 is a 4xx that says "later", not "never". Classifying it with the other 4xxs would tell a
  // reporter to give up during a rate-limit window that clears in a minute.
  it("leaves a 429 retryable despite being a 4xx", async () => {
    await setup();
    linearReplies(429);
    const res = await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect((await res.json() as { permanent?: boolean }).permanent).toBeUndefined();
  });
});

describe("what the operator is told", () => {
  it("fires the hook when a destination fails", async () => {
    const calls: unknown[] = [];
    await setup({ onDestinationFailure: (i: unknown) => { calls.push(i); } } as Partial<Env>);
    linearReplies(401);
    await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(calls, "a broken destination raised nothing for the operator").toHaveLength(1);
    expect(calls[0]).toMatchObject({ projectId: "demo", permanent: true });
  });

  it("names the project, because an operator with several cannot act on 'submissions are failing'", async () => {
    const calls: { projectId?: string }[] = [];
    await setup({ onDestinationFailure: (i: never) => { calls.push(i); } } as Partial<Env>);
    linearReplies(401);
    await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(calls[0]?.projectId).toBe("demo");
  });

  it("fires for a transient failure too, so a sustained outage is visible", async () => {
    const calls: { permanent?: boolean }[] = [];
    await setup({ onDestinationFailure: (i: never) => { calls.push(i); } } as Partial<Env>);
    linearReplies(503);
    await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.permanent, "a blip must be distinguishable from a revoked token").toBe(false);
  });

  it("does not fire when the submission succeeds", async () => {
    const calls: unknown[] = [];
    await setup({ onDestinationFailure: (i: unknown) => { calls.push(i); } } as Partial<Env>);
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "u" } } } }), { status: 200 })));
    const res = await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(res.status).toBe(200);
    expect(calls, "a successful report alerted the operator").toHaveLength(0);
  });

  // Alerting is never allowed to be the reason a report fails.
  it("still answers the reporter when the hook throws", async () => {
    await setup({ onDestinationFailure: () => { throw new Error("alerting is down"); } } as Partial<Env>);
    linearReplies(401);
    const res = await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(res.status, "a failing alert channel turned a 502 into a crash").toBe(502);
  });

  it("works with no hook configured, which is every self-host", async () => {
    await setup();
    linearReplies(401);
    const res = await handleSubmit(submitReq(), env, SITE, {}, DEFAULT_TENANT);
    expect(res.status).toBe(502);
  });
});
