import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { fakeKV } from "./helpers/fakeKV";
import * as store from "../src/config-store";
import type { Env, ProjectConfig } from "../src/types";
import { mintTenantId } from "../src/storage";

const P: ProjectConfig = { teamId: "t1", origins: ["https://a.com"] };
function env(over: Partial<Env> = {}): Env {
  return { LINEAR_TOKEN: "env-token", PROJECT_MAP: { demo: P }, ...over } as Env;
}
beforeEach(() => store.invalidateConfigCache());

describe("config-store", () => {
  it("falls back to env when KV is empty", async () => {
    const e = env({ CONFIG: fakeKV() as unknown as KVNamespace });
    expect((await store.getProjectConfig(e, "demo", DEFAULT_TENANT))?.teamId).toBe("t1");
    expect(await store.getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("env-token");
  });
  it("prefers KV over env once a project exists", async () => {
    const kv = fakeKV({ "project:demo": JSON.stringify({ teamId: "t2", origins: ["https://b.com"] }) });
    const e = env({ CONFIG: kv as unknown as KVNamespace });
    expect((await store.getProjectConfig(e, "demo", DEFAULT_TENANT))?.teamId).toBe("t2");
    expect(await store.originInAnyProject(e, "https://b.com", DEFAULT_TENANT)).toBe(true);
    expect(await store.originInAnyProject(e, "https://a.com", DEFAULT_TENANT)).toBe(false);
  });
  it("reads the Linear token from KV when set", async () => {
    const kv = fakeKV({ "integration:linear": JSON.stringify({ token: "kv-token", addedAt: 1 }) });
    expect(await store.getConnectionToken(env({ CONFIG: kv as unknown as KVNamespace }), "linear", undefined, DEFAULT_TENANT)).toBe("kv-token");
  });
  it("writeProject persists and invalidates the cache", async () => {
    const kv = fakeKV({ "project:x": JSON.stringify({ teamId: "old", origins: [] }) });
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });
    expect((await store.getProjectConfig(e, "x", DEFAULT_TENANT))?.teamId, "control: the old value is read, and cached").toBe("old");
    await store.writeProject(e, "x", { teamId: "tx", origins: [] }, DEFAULT_TENANT);
    expect(kv._map.get("project:x"), "not persisted").toContain('"tx"');
    expect((await store.getProjectConfig(e, "x", DEFAULT_TENANT))?.teamId, "the cache still answers the old value").toBe("tx");
  });
  it("importEnv seeds KV from env config", async () => {
    const kv = fakeKV();
    const e = env({ CONFIG: kv as unknown as KVNamespace });
    const r = await store.importEnv(e, DEFAULT_TENANT);
    expect(r).toEqual({ projects: 1, token: true });
    expect(kv._map.get("project:demo")).toContain("t1");
    expect(kv._map.get("integration:linear")).toContain("env-token");
  });
  it("caches within the TTL and reloads after invalidate", async () => {
    const kv = fakeKV({ "project:demo": JSON.stringify(P) });
    const e = env({ CONFIG: kv as unknown as KVNamespace });
    await store.getProjectConfig(e, "demo", DEFAULT_TENANT);
    kv._map.set("project:demo", JSON.stringify({ teamId: "t9", origins: [] }));
    expect((await store.getProjectConfig(e, "demo", DEFAULT_TENANT))?.teamId).toBe("t1"); // cached
    store.invalidateConfigCache();
    expect((await store.getProjectConfig(e, "demo", DEFAULT_TENANT))?.teamId).toBe("t9");
  });
  // The cap works either way, so a test that only checked "the map stays at
  // CACHE_MAX" would pass on FIFO too. What distinguishes LRU is WHICH key goes. `hot` is the
  // first INSERTED but the most recently USED, so under FIFO it is evicted and under LRU it
  // survives. Both directions are asserted, since either one alone would let FIFO code pass.
  it("evicts the least recently used tenant, not the first inserted", async () => {
    const orig = JSON.stringify({ teamId: "orig", origins: [] });
    const kv = fakeKV({ "hot/project:demo": orig, "cold/project:demo": orig });
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });

    // Through listProjects, which is the one caller that resolves a whole tenant. getProjectConfig
    // has its own keyed cache, so it doesn't exercise this one.
    const read = (tenant: string) => store.listProjects(e, mintTenantId(tenant));
    await read("hot");   // inserted 1st
    await read("cold");  // inserted 2nd
    for (let i = 0; i < store.CACHE_MAX - 2; i++) await read(`fill${i}`);
    await read("hot");   // a HIT: now the most recently used
    await read("evict"); // one over the cap, forcing an eviction

    // A re-read is only observable if the entry was actually dropped, so change what KV returns.
    kv._map.set("hot/project:demo", JSON.stringify({ teamId: "fresh", origins: [] }));
    kv._map.set("cold/project:demo", JSON.stringify({ teamId: "fresh", origins: [] }));

    expect((await read("hot")).get("demo")?.teamId).toBe("orig");   // still cached
    expect((await read("cold")).get("demo")?.teamId).toBe("fresh"); // was evicted
  });

  // A hit must not extend the TTL, only the recency ordering. Re-inserting the entry to reorder
  // the Map is exactly the operation that could refresh `at` by accident.
  it("re-reading within the TTL does not extend it", async () => {
    const kv = fakeKV({ "project:demo": JSON.stringify({ teamId: "orig", origins: [] }) });
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });
    await store.loadConfig(e, DEFAULT_TENANT, 0);
    kv._map.set("project:demo", JSON.stringify({ teamId: "fresh", origins: [] }));
    await store.loadConfig(e, DEFAULT_TENANT, 59_000); // a hit, 1s before expiry
    expect((await store.loadConfig(e, DEFAULT_TENANT, 61_000)).projects.get("demo")?.teamId).toBe("fresh");
  });

  it("reads projects across multiple KV list pages", async () => {
    const data = new Map<string, string>([
      ["project:a", JSON.stringify({ teamId: "ta", origins: [] })],
      ["project:b", JSON.stringify({ teamId: "tb", origins: [] })],
      ["project:c", JSON.stringify({ teamId: "tc", origins: [] })],
    ]);
    const pages = [["project:a"], ["project:b", "project:c"]];
    const kv = {
      async get(key: string) { return data.get(key) ?? null; },
      async list({ cursor }: { prefix?: string; cursor?: string } = {}) {
        const idx = cursor ? Number(cursor) : 0;
        const keys = pages[idx]!.map((name) => ({ name }));
        return idx >= pages.length - 1
          ? { keys, list_complete: true, cursor: "" }
          : { keys, list_complete: false, cursor: String(idx + 1) };
      },
    };
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });
    const projects = await store.listProjects(e, DEFAULT_TENANT);
    expect(projects.size).toBe(3);
    expect(projects.get("a")?.teamId).toBe("ta");
    expect(projects.get("c")?.teamId).toBe("tc");
  });
  it("skips a corrupt record without dropping the others", async () => {
    const kv = fakeKV({
      "project:good": JSON.stringify({ teamId: "tg", origins: [] }),
      "project:bad": "{not json",
    });
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });
    const projects = await store.listProjects(e, DEFAULT_TENANT);
    expect(projects.get("good")?.teamId).toBe("tg");
    expect(projects.has("bad")).toBe(false);
  });
  it("stores and reads a GitHub instance token, masked in meta", async () => {
    const kv = fakeKV();
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });
    await store.addConnection(e, "github", { token: "ghp_abcdEFGH1234" }, DEFAULT_TENANT);
    expect(await store.getConnectionToken(e, "github", undefined, DEFAULT_TENANT)).toBe("ghp_abcdEFGH1234");
    expect(await store.listConnections(e, "github", DEFAULT_TENANT)).toEqual([{ id: "default", kind: "key", last4: "1234", addedAt: expect.any(Number) }]);
  });
  it("stores and reads a GitLab instance token, masked in meta", async () => {
    const kv = fakeKV();
    const e = env({ CONFIG: kv as unknown as KVNamespace, PROJECT_MAP: {} });
    await store.addConnection(e, "gitlab", { token: "glpat-abcd1234WXYZ" }, DEFAULT_TENANT);
    expect(await store.getConnectionToken(e, "gitlab", undefined, DEFAULT_TENANT)).toBe("glpat-abcd1234WXYZ");
    expect(await store.listConnections(e, "gitlab", DEFAULT_TENANT)).toHaveLength(1);
  });
  it("reports not-configured when no GitHub token is set", async () => {
    const e = env({ CONFIG: fakeKV() as unknown as KVNamespace, PROJECT_MAP: {} });
    expect(await store.getConnectionToken(e, "github", undefined, DEFAULT_TENANT)).toBeUndefined();
    expect(await store.listConnections(e, "github", DEFAULT_TENANT)).toEqual([]);
  });
});

describe("hasEnvConfig", () => {
  it("is true when PROJECT_MAP has entries", () => {
    const env = { PROJECT_MAP: { demo: { teamId: "t", origins: [] } }, LINEAR_TOKEN: "" } as unknown as Env;
    expect(store.hasEnvConfig(env)).toBe(true);
  });
  it("is true when LINEAR_TOKEN is set", () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "lin_x" } as unknown as Env;
    expect(store.hasEnvConfig(env)).toBe(true);
  });
  it("is false when neither is present", () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
    expect(store.hasEnvConfig(env)).toBe(false);
  });
});
