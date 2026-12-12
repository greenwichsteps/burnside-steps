import { describe, it, expect } from "vitest";
import { fakeKV } from "../helpers/fakeKV";
import { CloudflareKVConfigStore } from "../../src/storage/cloudflare";
import { physicalKey, DEFAULT_TENANT } from "../../src/storage";
import { mintTenantId } from "../../src/storage";

const kvAs = (kv: ReturnType<typeof fakeKV>) => kv as unknown as KVNamespace;

describe("physicalKey", () => {
  it("leaves the default tenant unprefixed", () => {
    expect(physicalKey(DEFAULT_TENANT, "project:x")).toBe("project:x");
  });
  it("prefixes a real tenant", () => {
    expect(physicalKey(mintTenantId("t1"), "project:x")).toBe("t1/project:x");
  });
});

describe("CloudflareKVConfigStore - default tenant maps to the bare keys", () => {
  it("put/get/delete use the bare logical key", async () => {
    const kv = fakeKV();
    const store = new CloudflareKVConfigStore(kvAs(kv), DEFAULT_TENANT);
    await store.put("project:x", "v");
    expect(kv._map.get("project:x")).toBe("v");
    expect(await store.get("project:x")).toBe("v");
    await store.delete("project:x");
    expect(kv._map.has("project:x")).toBe(false);
  });
  it("list returns logical keys under a prefix", async () => {
    const kv = fakeKV({ "project:a": "1", "project:b": "2", "integration:linear": "t" });
    const store = new CloudflareKVConfigStore(kvAs(kv), DEFAULT_TENANT);
    expect((await store.list("project:")).sort()).toEqual(["project:a", "project:b"]);
  });
});

describe("CloudflareKVConfigStore - real tenant is physically prefixed", () => {
  it("put writes under ${tenantId}/ and get/list strip it back to logical", async () => {
    const kv = fakeKV();
    const store = new CloudflareKVConfigStore(kvAs(kv), mintTenantId("t1"));
    await store.put("project:x", "v");
    expect(kv._map.get("t1/project:x")).toBe("v");
    expect(kv._map.has("project:x")).toBe(false);
    expect(await store.get("project:x")).toBe("v");
    expect(await store.list("project:")).toEqual(["project:x"]);
  });
});

describe("CloudflareKVConfigStore - tenant isolation", () => {
  it("two real tenants over one backend cannot read each other, and neither collides with default", async () => {
    const kv = fakeKV();
    const t1 = new CloudflareKVConfigStore(kvAs(kv), mintTenantId("t1"));
    const t2 = new CloudflareKVConfigStore(kvAs(kv), mintTenantId("t2"));
    const def = new CloudflareKVConfigStore(kvAs(kv), DEFAULT_TENANT);
    await t1.put("project:x", "one");
    await def.put("project:x", "self");
    expect(await t2.get("project:x")).toBeNull();
    expect(await t2.list("project:")).toEqual([]);
    expect(await t1.get("project:x")).toBe("one");
    expect(await def.get("project:x")).toBe("self");
  });
});

describe("CloudflareKVConfigStore - list drains pagination", () => {
  it("collects keys across multiple cursor pages", async () => {
    const data = new Map<string, string>([["project:a", "1"], ["project:b", "2"], ["project:c", "3"]]);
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
    const store = new CloudflareKVConfigStore(kv as unknown as KVNamespace, DEFAULT_TENANT);
    expect((await store.list("project:")).sort()).toEqual(["project:a", "project:b", "project:c"]);
  });
});

/**
 * Cloudflare KV `list` can miss a key written up to about a minute ago, while a keyed `get` sees
 * it, so a project or connection just created would be missing from the dashboard's lists for
 * that minute. The store keeps a short record of the project and connection keys it wrote,
 * read by `get`, and adds those names to every list.
 */
