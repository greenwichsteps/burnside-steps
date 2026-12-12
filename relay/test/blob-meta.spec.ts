// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsBlobStore } from "../src/node/blob-store";
import { storeScreenshot } from "../src/destinations/screenshot";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";

// A blob written under a random UUID carrying nothing but a content type has no tenant, project,
// submission or timestamp to query against. An end user who asks to see, correct, delete or export
// their screenshot cannot be answered if nothing can find it, and erasing a whole tenant is not
// an answer.
//
// This is the half that CANNOT be added later: a blob stored without it is permanently
// unattributable.

let dir: string;
// A non-default tenant's objects live under a subdirectory (physicalKey), so everything here reads
// through this rather than the root. Reading the root finds nothing, which looks exactly like the
// metadata never being written.
const tenantDir = () => join(dir, "t1");
const lsTenant = () => readdir(tenantDir());

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "bs-meta-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const META = { tenantId: mintTenantId("t1"), projectId: "p1", submittedAt: 1_700_000_000_000, submissionId: "sub-abc" };

describe("what a stored screenshot records about itself", () => {
  it("keeps the metadata beside the blob", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    const handle = await store.put(new Blob(["x"], { type: "image/png" }), { contentType: "image/png", meta: META });
    const files = await lsTenant();
    const meta = files.find((f) => f.endsWith(".meta"));
    expect(meta, "nothing records what this object is for").toBeTruthy();
    expect(JSON.parse(await readFile(join(tenantDir(), meta!), "utf8"))).toEqual(META);
    expect(handle).toBeTruthy();
  });

  it("stores nothing extra when there is none to store", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    await store.put(new Blob(["x"]), { contentType: "image/png" });
    expect((await lsTenant()).filter((f) => f.endsWith(".meta"))).toEqual([]);
  });

  // Deliberately not the reporter's name, the page URL or the report text. Those live in the
  // tracker where the operator put them; copying them here would spread the same personal data
  // into a second place with its own retention.
  it("records only what is needed to find the object", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    await store.put(new Blob(["x"]), { meta: META });
    const meta = (await lsTenant()).find((f) => f.endsWith(".meta"))!;
    expect(Object.keys(JSON.parse(await readFile(join(tenantDir(), meta), "utf8"))).sort())
      .toEqual(["projectId", "submissionId", "submittedAt", "tenantId"]);
  });
});

describe("the sidecar does not outlive the blob", () => {
  it("goes when the blob is deleted", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    const handle = await store.put(new Blob(["x"]), { meta: META });
    await store.delete(handle);
    expect((await lsTenant()).filter((f) => f.endsWith(".meta")),
      "a sidecar naming a tenant and project outlived the data it describes").toEqual([]);
  });

  it("goes when the retention sweep takes the blob", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    await store.put(new Blob(["x"]), { meta: META });
    await store.deleteOlderThan(Date.now() + 60_000); // everything is older than the future
    expect((await lsTenant()).filter((f) => f.endsWith(".meta"))).toEqual([]);
  });

  // A sidecar counted as a blob would be deleted as if it were a screenshot and its bytes counted
  // as stored data. Getting this list wrong is silent: the numbers are simply wrong forever.
  it("is not itself mistaken for a screenshot", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    await store.put(new Blob(["0123456789"]), { meta: META });
    const { deleted, remainingBytes } = await store.deleteOlderThan(0); // nothing is old enough
    expect(deleted, "a sidecar was deleted as though it were a screenshot").toBe(0);
    expect(remainingBytes, "sidecar bytes were counted as stored screenshot data").toBe(10);
  });
});

describe("storeScreenshot and its real caller supply it", () => {
  // Through submitToGithub, the real call site. Both stores and storeScreenshot itself can be
  // perfect and the destination still call it without metadata, which the two tests below, calling
  // storeScreenshot directly, cannot see.
  it("records it when a real submission stores a screenshot", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    const env = {
      makeBlobStore: () => store,
      CONFIG: { async get(k: string) { return k === "integration:github" ? JSON.stringify({ token: "ghp" }) : null; },
                async put() {}, async delete() {}, async list() { return []; } },
    } as unknown as Env;
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ html_url: "https://t/1" }), { status: 201, headers: { "content-type": "application/json" } })));

    const { submitToGithub } = await import("../src/destinations/github");
    // Two arguments: the submission, and the resolved destination.
    await submitToGithub({
      env, tenantId: mintTenantId("t1"), relayOrigin: "https://r.example.com", ua: null,
      screenshot: new Blob(["x"], { type: "image/png" }),
      project: { teamId: "", origins: [], destination: { kind: "github", owner: "a", repo: "b" } },
      meta: { projectId: "acme", title: "t", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 },
              consoleLog: [], sdk: "2.0.0", submissionId: "sub-real" },
    } as never, { kind: "github", owner: "a", repo: "b", token: "ghp" } as never);

    const metaFile = (await lsTenant()).find((f) => f.endsWith(".meta"));
    expect(metaFile, "a real submission stored a screenshot with nothing to find it by").toBeTruthy();
    expect(JSON.parse(await readFile(join(tenantDir(), metaFile!), "utf8")))
      .toMatchObject({ tenantId: mintTenantId("t1"), projectId: "acme", submissionId: "sub-real" });
    vi.unstubAllGlobals();
  });

  // And the inverse: nothing beyond what is needed to find the object may be added on the way
  // through. storeScreenshot is where a well-meaning edit would put the report's title.
  it("adds nothing of the reporter's on the way through", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    const env = { makeBlobStore: () => store } as unknown as Env;
    await storeScreenshot(env, new Blob(["x"]), "https://r.example.com", mintTenantId("t1"), {
      projectId: "acme", submittedAt: 1, submissionId: "s",
    });
    const metaFile = (await lsTenant()).find((f) => f.endsWith(".meta"))!;
    expect(Object.keys(JSON.parse(await readFile(join(tenantDir(), metaFile), "utf8"))).sort(),
      "something beyond the locator fields reached object metadata")
      .toEqual(["projectId", "submissionId", "submittedAt", "tenantId"]);
  });

  // storeScreenshot itself: both stores can be perfect and it still write every object bare.
  it("records the project and submission a screenshot came from", async () => {
    const store = new FsBlobStore(dir, mintTenantId("t1"));
    const env = { makeBlobStore: () => store } as unknown as Env;
    await storeScreenshot(env, new Blob(["x"], { type: "image/png" }), "https://r.example.com", mintTenantId("t1"), {
      projectId: "acme", submittedAt: 1_700_000_000_000, submissionId: "sub-xyz",
    });
    const meta = (await lsTenant()).find((f) => f.endsWith(".meta"));
    expect(meta, "storeScreenshot wrote an object with nothing to find it by").toBeTruthy();
    const parsed = JSON.parse(await readFile(join(tenantDir(), meta!), "utf8"));
    expect(parsed).toMatchObject({ tenantId: mintTenantId("t1"), projectId: "acme", submissionId: "sub-xyz" });
    expect(parsed.submittedAt).toBeGreaterThan(0);
  });
});
