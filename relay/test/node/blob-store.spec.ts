import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FsBlobStore } from "../../src/node/blob-store";
import { DEFAULT_TENANT } from "../../src/storage/types";
import { mintTenantId } from "../../src/storage";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "bs-shots-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function readAll(body: ReadableStream): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array);
  }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

describe("FsBlobStore", () => {
  it("writes screenshots owner-only (0o600) inside a 0o700 dir", async () => {
    const { statSync, readdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    const store = new FsBlobStore(root, mintTenantId("tenantA"));
    await store.put(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }), { contentType: "image/jpeg" });
    const walk = (dir: string): string | null => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { const f = walk(p); if (f) return f; }
        else if (!n.endsWith(".type")) return p;
      }
      return null;
    };
    const blobFile = walk(root)!;
    expect(statSync(blobFile).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(blobFile)).mode & 0o777).toBe(0o700);
  });
  it("put then get round-trips the bytes and content type", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    const handle = await store.put(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    const got = await store.get(handle);
    expect(got).not.toBeNull();
    expect(got!.contentType).toBe("image/jpeg");
    expect([...(await readAll(got!.body))]).toEqual([1, 2, 3]);
  });
  it("get returns null for an unknown handle", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    expect(await store.get("does-not-exist")).toBeNull();
  });
  it("get returns null (never escapes root) for a traversal handle", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    expect(await store.get("../../etc/passwd")).toBeNull();
  });
  it("delete removes the object", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    const handle = await store.put(new Blob([new Uint8Array([9])], { type: "image/png" }));
    await store.delete(handle);
    expect(await store.get(handle)).toBeNull();
  });
  it("keeps streaming a blob deleted after get() opened it (no TOCTOU)", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    const handle = await store.put(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    const got = await store.get(handle);
    expect(got).not.toBeNull();
    await store.delete(handle); // unlink after the fd is already open (e.g. a concurrent sweep)
    expect([...(await readAll(got!.body))]).toEqual([1, 2, 3]); // fd still readable
  });
});

describe("FsBlobStore retention", () => {
  const backdate = async (root: string, tenantId: string, handle: string, ms: number) => {
    const dir = tenantId === DEFAULT_TENANT ? root : join(root, tenantId);
    await utimes(join(dir, handle), new Date(ms), new Date(ms));
  };
  it("deleteOlderThan removes only files older than the cutoff (with .type) and returns the count", async () => {
    const store = new FsBlobStore(root, mintTenantId("t1"));
    const oldH = await store.put(new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    const newH = await store.put(new Blob([new Uint8Array([2])], { type: "image/jpeg" }));
    await backdate(root, "t1", oldH, 1_000);
    await backdate(root, "t1", newH, 9_000);
    const res = await store.deleteOlderThan(5_000);
    expect(res.deleted).toBe(1);
    expect(await store.get(oldH)).toBeNull();
    expect(await store.get(newH)).not.toBeNull();
  });
  it("deleteAll removes every file for a real tenant and returns the count", async () => {
    const store = new FsBlobStore(root, mintTenantId("t1"));
    await store.put(new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    const h = await store.put(new Blob([new Uint8Array([2])], { type: "image/jpeg" }));
    const { deleted } = await store.deleteAll();
    expect(deleted).toBe(2);
    expect(await store.get(h)).toBeNull();
  });
  it("deleteAll refuses the default tenant (returns 0, deletes nothing)", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    const h = await store.put(new Blob([new Uint8Array([3])], { type: "image/png" }));
    const { deleted } = await store.deleteAll();
    expect(deleted).toBe(0);
    expect(await store.get(h)).not.toBeNull();
  });
  it("deleteOlderThan on the default tenant skips sibling tenant subdirectories instead of unlinking them", async () => {
    const defaultStore = new FsBlobStore(root, DEFAULT_TENANT);
    const otherStore = new FsBlobStore(root, mintTenantId("other"));
    const defaultH = await defaultStore.put(new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    const otherH = await otherStore.put(new Blob([new Uint8Array([2])], { type: "image/jpeg" }));
    await backdate(root, DEFAULT_TENANT, defaultH, 1_000);
    await backdate(root, "other", otherH, 1_000);
    const res = await defaultStore.deleteOlderThan(5_000);
    expect(res.deleted).toBe(1);
    expect(await defaultStore.get(defaultH)).toBeNull();
    expect(await otherStore.get(otherH)).not.toBeNull();
  });
  it("reports the bytes of the files it keeps, not the ones it deletes", async () => {
    const store = new FsBlobStore(root, DEFAULT_TENANT);
    const old = await store.put(new Blob([new Uint8Array(1000)]), { contentType: "image/jpeg" });
    await store.put(new Blob([new Uint8Array(250)]), { contentType: "image/jpeg" });
    await utimes(join(root, old), new Date(5_000), new Date(5_000));

    const res = await store.deleteOlderThan(10_000);

    // The sizes differ, so summing both (1250) or the deleted one (1000) both fail.
    expect(res.deleted).toBe(1);
    expect(res.remainingBytes).toBe(250);
  });
});
