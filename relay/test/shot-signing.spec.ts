import { describe, it, expect } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import worker from "../src/index";
import { storeScreenshot } from "../src/destinations/screenshot";
import { signShot } from "../src/shot-sign";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";
import { fakeR2 } from "./helpers/fakeR2";

const blob = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });
const ctx = {} as ExecutionContext;
const SK = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

describe("signed screenshot URLs", () => {
  it("stores an unsigned URL and serves by path when no key", async () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: fakeR2() } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", DEFAULT_TENANT))!.url;
    expect(url).not.toContain("?sig=");
    expect((await worker.fetch(new Request(url), env, ctx)).status).toBe(200);
  });

  it("stores a signed URL and serves it when keyed", async () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: fakeR2(), SHOT_SIGNING_KEY: SK } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", mintTenantId("t1")))!.url;
    expect(url).toContain("?sig=");
    const res = await worker.fetch(new Request(url), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  });

  it("returns 404 for a valid path with no signature when keyed", async () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: fakeR2(), SHOT_SIGNING_KEY: SK } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", mintTenantId("t1")))!.url;
    const noSig = url.split("?")[0]!;
    expect((await worker.fetch(new Request(noSig), env, ctx)).status).toBe(404);
  });

  it("returns 404 for a valid path with a wrong signature when keyed", async () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: fakeR2(), SHOT_SIGNING_KEY: SK } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", mintTenantId("t1")))!.url;
    const path = url.split("?")[0]!;
    const wrongSig = await signShot(SK, "t1/some-other-handle");
    const res = await worker.fetch(new Request(`${path}?sig=${wrongSig}`), env, ctx);
    expect(res.status).toBe(404);
  });
});
