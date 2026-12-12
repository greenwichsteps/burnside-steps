import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { fakeKV } from "./helpers/fakeKV";
import { writeProject, invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import type { ResolveEntitlements } from "../src/entitlements";
import { handleWidgetConfig } from "../src/ingress";
import { everything, locked } from "./helpers/entitlements";

// The plan comes from the resolver the caller passes, so each case passes the one it is about:
// `everything` allows theming and badge removal, `locked` allows neither.

const env = () => ({ CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env);
const cfgReq = (projectId: string, origin = "https://a.com") =>
  new Request(`https://relay.dev/api/widget-config?project=${projectId}`, { headers: { Origin: origin } });

const UNENTITLED = locked;
const ENTITLED = everything;

type Body = { removeBranding: boolean; tags: unknown[]; theme?: { accent: string } };

beforeEach(() => { invalidateConfigCache(); });
afterEach(() => vi.unstubAllGlobals());

async function configFor(ent: ResolveEntitlements, theme?: { accent: string }, hideBadge = false): Promise<Body> {
  const e = env();
  await writeProject(e, "acme", { teamId: "T", origins: ["https://a.com"], ...(theme ? { theme } : {}), ...(hideBadge ? { hideBadge: true } : {}) }, DEFAULT_TENANT);
  return await (await handleWidgetConfig(cfgReq("acme"), e, DEFAULT_TENANT, ent)).json() as Body;
}

describe("widget-config theming", () => {
  it("returns the theme when the project has one and theming is entitled", async () => {
    expect((await configFor(ENTITLED, { accent: "#0a2540" })).theme).toEqual({ accent: "#0a2540" });
  });

  it("omits the theme when theming is not entitled", async () => {
    expect((await configFor(UNENTITLED, { accent: "#0a2540" })).theme).toBeUndefined();
  });

  it("omits the theme when the project has none", async () => {
    expect((await configFor(ENTITLED)).theme).toBeUndefined();
  });

  it("still returns removeBranding and tags in both cases", async () => {
    // The badge hides only when the project asks AND the plan allows it.
    const entitled = await configFor(ENTITLED, { accent: "#0a2540" }, true);
    expect(entitled.removeBranding).toBe(true);
    expect(Array.isArray(entitled.tags)).toBe(true);
    expect((await configFor(UNENTITLED, { accent: "#0a2540" }, true)).removeBranding).toBe(false);
  });

  // Omission is the gate, not deletion. An operator whose plan lapses and is
  // renewed gets their accent back rather than discovering it was thrown away.
  it("preserves a stored theme across an unentitled read", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "T", origins: ["https://a.com"], theme: { accent: "#0a2540" } }, DEFAULT_TENANT);

    expect((await (await handleWidgetConfig(cfgReq("acme"), e, DEFAULT_TENANT, UNENTITLED)).json() as Body).theme).toBeUndefined();

    invalidateConfigCache();
    expect((await (await handleWidgetConfig(cfgReq("acme"), e, DEFAULT_TENANT, ENTITLED)).json() as Body).theme).toEqual({ accent: "#0a2540" });
  });
});
