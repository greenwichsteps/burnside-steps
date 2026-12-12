// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleWidgetConfig, handleSubmit } from "../src/ingress";
import { everything } from "./helpers/entitlements";
import { handleGate } from "../src/gate";
import { writeProject, invalidateConfigCache } from "../src/config-store";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";

/**
 * A widget served from the relay's own origin must pass all three ingress gates.
 *
 * Browsers do not send `Origin` on a same-origin GET. A gate that reads the header and requires it
 * to be non-null rejects a same-origin request before the allow-list is ever consulted, and the
 * demo at `pnpm dev` would 403 on widget-config. A test that constructs its request by hand WITH an
 * Origin header cannot see that, so these use the shape a browser actually produces.
 *
 * This is NOT "allow a missing Origin". That would hand a submit ticket to anything that sends
 * no header, which is every script. It falls back to the request's OWN origin, so a same-origin
 * request is allowed only when the operator has listed the relay's origin on that project. It is an
 * opt-in through existing configuration rather than a new hole: a project listing only
 * `https://acme.com` still refuses a header-less caller.
 *
 * The three gates are asserted together because this is one property expressed three times, and
 * one gate passing would leave the demo submitting into a 403 at the next step.
 */

const RELAY = "https://relay.example.com";
const SITE = "https://acme.com";

let env: Env;
const setup = async (origins: string[]) => {
  env = {
    CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "t",
    SUBMIT_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    GATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
  } as unknown as Env;
  invalidateConfigCache();
  await writeProject(env, "demo", { teamId: "T", origins }, DEFAULT_TENANT);
  invalidateConfigCache();
  // So a submit that gets PAST the origin gate reaches a working destination and returns 200.
  // Without this it 502s on a real network call, and "not 403" would pass for the wrong reason.
  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "u" } } } }), { status: 200 })));
};
beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

/** A same-origin request: the browser sends no Origin at all. */
const configReq = (origin?: string) =>
  new Request(`${RELAY}/api/widget-config?project=demo`, origin ? { headers: { Origin: origin } } : {});
const gateReq = (origin?: string) =>
  new Request(`${RELAY}/api/gate`, {
    method: "POST", body: JSON.stringify({ projectId: "demo", key: "k" }),
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
  });
const submitReq = (origin?: string) => {
  const f = new FormData();
  f.set("meta", JSON.stringify({ projectId: "demo", title: "bug", url: `${RELAY}/`, viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0" }));
  return new Request(`${RELAY}/api/submit`, { method: "POST", body: f, ...(origin ? { headers: { Origin: origin } } : {}) });
};

describe("a widget on the relay's own origin", () => {
  it("gets its config when the relay origin is allow-listed", async () => {
    await setup([RELAY]);
    const res = await handleWidgetConfig(configReq(), env, DEFAULT_TENANT, everything);
    expect(res.status, "the documented `pnpm dev` demo path 403s").toBe(200);
  });

  it("passes the gate", async () => {
    await setup([RELAY]);
    const res = await handleGate(gateReq(), env, null, {}, DEFAULT_TENANT);
    // 200 specifically, not "anything but 403": `not 403` also passes on a 400, from a request
    // malformed enough never to reach the origin gate at all.
    expect(res.status).toBe(200);
  });

  it("can submit", async () => {
    await setup([RELAY]);
    const res = await handleSubmit(submitReq(), env, null, {}, DEFAULT_TENANT);
    expect(res.status, "config and gate would pass, then the submit 403s").toBe(200);
  });
});

describe("the fallback is an opt-in, not a hole", () => {
  /**
   * The case that decides whether this is safe. A header-less caller is NOT trusted; it is treated
   * as coming from the relay's own origin, which only helps if the operator put that origin on the
   * project. A project that lists only the customer's site still refuses it.
   */
  it("refuses a header-less caller when the relay origin is not listed", async () => {
    await setup([SITE]);
    const res = await handleWidgetConfig(configReq(), env, DEFAULT_TENANT, everything);
    expect(res.status, "any script sending no Origin now gets the project's config").toBe(403);
  });

  it("refuses it at submit too", async () => {
    await setup([SITE]);
    const res = await handleSubmit(submitReq(), env, null, {}, DEFAULT_TENANT);
    expect(res.status).toBe(403);
  });

  it("refuses it at the gate too", async () => {
    await setup([SITE]);
    const res = await handleGate(gateReq(), env, null, {}, DEFAULT_TENANT);
    expect(res.status).toBe(403);
  });
});

describe("cross-origin requests are unaffected by the fallback", () => {
  it("still allows a listed origin", async () => {
    await setup([SITE]);
    const res = await handleWidgetConfig(configReq(SITE), env, DEFAULT_TENANT, everything);
    expect(res.status).toBe(200);
  });

  it("still refuses an unlisted origin", async () => {
    await setup([SITE]);
    const res = await handleWidgetConfig(configReq("https://evil.example"), env, DEFAULT_TENANT, everything);
    expect(res.status).toBe(403);
  });

  // The Origin header wins when present. A browser always sends it on a cross-origin request, so a
  // page elsewhere can never have the relay's own allow-list entry applied to it; only a caller
  // that sends no header falls back. This pins the precedence so a later refactor cannot invert it.
  it("prefers the header over the request URL when both exist", async () => {
    await setup([RELAY]);
    const res = await handleWidgetConfig(configReq("https://evil.example"), env, DEFAULT_TENANT, everything);
    expect(res.status, "a forged cross-origin request was allowed by the relay's own entry").toBe(403);
  });
});
