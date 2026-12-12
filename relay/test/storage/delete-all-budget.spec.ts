// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsBlobStore } from "../../src/node/blob-store";
import { fakeR2 } from "../helpers/fakeR2";
import { CloudflareR2BlobStore } from "../../src/storage/cloudflare";
import { mintTenantId } from "../../src/storage";

/**
 * `deleteAll` pages through every object a tenant has, which can be more than one request has time
 * for. With no deadline, a tenant with enough screenshots runs out of time halfway through.
 *
 * The budget is what makes the work resumable: it stops on a deadline and says whether it
 * finished, so the caller knows whether to run it again for the rest.
 */

let dir: string;
let store: FsBlobStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bs-purge-"));
  store = new FsBlobStore(dir, mintTenantId("t1"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const fill = async (n: number) => {
  for (let i = 0; i < n; i++) await store.put(new Blob(["x"]), { contentType: "image/png" });
};
const remaining = async () =>
  (await readdir(join(dir, "t1")).catch(() => [])).filter((f) => !f.endsWith(".type") && !f.endsWith(".meta")).length;

describe("deleting everything a tenant has", () => {
  it("says it finished when it did", async () => {
    await fill(3);
    const r = await store.deleteAll();
    expect(r).toEqual({ deleted: 3, complete: true });
    expect(await remaining()).toBe(0);
  });

  // The property a caller with a time budget depends on: it comes back rather than running to
  // completion.
  it("stops at the deadline and says it did not finish", async () => {
    await fill(20);
    const r = await store.deleteAll({ until: Date.now() - 1 });
    expect(r.complete, "it ran past a deadline that had already passed").toBe(false);
    expect(await remaining(), "it deleted everything despite being out of time").toBeGreaterThan(0);
  });

  // Resumability is the whole point of stopping: a purge that cannot be continued is worse than
  // one that blocks, because the data is half gone and nothing is coming back for the rest.
  it("resumes where it stopped and finishes on a later call", async () => {
    await fill(20);
    await store.deleteAll({ until: Date.now() - 1 });
    const second = await store.deleteAll();
    expect(second.complete).toBe(true);
    expect(await remaining()).toBe(0);
  });

  it("deletes at least something even on an expired deadline", async () => {
    await fill(5);
    // Otherwise a purge that is always out of time makes no progress and never finishes: erasure
    // that never advances is not erasure.
    const r = await store.deleteAll({ until: Date.now() - 1 });
    expect(r.deleted, "an expired deadline made zero progress").toBeGreaterThan(0);
  });

  // Asserted beside the budget because it is the same function's contract.
  it("still refuses the default tenant", async () => {
    const def = new FsBlobStore(dir, mintTenantId("default"));
    expect(await def.deleteAll()).toEqual({ deleted: 0, complete: true });
  });
});

/**
 * The R2 store's half of the same contract. Everything above drives the FS store, so without this,
 * removing R2's deadline check entirely would leave the suite green, and the two runtimes page
 * differently enough that one cannot stand in for the other. R2 stops per LIST PAGE, because a
 * page is its unit of work; the FS store stops per file.
 */
describe("deleting everything a tenant has, on R2", () => {
  const r2As = (r2: ReturnType<typeof fakeR2>) => r2 as unknown as R2Bucket;
  const fill = async (r2: ReturnType<typeof fakeR2>, n: number) => {
    for (let i = 0; i < n; i++) await r2.put(`t1/s${i}`, new ArrayBuffer(4));
  };

  it("says it finished when it did", async () => {
    const r2 = fakeR2();
    await fill(r2, 3);
    expect(await new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1")).deleteAll()).toEqual({ deleted: 3, complete: true });
    expect(r2.map.size).toBe(0);
  });

  it("stops at the deadline and says it did not finish", async () => {
    const r2 = fakeR2();
    r2.pageSize = 2; // force more than one page, which is what the deadline is checked between
    await fill(r2, 6);
    const r = await new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1")).deleteAll({ until: Date.now() - 1 });
    expect(r.complete, "it ran past a deadline that had already passed").toBe(false);
    expect(r2.map.size, "it deleted everything despite being out of time").toBeGreaterThan(0);
  });

  it("deletes a whole page even on an expired deadline", async () => {
    const r2 = fakeR2();
    r2.pageSize = 2;
    await fill(r2, 6);
    // Checked AFTER the page, so a purge under permanent time pressure still advances.
    const r = await new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1")).deleteAll({ until: Date.now() - 1 });
    expect(r.deleted, "an expired deadline made zero progress").toBe(2);
  });

  it("resumes where it stopped and finishes on a later call", async () => {
    const r2 = fakeR2();
    r2.pageSize = 2;
    await fill(r2, 6);
    const store = new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1"));
    await store.deleteAll({ until: Date.now() - 1 });
    r2.pageSize = 1000;
    expect((await store.deleteAll()).complete).toBe(true);
    expect(r2.map.size).toBe(0);
  });

  it("never touches another tenant's objects", async () => {
    const r2 = fakeR2();
    await fill(r2, 2);
    await r2.put("t2/keep", new ArrayBuffer(4));
    await new CloudflareR2BlobStore(r2As(r2), mintTenantId("t1")).deleteAll();
    expect([...r2.map.keys()]).toEqual(["t2/keep"]);
  });
});
