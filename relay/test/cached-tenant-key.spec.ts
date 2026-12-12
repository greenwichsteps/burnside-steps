import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { cachedTenantKey, invalidateConfigCache, loadConfig, writeProject } from "../src/config-store";
import { mintTenantId, requireConfigStore } from "../src/storage";
import type { Env } from "../src/types";

// A host's own per-tenant key, read on a hot path. It is read by the tenant load the relay already
// caches, so reading it on every request costs no storage read of its own.

const flag = cachedTenantKey("host:flag");
const T1 = mintTenantId("t1");
const T2 = mintTenantId("t2");
const kvEnv = () => {
  const kv = fakeKV();
  const get = vi.spyOn(kv, "get");
  return { env: { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env, get };
};
const put = (env: Env, tenant: typeof T1, value: string) => requireConfigStore(env, tenant).put("host:flag", value);

beforeEach(() => invalidateConfigCache());

describe("cachedTenantKey", () => {
  it("answers the stored value, and undefined when the key is unset", async () => {
    const { env } = kvEnv();
    expect(await flag(env, T1)).toBeUndefined();
    await put(env, T1, "on");
    invalidateConfigCache(T1);
    expect(await flag(env, T1)).toBe("on");
  });

  it("is served from the tenant's cached load, not from the store on every read", async () => {
    const { env, get } = kvEnv();
    await put(env, T1, "on");
    get.mockClear();
    expect(await flag(env, T1)).toBe("on");
    const afterFirst = get.mock.calls.length;
    expect(afterFirst, "control: the first read went to the store").toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) await flag(env, T1);
    expect(get.mock.calls.length, "a read went to the store").toBe(afterFirst);
  });

  it("comes in the same load as the projects, so a loaded tenant answers without a read", async () => {
    const { env, get } = kvEnv();
    await put(env, T1, "on");
    await loadConfig(env, T1);
    get.mockClear();
    expect(await flag(env, T1)).toBe("on");
    expect(get.mock.calls.length).toBe(0);
  });

  // The cache is the tenant's, so whatever invalidates the tenant's config refreshes the key too,
  // and a writer of the key invalidates it the same way.
  it("is refreshed by invalidateConfigCache and by the relay's own writes", async () => {
    const { env } = kvEnv();
    await put(env, T1, "on");
    expect(await flag(env, T1)).toBe("on");
    await put(env, T1, "off");
    expect(await flag(env, T1), "control: an uninvalidated write waits for the cache").toBe("on");
    invalidateConfigCache(T1);
    expect(await flag(env, T1)).toBe("off");
    await put(env, T1, "on");
    await writeProject(env, "acme", { teamId: "t", origins: ["https://a.com"] }, T1);
    expect(await flag(env, T1)).toBe("on");
  });

  it("keeps tenants apart", async () => {
    const { env } = kvEnv();
    await put(env, T1, "on");
    expect(await flag(env, T1), "control: the key is set for one tenant").toBe("on");
    expect(await flag(env, T2)).toBeUndefined();
  });

  it("answers undefined for a deployment with no config store", async () => {
    expect(await flag({ PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env, T1)).toBeUndefined();
  });
});