describe("CloudflareKVConfigStore - a key written moments ago is listed before KV's list catches up", () => {
  // `list` never shows a key put since the last `settle()`; `get` always does, as on Cloudflare.
  function laggyKV(initial: Record<string, string> = {}) {
    const kv = fakeKV(initial);
    const fresh = new Set<string>();
    return {
      kv: {
        ...kv,
        put: async (k: string, v: string) => { fresh.add(k); await kv.put(k, v); },
        list: async (o?: { prefix?: string }) => { const r = await kv.list(o); return { ...r, keys: r.keys.filter((x) => !fresh.has(x.name)) }; },
      },
      map: kv._map,
      settle: () => fresh.clear(),
    };
  }
  const at = (t: { now: number }) => () => t.now;

  it.each([
    ["the default tenant", DEFAULT_TENANT],
    ["a real tenant", mintTenantId("t1")],
  ])("lists a project and a connection just written, for %s", async (_label, tenant) => {
    const { kv } = laggyKV();
    const write = new CloudflareKVConfigStore(kvAs(kv as never), tenant);
    await write.put("project:new", "{}");
    await write.put("integration:linear:abcdefghij", "{}");
    // A later request is a new store: nothing is remembered in memory between them.
    const read = new CloudflareKVConfigStore(kvAs(kv as never), tenant);
    expect(await read.list("project:")).toEqual(["project:new"]);
    expect(await read.list("integration:")).toEqual(["integration:linear:abcdefghij"]);
  });

  it("lists each name once when KV's list has caught up too", async () => {
    const { kv, settle } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), DEFAULT_TENANT);
    await store.put("project:new", "{}");
    settle();
    expect(await store.list("project:")).toEqual(["project:new"]);
  });

  it("forgets a name once the window has passed, by which time KV's list shows it", async () => {
    const t = { now: 1_000_000 };
    const { kv } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), DEFAULT_TENANT, at(t));
    await store.put("project:new", "{}");
    t.now += 4 * 60_000;
    expect(await store.list("project:"), "still inside the window").toEqual(["project:new"]);
    t.now += 2 * 60_000;
    expect(await store.list("project:"), "past it: the stub's list never caught up, so nothing shows").toEqual([]);
  });

  it("stops listing a name once it is deleted", async () => {
    const { kv } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), DEFAULT_TENANT);
    await store.put("project:new", "{}");
    await store.delete("project:new");
    expect(await store.list("project:")).toEqual([]);
  });

  // Feedback, nonces and the like are written on every filed report. Tracking them would put a
  // second write on that path, against KV's one-write-per-second limit on a single key.
  it("records only project and connection keys", async () => {
    const { kv, map } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), DEFAULT_TENANT);
    const before = map.size;
    await store.put("feedback:p1", "{}");
    expect(map.size, "a feedback write wrote nothing else").toBe(before + 1);
    expect(await store.list("feedback:")).toEqual([]);
  });

  it("never fails a write because the record could not be updated", async () => {
    const { kv } = laggyKV();
    const refusing = { ...kv, put: async (k: string, v: string) => { if (k.includes("recent-writes")) throw new Error("429 Too Many Requests"); await kv.put(k, v); } };
    const store = new CloudflareKVConfigStore(kvAs(refusing as never), DEFAULT_TENANT);
    await expect(store.put("project:new", "{}")).resolves.toBeUndefined();
    expect(await store.get("project:new")).toBe("{}");
  });

  // A purge lists everything and deletes it. KV's list can miss the record itself when it was
  // created moments ago, which would leave the names of a purged tenant's projects behind.
  it.each([
    ["the default tenant", DEFAULT_TENANT],
    ["a real tenant", mintTenantId("t1")],
  ])("leaves nothing behind when everything listed is deleted, for %s", async (_label, tenant) => {
    const { kv, map } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), tenant);
    await store.put("project:new", "{}");
    await store.put("integration:linear:abcdefghij", "{}");
    for (const key of await store.list("")) await store.delete(key);
    expect([...map.keys()]).toEqual([]);
  });

  // The record's own updates are best effort, so one can be refused mid-purge (KV allows about one
  // write per second to a key). The record must still be listed, by key, and deleted with the rest.
  it("leaves nothing behind even when the record's updates are refused during the purge", async () => {
    const { kv, map } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), mintTenantId("t1"));
    await store.put("project:new", "{}");
    await store.put("integration:linear:abcdefghij", "{}");
    // Every update to the record is refused, so it still names both keys when the purge reaches it.
    const busy = { ...kv, put: async (k: string, v: string) => { if (k.endsWith("recent-writes")) throw new Error("429"); await kv.put(k, v); } };
    const purging = new CloudflareKVConfigStore(kvAs(busy as never), mintTenantId("t1"));
    for (const key of await purging.list("")) await purging.delete(key);
    expect([...map.keys()]).toEqual([]);
  });

  it("deletes the record, rather than keeping it empty, when its last name is deleted", async () => {
    const { kv, map } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), DEFAULT_TENANT);
    await store.put("project:new", "{}");
    await store.delete("project:new");
    expect([...map.keys()]).toEqual([]);
  });

  it("is not itself listed as a project or a connection", async () => {
    const { kv, settle } = laggyKV();
    const store = new CloudflareKVConfigStore(kvAs(kv as never), DEFAULT_TENANT);
    await store.put("project:new", "{}");
    settle();
    expect(await store.list("project:")).toEqual(["project:new"]);
    expect(await store.list("integration:")).toEqual([]);
  });
});
