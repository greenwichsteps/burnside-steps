import { describe, it, expect, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import {
  writeProject, addConnection, keysNamedByTenant, indexOAuthConnection, unindexTenantOAuthConnections,
  listOAuthConnections, invalidateConfigCache,
} from "../src/config-store";
import { recordLastFeedback, recordLastFailure, feedbackKey, failureKey } from "../src/last-feedback";
import { mintTenantId, requireConfigStore } from "../src/storage";
import type { Env } from "../src/types";

// What a host serving several tenants uses to remove one tenant's data: the keys its records name,
// which a lagging `list` can miss, and its entries in the default store's sign-in index.

const env = (kv = fakeKV()) => ({ CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env);
const T = mintTenantId("t1");
const isRecord = (k: string) => k.startsWith("project:") || k.startsWith("integration:");

beforeEach(() => invalidateConfigCache());

describe("keysNamedByTenant", () => {
  // Every key written through the function that writes it in production, so a key whose name is
  // built differently here than by its writer shows up as a difference.
  it("names every key the tenant's projects and sign-ins point at", async () => {
    const e = env();
    await writeProject(e, "acme", { teamId: "team", origins: ["https://acme.com", "https://www.acme.com"] }, T);
    await recordLastFeedback(e, T, "acme");
    await recordLastFailure(e, T, "acme");
    const oauth = { refreshToken: "r", accessExpiresAt: 1, refreshIssuedAt: 1, userId: "user/1", orgId: "org:1" };
    await addConnection(e, "linear", { token: "lin_oauth_x", oauth, notDefault: true }, T);
    await addConnection(e, "github", { token: "ghp_x" }, T);

    const all = await requireConfigStore(e, T).list("");
    // `recent-writes` is the KV store's own note of what it just wrote, not a key a record names.
    const pointedAt = all.filter((k) => !isRecord(k) && k !== "recent-writes");
    expect(pointedAt.some((k) => k.startsWith("origin:")) && pointedAt.some((k) => k.startsWith("linear-signin:")), "control: the writers wrote what this names").toBe(true);
    expect((await keysNamedByTenant(e, T, all.filter(isRecord))).sort()).toEqual(pointedAt.sort());
  });

  it("names no key that no record points at", async () => {
    const e = env();
    expect(await keysNamedByTenant(e, T, [])).toEqual([]);
  });

  it("names only the keys its id gives when a record cannot be read, rather than failing", async () => {
    const e = env(fakeKV({ "t1/project:bad": "{not json" }));
    expect((await keysNamedByTenant(e, T, ["project:bad"])).sort()).toEqual([failureKey("bad"), feedbackKey("bad")].sort());
  });
});

describe("unindexTenantOAuthConnections", () => {
  it("removes the tenant's own sign-in index entries and no other tenant's", async () => {
    const e = env();
    await indexOAuthConnection(e, T, "aaaaaaaaaa");
    await indexOAuthConnection(e, T, "bbbbbbbbbb");
    // "t1" is a prefix of "t10", whose entry stays.
    await indexOAuthConnection(e, mintTenantId("t10"), "cccccccccc");
    await indexOAuthConnection(e, mintTenantId("t2"), "dddddddddd");
    expect((await listOAuthConnections(e)).length, "control: every entry was indexed").toBe(4);

    await unindexTenantOAuthConnections(e, T);
    expect((await listOAuthConnections(e)).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { tenantId: "t10", id: "cccccccccc" },
      { tenantId: "t2", id: "dddddddddd" },
    ]);
  });
});
