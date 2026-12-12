// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsBlobStore } from "../src/node/blob-store";
import { handleAdminAuthed } from "../src/admin-api";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";
import { everything } from "./helpers/entitlements";

// An end user may ask to see, correct, delete or export a screenshot of theirs, and erasing a whole
// tenant is no way to find or remove one person's screenshot. These are the operator's
// tools for answering that: the operator is the controller for this data, which is why the
// endpoints are here.

let dir: string;
let store: FsBlobStore;
let env: Env;

const META = (over: Partial<{ projectId: string; submissionId: string }> = {}) => ({
  tenantId: mintTenantId("t1"), projectId: "acme", submittedAt: 1_700_000_000_000, submissionId: "sub-1", ...over,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bs-shots-"));
  store = new FsBlobStore(dir, mintTenantId("t1"));
  env = { makeBlobStore: () => store } as unknown as Env;
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const list = (qs = "") =>
  handleAdminAuthed(new Request(`https://r.example.com/admin/api/shots${qs}`), env, "/admin/api/shots", "GET", mintTenantId("t1"), everything);
const del = (handle: string) =>
  handleAdminAuthed(new Request(`https://r.example.com/admin/api/shots/${handle}`, { method: "DELETE" }),
    env, `/admin/api/shots/${handle}`, "DELETE", mintTenantId("t1"), everything);

describe("finding a person's screenshot", () => {
  it("lists what is stored, with what it is for", async () => {
    await store.put(new Blob(["xxx"]), { meta: META() });
    const body = await (await list()).json() as { shots: { handle: string; size: number; meta: { projectId: string } }[] };
    expect(body.shots).toHaveLength(1);
    expect(body.shots[0]!.meta.projectId).toBe("acme");
    expect(body.shots[0]!.size).toBe(3);
  });

  it("narrows to one project", async () => {
    await store.put(new Blob(["a"]), { meta: META({ projectId: "acme" }) });
    await store.put(new Blob(["b"]), { meta: META({ projectId: "other" }) });
    const body = await (await list("?project=acme")).json() as { shots: { meta: { projectId: string } }[] };
    expect(body.shots).toHaveLength(1);
    expect(body.shots[0]!.meta.projectId).toBe("acme");
  });

  // The request that matters most: somebody quotes one report and wants the image behind it gone.
  it("narrows to one report", async () => {
    await store.put(new Blob(["a"]), { meta: META({ submissionId: "sub-1" }) });
    await store.put(new Blob(["b"]), { meta: META({ submissionId: "sub-2" }) });
    const body = await (await list("?submission=sub-2")).json() as { shots: { meta: { submissionId: string } }[] };
    expect(body.shots).toHaveLength(1);
    expect(body.shots[0]!.meta.submissionId).toBe("sub-2");
  });

  // An object stored without metadata has nothing to say whose it is. Returning it
  // for a filtered query would answer a data-subject request with somebody else's screenshot,
  // which is worse than answering that it cannot be found.
  it("never matches an unattributable object to a filter", async () => {
    await store.put(new Blob(["old"]));
    expect((await (await list("?project=acme")).json() as { shots: unknown[] }).shots).toHaveLength(0);
    // It is still visible unfiltered, so an operator can see it exists.
    expect((await (await list()).json() as { shots: unknown[] }).shots).toHaveLength(1);
  });

  it("says when the cap bit rather than answering partially in silence", async () => {
    for (let i = 0; i < 3; i++) await store.put(new Blob(["x"]), { meta: META() });
    const body = await (await list("?limit=2")).json() as { shots: unknown[]; truncated: boolean };
    expect(body.shots).toHaveLength(2);
    expect(body.truncated, "a partial answer that claims to be complete").toBe(true);
  });

  it("does not claim truncation when it fits", async () => {
    await store.put(new Blob(["x"]), { meta: META() });
    expect((await (await list()).json() as { truncated: boolean }).truncated).toBe(false);
  });
});

describe("removing one", () => {
  it("deletes the object and its metadata", async () => {
    const handle = await store.put(new Blob(["x"]), { meta: META() });
    expect((await del(handle)).status).toBe(200);
    expect((await (await list()).json() as { shots: unknown[] }).shots).toHaveLength(0);
    expect(await store.get(handle), "the blob survived its own erasure").toBeNull();
  });

  // Idempotent on purpose: the caller's goal is that it no longer exists, and a 404 on a retried
  // erasure looks like a failure to someone who is trying to comply with a deadline.
  it("is idempotent", async () => {
    const handle = await store.put(new Blob(["x"]), { meta: META() });
    await del(handle);
    expect((await del(handle)).status).toBe(200);
  });

  // Defense in depth rather than the only barrier: FsBlobStore.safePath already refuses anything
  // that resolves outside the tenant dir. The route pattern is what keeps a nonsense handle from
  // reaching a store at all, including a future one with no path notion of its own.
  it("refuses a handle that is not one", async () => {
    const res = await handleAdminAuthed(
      new Request("https://r.example.com/admin/api/shots/../../etc/passwd", { method: "DELETE" }),
      env, "/admin/api/shots/../../etc/passwd", "DELETE", mintTenantId("t1"), everything);
    expect(res.status, "a traversal reached the delete path").not.toBe(200);
  });
});

describe("with no screenshot storage configured", () => {
  it("says so rather than pretending there is nothing stored", async () => {
    const bare = { } as unknown as Env;
    const res = await handleAdminAuthed(new Request("https://r.example.com/admin/api/shots"), bare, "/admin/api/shots", "GET", mintTenantId("t1"), everything);
    expect(res.status).toBe(404);
    // "no storage" and "storage with nothing in it" are different answers, and only one of them
    // means the operator has more to look at somewhere else.
    expect(await res.json()).toMatchObject({ error: "no screenshot storage configured" });
  });
});

// The Screenshots list shows each image, so the operator sees what they delete. The route serves
// this panel's <img>, on the panel's own origin, where the session cookie lives: a stored SVG or
// HTML opened directly would run there. Only the types ingress stores are served.
describe("showing one screenshot", () => {
  const get = (handle: string) =>
    handleAdminAuthed(new Request(`https://r.example.com/admin/api/shots/${handle}`), env, `/admin/api/shots/${handle}`, "GET", mintTenantId("t1"), everything);

  it("serves a stored PNG, privately and never sniffed", async () => {
    const handle = await store.put(new Blob(["png-bytes"]), { contentType: "image/png", meta: META() });
    const r = await get(handle);
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toBe("image/png");
    expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await r.text()).toBe("png-bytes");
  });

  it("serves JPEG too", async () => {
    const handle = await store.put(new Blob(["x"]), { contentType: "image/jpeg", meta: META() });
    expect((await get(handle)).headers.get("Content-Type")).toBe("image/jpeg");
  });

  // Only what ingress stores a sniffed screenshot as: JPEG and PNG (image-type.ts). WebP is a
  // raster type too, and ingress never stores one.
  it("refuses any other stored type rather than serve it on the panel's origin", async () => {
    for (const type of ["image/webp", "image/svg+xml", "text/html", "application/octet-stream"]) {
      const handle = await store.put(new Blob(["<svg onload=alert(1)>"]), { contentType: type, meta: META() });
      const r = await get(handle);
      expect(r.status, type).toBe(415);
      expect(r.headers.get("Content-Type"), type).toBe("application/json");
    }
  });

  it("answers 404 for a handle that is not stored", async () => {
    expect((await get("nope")).status).toBe(404);
  });
});
