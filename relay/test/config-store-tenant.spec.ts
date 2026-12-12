import { describe, it, expect, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import * as store from "../src/config-store";
import type { Env, ProjectConfig } from "../src/types";
import { mintTenantId } from "../src/storage";

const env = (kv = fakeKV()) => ({ CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env);
const P = (teamId: string): ProjectConfig => ({ teamId, origins: [] });
beforeEach(() => store.invalidateConfigCache());

describe("tenant isolation", () => {
  it("keeps two tenants' projects separate for the same id", async () => {
    const e = env();
    await store.writeProject(e, "acme", P("t1team"), mintTenantId("t1"));
    await store.writeProject(e, "acme", P("t2team"), mintTenantId("t2"));
    expect((await store.getProjectConfig(e, "acme", mintTenantId("t1")))?.teamId).toBe("t1team");
    expect((await store.getProjectConfig(e, "acme", mintTenantId("t2")))?.teamId).toBe("t2team");
  });
  it("does not leak a project across tenants", async () => {
    const e = env();
    await store.writeProject(e, "solo", P("only1"), mintTenantId("t1"));
    expect(await store.getProjectConfig(e, "solo", mintTenantId("t2"))).toBeUndefined();
    expect([...(await store.listProjects(e, mintTenantId("t2"))).keys()]).toEqual([]);
  });
  it("a write to one tenant does not invalidate another tenant's cache", async () => {
    const kv = fakeKV();
    const e = env(kv);
    await store.writeProject(e, "p", P("t2orig"), mintTenantId("t2"));
    expect((await store.getProjectConfig(e, "p", mintTenantId("t2")))?.teamId).toBe("t2orig"); // primes t2 cache
    kv._map.set("t2/project:p", JSON.stringify(P("t2new"))); // mutate t2's physical key underneath the cache
    await store.writeProject(e, "other", P("t1x"), mintTenantId("t1")); // invalidates t1 only
    expect((await store.getProjectConfig(e, "p", mintTenantId("t2")))?.teamId).toBe("t2orig"); // t2 still cached (not reloaded)
    store.invalidateConfigCache(mintTenantId("t2"));
    expect((await store.getProjectConfig(e, "p", mintTenantId("t2")))?.teamId).toBe("t2new"); // now reloads
  });
});
