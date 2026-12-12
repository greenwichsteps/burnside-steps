import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import {
  getProjectConfig, listProjects, writeProject, deleteProject, invalidateConfigCache, CACHE_MAX,
} from "../src/config-store";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env, ProjectConfig } from "../src/types";
import { mintTenantId } from "../src/storage";

// Reading ONE project's config must not resolve the whole tenant: a KV `list` plus a `get` per
// project and more besides, concurrently and uncapped. That runs on /api/gate and on /api/submit
// and on /api/widget-config, and `maxProjects` can be `Infinity`, so past Cloudflare's
// subrequest ceiling the unauthenticated per-page-view path would fail outright rather than
// merely slowing.

const T = mintTenantId("t1");
const cfg = (over: Partial<ProjectConfig> = {}): ProjectConfig => ({ teamId: "team", origins: ["https://a.com"], ...over });

function env() {
  const kv = fakeKV();
  const get = vi.spyOn(kv, "get");
  const list = vi.spyOn(kv, "list");
  return { e: { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env, get, list };
}

async function seeded(n: number) {
  const { e, get, list } = env();
  for (let i = 0; i < n; i++) await writeProject(e, `p${i}`, cfg(), T);
  get.mockClear();
  list.mockClear();
  return { e, get, list };
}

beforeEach(() => invalidateConfigCache());

describe("reading one project", () => {
  it("reads one key, not the whole tenant", async () => {
    const { e, get, list } = await seeded(20);

    expect(await getProjectConfig(e, "p7", T)).toMatchObject({ teamId: "team" });

    expect(list, "listing the tenant to answer a question about one project").not.toHaveBeenCalled();
    expect(get.mock.calls.length, "one keyed read is all this needs").toBe(1);
  });

  it("does not go back to the store while the answer is fresh", async () => {
    const { e, get } = await seeded(5);
    await getProjectConfig(e, "p1", T);
    const afterFirst = get.mock.calls.length;

    for (let i = 0; i < 20; i++) await getProjectConfig(e, "p1", T);

    expect(get.mock.calls.length).toBe(afterFirst);
  });

  // The origins list is an allow-list. A cache that outlives an edit to it is a security problem,
  // not a staleness one.
  it("sees a write immediately", async () => {
    const { e } = await seeded(3);
    expect((await getProjectConfig(e, "p1", T))!.origins).toEqual(["https://a.com"]);
    await writeProject(e, "p1", cfg({ origins: ["https://b.com"] }), T);
    expect((await getProjectConfig(e, "p1", T))!.origins).toEqual(["https://b.com"]);
  });

  it("sees a delete immediately", async () => {
    const { e } = await seeded(3);
    expect(await getProjectConfig(e, "p1", T)).toBeTruthy();
    await deleteProject(e, "p1", T);
    expect(await getProjectConfig(e, "p1", T)).toBeUndefined();
  });

  it("keeps tenants apart", async () => {
    const { e } = env();
    await writeProject(e, "shared", cfg({ teamId: "one" }), mintTenantId("ta"));
    await writeProject(e, "shared", cfg({ teamId: "two" }), mintTenantId("tb"));
    expect((await getProjectConfig(e, "shared", mintTenantId("ta")))!.teamId).toBe("one");
    expect((await getProjectConfig(e, "shared", mintTenantId("tb")))!.teamId).toBe("two");
  });

  // Scoped invalidation, not a flush. One tenant saving a project must not send every other
  // tenant on the isolate back to the store: on a multi-tenant host that is the busy shared case.
  it("does not throw away another tenant's projects on a write", async () => {
    const { e, get } = env();
    await writeProject(e, "mine", cfg(), mintTenantId("ta"));
    await writeProject(e, "theirs", cfg(), mintTenantId("tb"));
    await getProjectConfig(e, "mine", mintTenantId("ta")); // now cached
    get.mockClear();

    await writeProject(e, "theirs", cfg({ teamId: "changed" }), mintTenantId("tb"));
    await getProjectConfig(e, "mine", mintTenantId("ta"));

    // Asserted per TENANT rather than as "no reads at all": writeProject reads its own project
    // first, to learn which origins the edit retires from the index. Reading tenant tb's own
    // record during tb's write is expected, and is not what this guards.
    const readsForTa = get.mock.calls.map(([k]) => String(k)).filter((k) => k.startsWith("ta/"));
    expect(readsForTa, "another tenant's write flushed this tenant's cache").toEqual([]);
  });

  it("answers for an unknown project without inventing one", async () => {
    const { e } = await seeded(3);
    expect(await getProjectConfig(e, "never-existed", T)).toBeUndefined();
  });

  // The self-host bootstrap: no project rows in the store at all, config comes from PROJECT_MAP.
  // A keyed read finds nothing there, so it has to fall back rather than report no project.
  it("still finds a project that only exists in PROJECT_MAP", async () => {
    const e = { CONFIG: fakeKV(), PROJECT_MAP: { demo: cfg({ teamId: "bootstrap" }) }, LINEAR_TOKEN: "" } as unknown as Env;
    expect((await getProjectConfig(e, "demo", DEFAULT_TENANT))!.teamId).toBe("bootstrap");
  });
});

describe("the per-project cache", () => {
  const orig = JSON.stringify({ teamId: "orig", origins: [] });

  // Mirrors the tenant cache's own eviction test in config-store.spec.ts, for the same reason:
  // oldest-first drops the FIRST project read, which on a hot isolate is likely the busiest one.
  it("evicts the least recently used project, not the first read", async () => {
    const seed: Record<string, string> = { "t1/project:hot": orig, "t1/project:cold": orig };
    for (let i = 0; i < CACHE_MAX; i++) seed[`t1/project:fill${i}`] = orig;
    const kv = fakeKV(seed);
    const e = { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;

    await getProjectConfig(e, "hot", T);   // read 1st
    await getProjectConfig(e, "cold", T);  // read 2nd
    for (let i = 0; i < CACHE_MAX - 2; i++) await getProjectConfig(e, `fill${i}`, T);
    await getProjectConfig(e, "hot", T);   // a HIT: now the most recently used
    await getProjectConfig(e, "fill999", T); // one over the cap

    kv._map.set("t1/project:hot", JSON.stringify({ teamId: "fresh", origins: [] }));
    kv._map.set("t1/project:cold", JSON.stringify({ teamId: "fresh", origins: [] }));

    expect((await getProjectConfig(e, "hot", T))?.teamId, "the busiest project was evicted").toBe("orig");
    expect((await getProjectConfig(e, "cold", T))?.teamId).toBe("fresh");
  });

  // Reordering the Map on a hit is exactly the operation that could refresh `at` by accident, and
  // an allow-list that never expires because it is popular is the wrong kind of cache.
  it("a hit refreshes recency but not the TTL", async () => {
    const kv = fakeKV({ "t1/project:demo": orig });
    const e = { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;

    await getProjectConfig(e, "demo", T, 1_000);
    kv._map.set("t1/project:demo", JSON.stringify({ teamId: "fresh", origins: [] }));
    await getProjectConfig(e, "demo", T, 30_000); // a hit, well inside the TTL

    expect((await getProjectConfig(e, "demo", T, 62_000))?.teamId, "the TTL was pushed out by a read").toBe("fresh");
  });
});

describe("listing every project", () => {
  // The fan-out is right for the admin panel, which genuinely wants them all. It is only wrong on
  // the per-request paths, and it must not be broken here.
  it("still returns all of them", async () => {
    const { e } = await seeded(6);
    expect([...(await listProjects(e, T)).keys()].sort()).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
  });
});
