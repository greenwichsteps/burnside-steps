import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { fakeKV } from "./helpers/fakeKV";
import { fakeR2 } from "./helpers/fakeR2";
import { handleSubmit } from "../src/ingress";
import { storeScreenshot } from "../src/destinations/screenshot";
import { writeProject, addConnection, invalidateConfigCache } from "../src/config-store";
import worker from "../src/index";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";

// A screenshot is served back from the relay's own origin -- the same origin as /admin and its
// session cookie -- so a Blob under 5 MB must not be stored labeled `image/jpeg` unconditionally.
// These assert the label is derived from the bytes, not asserted over them.

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HTML = new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x21, 0x21]); // "<html>!!"

const env = () => ({
  CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "",
  SUBMIT_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
} as unknown as Env);

const goodMeta = { projectId: "acme", title: "bug", url: "https://a.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0" };

// `type` is the CALLER's claim about the part; the bytes are the only thing we trust. Every
// fixture here claims image/jpeg so a passing assertion cannot be attributed to the claim.
const submitWith = (bytes: Uint8Array<ArrayBuffer>) => {
  const f = new FormData();
  f.set("meta", JSON.stringify(goodMeta));
  f.set("screenshot", new Blob([bytes], { type: "image/jpeg" }), "shot.jpg");
  return new Request("https://relay.dev/api/submit", { method: "POST", body: f, headers: { Origin: "https://a.com" } });
};

async function ready() {
  const e = env();
  await writeProject(e, "acme", { teamId: "t", origins: ["https://a.com"] }, mintTenantId("default"));
  await addConnection(e, "linear", { token: "tok" }, mintTenantId("default"));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/ENG-1" } } } }),
    { status: 200 },
  )));
  return e;
}

beforeEach(() => invalidateConfigCache());
afterEach(() => vi.unstubAllGlobals());

describe("submit rejects a screenshot part whose bytes are not an image", () => {
  it("files the issue anyway and reports shotSkipped", async () => {
    const res = await handleSubmit(submitWith(HTML), await ready(), "https://a.com", {}, mintTenantId("default"));
    const body = await res.json() as { ok: boolean; issueUrl?: string; shotSkipped?: boolean };
    expect(res.status).toBe(200);
    // Degrade, never refuse: the written report is the part that matters.
    expect(body.issueUrl).toBe("https://linear.app/x/ENG-1");
    expect(body.shotSkipped).toBe(true);
    // Not the site's storage, so no reason that would tell the reporter it was.
    expect((body as { shotSkippedReason?: string }).shotSkippedReason).toBeUndefined();
  });

  // The identical request with JPEG magic bytes must NOT skip, so the flag is attributable to the
  // bytes rather than to anything else in the fixture.
  // `shotSkipped: undefined` is also what a rejected submission looks like, so assert the issue
  // was filed in the same breath -- otherwise a fixture that starts to 403 reads as a pass.
  it("does not skip a real JPEG", async () => {
    const res = await handleSubmit(submitWith(JPEG), await ready(), "https://a.com", {}, mintTenantId("default"));
    const body = await res.json() as { issueUrl?: string; shotSkipped?: boolean };
    expect(body.issueUrl).toBe("https://linear.app/x/ENG-1");
    expect(body.shotSkipped).toBeUndefined();
  });

  it("does not skip a real PNG", async () => {
    const res = await handleSubmit(submitWith(PNG), await ready(), "https://a.com", {}, mintTenantId("default"));
    const body = await res.json() as { issueUrl?: string; shotSkipped?: boolean };
    expect(body.issueUrl).toBe("https://linear.app/x/ENG-1");
    expect(body.shotSkipped).toBeUndefined();
  });

  // A blob shorter than a signature must not be read as one by a truncated comparison.
  it("skips a two-byte part that only starts like a JPEG", async () => {
    const res = await handleSubmit(submitWith(new Uint8Array([0xff, 0xd8])), await ready(), "https://a.com", {}, mintTenantId("default"));
    const body = await res.json() as { issueUrl?: string; shotSkipped?: boolean };
    expect(body.issueUrl).toBe("https://linear.app/x/ENG-1");
    expect(body.shotSkipped).toBe(true);
  });
});

describe("stored screenshots are labeled from their bytes", () => {
  const ctx = {} as ExecutionContext;

  it("serves a PNG as image/png rather than the asserted image/jpeg", async () => {
    const r2 = fakeR2();
    const e = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(e, new Blob([PNG], { type: "image/png" }), "https://r.example.com", DEFAULT_TENANT))!.url;
    const res = await worker.fetch(new Request(url), e, ctx);
    expect(res.headers.get("Content-Type")).toBe("image/png");
  });

  // storeScreenshot is reachable from any destination, not only through the ingress sniff, so it
  // must not stamp `image/jpeg` on something whose type it was never told.
  it("labels an unrecognized type application/octet-stream, not image/jpeg", async () => {
    const r2 = fakeR2();
    const e = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(e, new Blob([HTML], { type: "text/html" }), "https://r.example.com", DEFAULT_TENANT))!.url;
    const res = await worker.fetch(new Request(url), e, ctx);
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
  });

  // The header that makes a mislabeled object inert in a browser. Without this, deleting it would
  // leave the whole relay suite green.
  it("serves every stored object with nosniff", async () => {
    const r2 = fakeR2();
    const e = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(e, new Blob([JPEG], { type: "image/jpeg" }), "https://r.example.com", DEFAULT_TENANT))!.url;
    const res = await worker.fetch(new Request(url), e, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
