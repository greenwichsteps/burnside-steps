import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index";
import { invalidateConfigCache } from "../src/config-store";
import { fakeKV } from "./helpers/fakeKV";
import { writeProject } from "../src/config-store";
import { DEFAULT_TENANT, mintTenantId } from "../src/storage";
import { handleWidgetConfig } from "../src/ingress";
import type { ResolveEntitlements } from "../src/entitlements";
import type { Env } from "../src/types";
import { everything, locked } from "./helpers/entitlements";

const ctx = {} as ExecutionContext;
const env = (over: Record<string, unknown> = {}) =>
  ({ LINEAR_TOKEN: "", PROJECT_MAP: { demo: { teamId: "t", origins: ["https://ok.com"] }, ...over } } as unknown as Env);
const get = (project: string, origin: string, e: Env = env()) =>
  worker.fetch(new Request(`https://relay.dev/api/widget-config?project=${project}`, { headers: { Origin: origin } }), e, ctx);

beforeEach(() => invalidateConfigCache());

describe("GET /api/widget-config", () => {
  it("returns tags:[] for a valid project with no tags, with CORS (the badge shows)", async () => {
    const r = await get("demo", "https://ok.com");
    expect(r.status).toBe(200);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://ok.com");
    expect(await r.json()).toEqual({ removeBranding: false, tags: [], keyParam: "burnside" });
  });
  it("returns the project's tag vocabulary", async () => {
    const e = env({ demo: { teamId: "t", origins: ["https://ok.com"], tags: [{ id: "bug", name: "Bug" }] } });
    const r = await get("demo", "https://ok.com", e);
    expect(await r.json()).toEqual({ removeBranding: false, tags: [{ id: "bug", name: "Bug" }], keyParam: "burnside" });
  });
  it("403 for a disallowed origin", async () => {
    expect((await get("demo", "https://evil.com")).status).toBe(403);
  });
  it("403 for an unknown project", async () => {
    expect((await get("ghost", "https://ok.com")).status).toBe(403);
  });
});


// The widget cannot extract the key without knowing which parameter carries it, and the
// operator can rename it. Published here rather than baked into the embed snippet so that embeds
// already pasted into customer pages keep working without being re-pasted.
//
// The NAME is not the secret -- the value is, and the operator hands the name out in every keyed
// link they share. This endpoint is origin-gated and returns 403 to anyone else, so it exposes
// nothing a visitor with a keyed link does not already have.
describe("widget-config publishes the key parameter name", () => {
  const project = (over: Record<string, unknown> = {}) =>
    env({ acme: { teamId: "t", origins: ["https://acme.com"], ...over } });

  it("returns the project's configured parameter name", async () => {
    const res = await get("acme", "https://acme.com", project({ keyParam: "letmein" }));
    expect((await res.json() as { keyParam?: string }).keyParam).toBe("letmein");
  });

  it("returns the default when the project has not set one, so the widget never has to guess", async () => {
    const res = await get("acme", "https://acme.com", project());
    expect((await res.json() as { keyParam?: string }).keyParam).toBe("burnside");
  });

  it("never returns the key itself", async () => {
    const body = await (await get("acme", "https://acme.com", project({ accessKey: "s3cr3t-access-key-value" }))).text();
    expect(body).not.toContain("s3cr3t-access-key-value");
  });
});

/**
 * This response carries the badge switch (`removeBranding`) on the same cache clock as `tags` and
 * `theme`. The badge flips once, at a moment the operator is watching: they turn it off, reload
 * their own site to see it gone, and their own browser has cached the answer from before. No
 * server-side purge can reach that copy, so the only bound is this max-age.
 *
 * No widget-config answer carries a ticket, so this cached form holds on every deployment, whether
 * or not it signs tickets.
 */
