import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_TENANT, mintTenantId } from "../src/storage";
import { fakeKV } from "./helpers/fakeKV";
import * as store from "../src/config-store";
import type { Env } from "../src/types";

function env(initial: Record<string, string> = {}, over: Partial<Env> = {}) {
  const kv = fakeKV(initial);
  return { e: { CONFIG: kv as unknown as KVNamespace, ...over } as Env, kv };
}
beforeEach(() => store.invalidateConfigCache());

describe("connections", () => {
  it("the bare integration:linear key is the connection `default`", async () => {
    const { e } = env({ "integration:linear": JSON.stringify({ token: "lin_aaaa1234" }) });
    expect(await store.listConnections(e, "linear", DEFAULT_TENANT)).toEqual([{ id: "default", kind: "key", last4: "1234" }]);
    expect(await store.getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_aaaa1234");
  });
  it("first add lands in default; later adds get a new id", async () => {
    const { e, kv } = env();
    const first = await store.addConnection(e, "linear", { token: "lin_one11111" }, DEFAULT_TENANT);
    expect(first.id).toBe("default");
    const second = await store.addConnection(e, "linear", { token: "lin_two22222", name: "Second" }, DEFAULT_TENANT);
    expect(second.id).toMatch(/^[a-z0-9]{10}$/);
    expect(second.name).toBe("Second");
    expect(kv._map.has(`integration:linear:${second.id}`)).toBe(true);
    expect(kv._map.has("integration:linear")).toBe(true);
  });
  it("an add never fills an empty default while others remain", async () => {
    const { e } = env();
    await store.addConnection(e, "linear", { token: "lin_one11111" }, DEFAULT_TENANT);
    await store.addConnection(e, "linear", { token: "lin_two22222" }, DEFAULT_TENANT);
    await store.removeConnection(e, "linear", "default", DEFAULT_TENANT);
    const third = await store.addConnection(e, "linear", { token: "lin_thr33333" }, DEFAULT_TENANT);
    expect(third.id).not.toBe("default");
    expect(await store.getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBeUndefined();
  });
  it("env key counts as the default connection", async () => {
    const { e } = env({}, { LINEAR_TOKEN: "lin_env0000" });
    expect(await store.listConnections(e, "linear", DEFAULT_TENANT)).toEqual([{ id: "default", kind: "key", fromEnv: true, last4: "0000" }]);
    const added = await store.addConnection(e, "linear", { token: "lin_add99999" }, DEFAULT_TENANT);
    expect(added.id).not.toBe("default");
  });
  it("replace on the env key stores default", async () => {
    const { e, kv } = env({}, { LINEAR_TOKEN: "lin_env0000" });
    expect(await store.updateConnection(e, "linear", "default", { token: "lin_new11111" }, DEFAULT_TENANT)).toBe(true);
    expect(kv._map.has("integration:linear")).toBe(true);
    const list = await store.listConnections(e, "linear", DEFAULT_TENANT);
    expect(list[0]).toMatchObject({ id: "default", last4: "1111", envFallback: true });
    expect(list[0]?.fromEnv).toBeUndefined();
  });
  it("updateConnection is false when absent", async () => {
    const { e } = env();
    expect(await store.updateConnection(e, "linear", "abcdefghij", { name: "x" }, DEFAULT_TENANT)).toBe(false);
  });
  it("a new connection is readable immediately", async () => {
    const { e } = env();
    await store.addConnection(e, "github", { token: "ghp_first" }, DEFAULT_TENANT);
    await store.getConnectionToken(e, "github", undefined, DEFAULT_TENANT);
    const added = await store.addConnection(e, "github", { token: "ghp_second" }, DEFAULT_TENANT);
    expect(await store.getConnectionToken(e, "github", added.id, DEFAULT_TENANT)).toBe("ghp_second");
    expect(await store.findConnectionByToken(e, "github", "ghp_second", DEFAULT_TENANT)).toBe(added.id);
    expect(await store.findConnectionByToken(e, "github", "nope", DEFAULT_TENANT)).toBeUndefined();
  });
  it("isConnectionId", () => {
    for (const ok of ["default", "abcdefghij"]) expect(store.isConnectionId(ok)).toBe(true);
    for (const bad of ["../x", "a:b", "ABCDEFGHIJ", "", "x".repeat(200), 1]) expect(store.isConnectionId(bad)).toBe(false);
  });
  it("summaries never carry the token", async () => {
    const { e } = env({}, { LINEAR_TOKEN: "lin_secretenv" });
    await store.addConnection(e, "linear", { token: "lin_secretadd" }, DEFAULT_TENANT);
    const s = JSON.stringify(await store.listConnections(e, "linear", DEFAULT_TENANT));
    expect(s).not.toContain("lin_secretenv");
    expect(s).not.toContain("lin_secretadd");
  });
  it("tenants are separate", async () => {
    const { e } = env();
    const a = mintTenantId("tenant-a"), b = mintTenantId("tenant-b");
    await store.addConnection(e, "linear", { token: "lin_tenantA1" }, a);
    expect(await store.listConnections(e, "linear", b)).toEqual([]);
  });
  it("LINEAR_TOKEN is the default tenant's alone", async () => {
    const { e } = env({}, { LINEAR_TOKEN: "lin_env0000" });
    const b = mintTenantId("tenant-b");
    // positive control: the default tenant sees it
    expect(await store.listConnections(e, "linear", DEFAULT_TENANT)).toEqual([{ id: "default", kind: "key", fromEnv: true, last4: "0000" }]);
    expect(await store.getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_env0000");
    expect(await store.listConnections(e, "linear", b)).toEqual([]);
    expect(await store.getConnectionToken(e, "linear", undefined, b)).toBeUndefined();
    expect(await store.getConnectionToken(e, "linear", "default", b)).toBeUndefined();
  });
  it("kinds are separate and remove is idempotent", async () => {
    const { e } = env();
    await store.addConnection(e, "gitlab", { token: "glpat-1111" }, DEFAULT_TENANT);
    expect(await store.listConnections(e, "linear", DEFAULT_TENANT)).toEqual([]);
    await store.removeConnection(e, "gitlab", "default", DEFAULT_TENANT);
    await store.removeConnection(e, "gitlab", "default", DEFAULT_TENANT);
    expect(await store.listConnections(e, "gitlab", DEFAULT_TENANT)).toEqual([]);
  });
});

// KV `list` is eventually consistent: these stores answer `list` from a snapshot taken before the
// writes.
function staleListEnv() {
  const kv = fakeKV();
  const real = kv.list.bind(kv);
  kv.list = async () => ({ keys: [], list_complete: true, cursor: "" }) as Awaited<ReturnType<typeof real>>;
  return { e: { CONFIG: kv as unknown as KVNamespace } as Env, kv };
}
describe("connections with a stale list", () => {
  it("a second add does not overwrite default", async () => {
    const { e, kv } = staleListEnv();
    await store.addConnection(e, "linear", { token: "lin_one11111" }, DEFAULT_TENANT);
    const second = await store.addConnection(e, "linear", { token: "lin_two22222" }, DEFAULT_TENANT);
    expect(second.id).not.toBe("default");
    expect(JSON.parse(kv._map.get("integration:linear")!).token).toBe("lin_one11111");
  });
  it("getConnectionToken(undefined) finds a default the list omits", async () => {
    const { e } = staleListEnv();
    await store.addConnection(e, "linear", { token: "lin_one11111" }, DEFAULT_TENANT);
    expect(await store.getConnectionToken(e, "linear", undefined, DEFAULT_TENANT)).toBe("lin_one11111");
  });
  it("getConnectionToken(newId) finds a connection the list omits", async () => {
    const { e } = staleListEnv();
    await store.addConnection(e, "linear", { token: "lin_one11111" }, DEFAULT_TENANT);
    const second = await store.addConnection(e, "linear", { token: "lin_two22222" }, DEFAULT_TENANT);
    expect(await store.getConnectionToken(e, "linear", second.id, DEFAULT_TENANT)).toBe("lin_two22222");
    expect(await store.getConnectionToken(e, "linear", "zzzzzzzzzz", DEFAULT_TENANT)).toBeUndefined();
  });
});

describe("ids from outside never reach a store key", () => {
  it("update and remove with a malformed id touch nothing", async () => {
    const calls: string[] = [];
    const kv = fakeKV({ "integration:linear": JSON.stringify({ token: "lin_one11111" }) });
    const spy = { ...kv, get: async (k: string) => { calls.push(`get ${k}`); return kv.get(k); }, put: async (k: string, v: string) => { calls.push(`put ${k}`); return kv.put(k, v); }, delete: async (k: string) => { calls.push(`delete ${k}`); return kv.delete(k); } };
    const e = { CONFIG: spy as unknown as KVNamespace } as Env;
    for (const bad of ["../x", "a:b"]) {
      expect(await store.updateConnection(e, "linear", bad, { name: "x", token: "lin_new11111" }, DEFAULT_TENANT)).toBe(false);
      await store.removeConnection(e, "linear", bad, DEFAULT_TENANT);
    }
    expect(calls.filter((c) => !c.startsWith("get integration:linear") && !c.startsWith("get project:"))).toEqual([]);
    expect(calls.filter((c) => c.includes("../x") || c.includes("a:b")), "a key built from a malformed id was read").toEqual([]);
    expect(calls.some((c) => c.startsWith("put") || c.startsWith("delete"))).toBe(false);
    expect(kv._map.size).toBe(1);
  });
});
