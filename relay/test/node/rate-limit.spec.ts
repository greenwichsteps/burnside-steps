import { describe, it, expect } from "vitest";
import { MemoryRateLimiter } from "../../src/node/rate-limit";

describe("MemoryRateLimiter", () => {
  it("allows up to the limit within a window, then rejects", async () => {
    const rl = new MemoryRateLimiter(2, 60, () => 1000);
    expect((await rl.limit({ key: "a" })).success).toBe(true);
    expect((await rl.limit({ key: "a" })).success).toBe(true);
    expect((await rl.limit({ key: "a" })).success).toBe(false);
  });
  it("isolates keys", async () => {
    const rl = new MemoryRateLimiter(1, 60, () => 1000);
    expect((await rl.limit({ key: "a" })).success).toBe(true);
    expect((await rl.limit({ key: "b" })).success).toBe(true);
    expect((await rl.limit({ key: "a" })).success).toBe(false);
  });
  it("resets after the window elapses", async () => {
    let now = 1000;
    const rl = new MemoryRateLimiter(1, 60, () => now);
    expect((await rl.limit({ key: "a" })).success).toBe(true);
    expect((await rl.limit({ key: "a" })).success).toBe(false);
    now += 60_000;
    expect((await rl.limit({ key: "a" })).success).toBe(true);
  });
});
