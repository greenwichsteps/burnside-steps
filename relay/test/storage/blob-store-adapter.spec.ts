import { describe, it, expect } from "vitest";
import { fakeR2 } from "../helpers/fakeR2";
import { CloudflareR2BlobStore } from "../../src/storage/cloudflare";
import { getBlobStore, shotPath, parseShotPath, DEFAULT_TENANT } from "../../src/storage";
import type { Env } from "../../src/types";
import { mintTenantId } from "../../src/storage";

const r2As = (r2: ReturnType<typeof fakeR2>) => r2 as unknown as R2Bucket;
const blob = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });

describe("CloudflareR2BlobStore", () => {
  it("default tenant stores at the bare uuid handle", async () => {
    const r2 = fakeR2();
    const store = new CloudflareR2BlobStore(r2As(r2), DEFAULT_TENANT);
    const handle = await store.put(blob(), { contentType: "image/jpeg" });
    expect(r2.map.has(handle)).toBe(true);
    expect((await store.get(handle))?.contentType).toBe("image/jpeg");
  });
  it("real tenant stores under ${tenantId}/", async () => {
    const r2 = fakeR2();
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    const handle = await store.put(blob(), { contentType: "image/jpeg" });
    expect(r2.map.has(`t1/${handle}`)).toBe(true);
    expect(r2.map.has(handle)).toBe(false);
    expect(await store.get(handle)).not.toBeNull();
  });
  it("get of an unknown handle returns null", async () => {
    const store = new CloudflareR2BlobStore(r2As(fakeR2()), DEFAULT_TENANT);
    expect(await store.get("nope")).toBeNull();
  });
});

