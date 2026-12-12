import { describe, it, expect } from "vitest";
import worker from "../src/index";
import { getBlobStore } from "../src/storage";
import { fakeR2 } from "./helpers/fakeR2";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";

const ctx = {} as ExecutionContext;
const blob = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });

describe("GET /api/shot/:tenant/:key (real tenant)", () => {
  it("serves an object stored under a non-default tenant", async () => {
    const r2 = fakeR2();
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const handle = await getBlobStore(env, mintTenantId("t1"))!.put(blob(), { contentType: "image/jpeg" });
    expect(r2.map.has(`t1/${handle}`)).toBe(true);
    const res = await worker.fetch(new Request(`https://r.example.com/api/shot/t1/${handle}`), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  });
  it("404s a real-tenant handle requested under the wrong tenant", async () => {
    const r2 = fakeR2();
    const env = { PROJECT_MAP: {}, LINEAR_TOKEN: "", SHOTS: r2 } as unknown as Env;
    const handle = await getBlobStore(env, mintTenantId("t1"))!.put(blob(), { contentType: "image/jpeg" });
    const res = await worker.fetch(new Request(`https://r.example.com/api/shot/t2/${handle}`), env, ctx);
    expect(res.status).toBe(404);
  });
});
