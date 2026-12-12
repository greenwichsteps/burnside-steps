import { describe, it, expect } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { storeScreenshot } from "../src/destinations/screenshot";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";
import { fakeR2 } from "./helpers/fakeR2";

const blob = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });

describe("storeScreenshot tenant scoping", () => {
  it("prefixes the R2 key and the served URL with a real tenant", async () => {
    const r2 = fakeR2();
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", mintTenantId("t1")))?.url ?? null;
    expect(url).toMatch(/^https:\/\/r\.example\.com\/api\/shot\/t1\/[^/]+$/);
    expect([...r2.map.keys()][0]).toMatch(/^t1\//);
  });
  it("leaves the default tenant unprefixed", async () => {
    const r2 = fakeR2();
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const url = (await storeScreenshot(env, blob(), "https://r.example.com", DEFAULT_TENANT))?.url ?? null;
    expect(url).toMatch(/^https:\/\/r\.example\.com\/api\/shot\/[^/]+$/);
    expect([...r2.map.keys()][0]).not.toMatch(/\//);
  });
});