describe("CloudflareR2BlobStore retention", () => {
  it("deleteOlderThan removes only objects older than the cutoff and returns the count", async () => {
    const r2 = fakeR2();
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    const oldH = await store.put(blob(), { contentType: "image/jpeg" });
    const newH = await store.put(blob(), { contentType: "image/jpeg" });
    r2.map.get(`t1/${oldH}`)!.uploaded = new Date(1_000);
    r2.map.get(`t1/${newH}`)!.uploaded = new Date(9_000);
    const res = await store.deleteOlderThan(5_000);
    expect(res.deleted).toBe(1);
    expect(await store.get(oldH)).toBeNull();
    expect(await store.get(newH)).not.toBeNull();
  });
  it("deleteOlderThan only touches this tenant's prefix", async () => {
    const r2 = fakeR2();
    const t1 = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    const t2 = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t2"));
    const h1 = await t1.put(blob());
    const h2 = await t2.put(blob());
    r2.map.get(`t1/${h1}`)!.uploaded = new Date(1_000);
    r2.map.get(`t2/${h2}`)!.uploaded = new Date(1_000);
    await t1.deleteOlderThan(5_000);
    expect(r2.map.has(`t1/${h1}`)).toBe(false);
    expect(r2.map.has(`t2/${h2}`)).toBe(true);
  });
  it("deleteAll removes every object for a real tenant and returns the count", async () => {
    const r2 = fakeR2();
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    await store.put(blob());
    await store.put(blob());
    const { deleted } = await store.deleteAll();
    expect(deleted).toBe(2);
    expect([...r2.map.keys()].filter((k) => k.startsWith("t1/"))).toEqual([]);
  });
  it("deleteAll refuses the default tenant (returns 0, deletes nothing)", async () => {
    const r2 = fakeR2();
    const store = new CloudflareR2BlobStore(r2As(r2), DEFAULT_TENANT);
    const h = await store.put(blob());
    const { deleted } = await store.deleteAll();
    expect(deleted).toBe(0);
    expect(r2.map.has(h)).toBe(true);
  });
  it("deleteOlderThan paginates across multiple list() pages via cursor forwarding", async () => {
    const r2 = fakeR2();
    r2.pageSize = 1;
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    const h1 = await store.put(blob());
    const h2 = await store.put(blob());
    const h3 = await store.put(blob());
    for (const h of [h1, h2, h3]) r2.map.get(`t1/${h}`)!.uploaded = new Date(1_000);
    const res = await store.deleteOlderThan(5_000);
    expect(res.deleted).toBe(3);
    expect([...r2.map.keys()].filter((k) => k.startsWith("t1/"))).toEqual([]);
  });
  it("deleteAll paginates across multiple list() pages via cursor forwarding", async () => {
    const r2 = fakeR2();
    r2.pageSize = 1;
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    await store.put(blob());
    await store.put(blob());
    await store.put(blob());
    const { deleted } = await store.deleteAll();
    expect(deleted).toBe(3);
    expect([...r2.map.keys()].filter((k) => k.startsWith("t1/"))).toEqual([]);
  });
  it("reports the bytes of the objects it keeps, not the ones it deletes", async () => {
    const r2 = fakeR2();
    const store = new CloudflareR2BlobStore(r2 as unknown as R2Bucket, mintTenantId("t1"));
    const old = await store.put(new Blob([new Uint8Array(1000)]), { contentType: "image/jpeg" });
    const kept = await store.put(new Blob([new Uint8Array(250)]), { contentType: "image/jpeg" });
    r2.map.get(`t1/${old}`)!.uploaded = new Date(5_000);
    r2.map.get(`t1/${kept}`)!.uploaded = new Date(50_000);

    const res = await store.deleteOlderThan(10_000);

    // The two sizes differ, so summing everything listed (1250) or only the deleted one (1000)
    // both fail. Only summing the retained object gives 250.
    expect(res.deleted).toBe(1);
    expect(res.remainingBytes).toBe(250);
  });
  it("sums remainingBytes across multiple list() pages, not just the last one", async () => {
    const r2 = fakeR2();
    r2.pageSize = 2; // forces this tenant's 4 objects across 2 pages
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    const kept1 = await store.put(new Blob([new Uint8Array(500)]), { contentType: "image/jpeg" });
    const oldA = await store.put(new Blob([new Uint8Array(50)]), { contentType: "image/jpeg" });
    const kept2 = await store.put(new Blob([new Uint8Array(700)]), { contentType: "image/jpeg" });
    const oldB = await store.put(new Blob([new Uint8Array(90)]), { contentType: "image/jpeg" });
    // page 1 = [kept1, oldA], page 2 = [kept2, oldB] (fakeR2 pages in insertion order)
    r2.map.get(`t1/${kept1}`)!.uploaded = new Date(50_000);
    r2.map.get(`t1/${oldA}`)!.uploaded = new Date(1_000);
    r2.map.get(`t1/${kept2}`)!.uploaded = new Date(60_000);
    r2.map.get(`t1/${oldB}`)!.uploaded = new Date(2_000);

    const res = await store.deleteOlderThan(10_000);

    // kept1 and kept2 sit on different pages with different sizes, so a per-page reset
    // of remainingBytes would report only the last page's 700, not the true 1200.
    expect(res.deleted).toBe(2);
    expect(res.remainingBytes).toBe(1200);
  });
});

describe("getBlobStore", () => {
  it("returns null when no bucket is bound", () => {
    expect(getBlobStore({ PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env, DEFAULT_TENANT)).toBeNull();
  });
});

describe("shotPath / parseShotPath", () => {
  it("default is a single bare segment and round-trips", () => {
    expect(shotPath(DEFAULT_TENANT, "abc")).toBe("abc");
    expect(parseShotPath("abc")).toEqual({ tenantId: DEFAULT_TENANT, handle: "abc" });
  });
  it("real tenant is two segments and round-trips", () => {
    expect(shotPath(mintTenantId("t1"), "abc")).toBe("t1/abc");
    expect(parseShotPath("t1/abc")).toEqual({ tenantId: "t1", handle: "abc" });
  });
});