describe("how long the badge can outlive the switch that removed it", () => {
  const cc = async () => (await get("demo", "https://ok.com")).headers.get("Cache-Control") ?? "";

  it("bounds the stale window at a minute", async () => {
    expect(await cc(), "an operator who turned the badge off watches it for longer than a minute").toContain("max-age=60");
  });

  // The tail, and the reason max-age alone is not the whole story. swr serves the stale answer
  // to the first visitor PAST the window, so on a quiet site the practical tail is far longer
  // than the window.
  it("carries no stale-while-revalidate, so the window is the whole window", async () => {
    expect(await cc(), "the first visitor after the window still gets the earlier answer")
      .not.toContain("stale-while-revalidate");
  });

  // Still cached: uncached, this costs a Worker invocation and a config read on every page view of
  // every customer site, scaling with their traffic rather than their feedback volume. A minute
  // keeps almost all of that saving; no-store would give it all back.
  it("is still cacheable, so the cache's saving is not thrown away", async () => {
    expect(await cc()).toContain("public");
    expect(await cc(), "no-store would restore the per-page-view invocation the cache removes").not.toContain("no-store");
  });
});

// The badge is a per-project switch: it hides only when the project asks (`hideBadge`)
// AND the plan allows it (`removeBranding` entitlement). Self-hosted is entitled to everything, so
// without the project half every self-hosted widget would lose its badge by default.
describe("widget-config badge switch", () => {
  const origin = "https://a.com";
  const cfgReq = () => new Request("https://relay.dev/api/widget-config?project=acme", { headers: { Origin: origin } });
  const kvEnv = () => ({ CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env);
  const read = async (r: Response) => {
    expect(r.status, "control: the project resolved").toBe(200);
    return ((await r.json()) as { removeBranding: boolean }).removeBranding;
  };
  // Through the relay's own router, so the plan is the one a self-hosted relay passes.
  const selfHosted = async (e: Env) => read(await worker.fetch(cfgReq(), e, ctx));
  const hosted = async (e: Env, plan: ResolveEntitlements) => read(await handleWidgetConfig(cfgReq(), e, mintTenantId("t1"), plan));

  it("shows the badge by default on a self-hosted relay", async () => {
    const e = kvEnv();
    await writeProject(e, "acme", { teamId: "t", origins: [origin] }, DEFAULT_TENANT);
    expect(await selfHosted(e), "a self-hoster who never touched the setting lost the badge").toBe(false);
  });

  it("hides the badge when the project says so and the plan allows it", async () => {
    const e = kvEnv();
    await writeProject(e, "acme", { teamId: "t", origins: [origin], hideBadge: true }, DEFAULT_TENANT);
    expect(await selfHosted(e)).toBe(true);
  });

  it("a plan that does not allow hiding keeps the badge even with hideBadge stored", async () => {
    const e = kvEnv();
    await writeProject(e, "acme", { teamId: "t", origins: [origin], hideBadge: true }, mintTenantId("t1"));
    expect(await hosted(e, locked), "the plan does not allow hiding, so the stored flag must not win").toBe(false);
  });

  it("a plan that allows hiding hides it when the project asks", async () => {
    const e = kvEnv();
    await writeProject(e, "acme", { teamId: "t", origins: [origin], hideBadge: true }, mintTenantId("t1"));
    expect(await hosted(e, everything)).toBe(true);
  });

  it("a plan that allows hiding keeps the badge when the project did not ask", async () => {
    const e = kvEnv();
    await writeProject(e, "acme", { teamId: "t", origins: [origin] }, mintTenantId("t1"));
    expect(await hosted(e, everything)).toBe(false);
  });

  // The plan is resolved only for a request the origin check admits: a refused origin costs the
  // host's resolver nothing.
  it("resolves no plan for a refused origin", async () => {
    const e = kvEnv();
    await writeProject(e, "acme", { teamId: "t", origins: ["https://elsewhere.com"] }, mintTenantId("t1"));
    let asked = 0;
    const r = await handleWidgetConfig(cfgReq(), e, mintTenantId("t1"), () => { asked++; return everything(); });
    expect(r.status, "control: the origin was refused").toBe(403);
    expect(asked).toBe(0);
  });
});
