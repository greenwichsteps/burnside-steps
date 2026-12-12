import { describe, it, expect } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { storeScreenshot } from "../src/destinations/screenshot";
import worker from "../src/index";
import type { Env } from "../src/types";
import { fakeR2 } from "./helpers/fakeR2";

const blob = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });

describe("storeScreenshot", () => {
  it("returns null when no R2 bucket is bound", async () => {
    expect(await storeScreenshot({ PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env, blob(), "https://r.example.com", DEFAULT_TENANT)).toBeNull();
  });
  it("stores the blob and returns a shot URL under the relay origin", async () => {
    const r2 = fakeR2();
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", DEFAULT_TENANT))?.url ?? null;
    expect(url).toMatch(/^https:\/\/r\.example\.com\/api\/shot\/[^/]+$/);
    expect(r2.map.size).toBe(1);
  });
});

describe("GET /api/shot/:key", () => {
  const ctx = {} as ExecutionContext;
  it("serves a stored object with an image content-type", async () => {
    const r2 = fakeR2();
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", DEFAULT_TENANT))!.url;
    const key = url.split("/api/shot/")[1]!;
    const res = await worker.fetch(new Request(`https://r.example.com/api/shot/${key}`), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  });
  it("404s an unknown key", async () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: fakeR2() } as unknown as Env;
    const res = await worker.fetch(new Request("https://r.example.com/api/shot/nope"), env, ctx);
    expect(res.status).toBe(404);
  });
  it("404s when no R2 bucket is bound", async () => {
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
    const res = await worker.fetch(new Request("https://r.example.com/api/shot/x"), env, ctx);
    expect(res.status).toBe(404);
  });
});
