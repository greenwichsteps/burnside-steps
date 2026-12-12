import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildServerConfig } from "../../src/node/env";
import { getBlobStore, DEFAULT_TENANT } from "../../src/storage";
import { sweepFsOnce, startFsSweeper } from "../../src/node/sweep";

async function waitUntil(pred: () => Promise<boolean>, timeoutMs = 1000): Promise<boolean> {
  const start = Date.now();
  do {
    if (await pred()) return true;
    await new Promise((r) => setTimeout(r, 5));
  } while (Date.now() - start < timeoutMs);
  return pred();
}

let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), "bs-sweep-")); });
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const NOW = 1_000_000_000_000;
const DAY = 86_400_000;

describe("sweepFsOnce", () => {
  it("deletes default-tenant files older than the window and keeps newer ones", async () => {
    const { env } = buildServerConfig({ DATA_DIR: dataDir, PUBLIC_BASE_URL: "http://x" });
    const store = getBlobStore(env, DEFAULT_TENANT)!;
    const oldH = await store.put(new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    const newH = await store.put(new Blob([new Uint8Array([2])], { type: "image/jpeg" }));
    const shots = join(dataDir, "shots");
    await utimes(join(shots, oldH), new Date(NOW - 100 * DAY), new Date(NOW - 100 * DAY));
    await utimes(join(shots, newH), new Date(NOW - 1 * DAY), new Date(NOW - 1 * DAY));
    const deleted = await sweepFsOnce(env, 30, NOW);
    expect(deleted).toBe(1);
    expect(await store.get(oldH)).toBeNull();
    expect(await store.get(newH)).not.toBeNull();
  });
});

describe("startFsSweeper", () => {
  it("sweeps once on boot and returns a stop function that clears the interval", async () => {
    const { env } = buildServerConfig({ DATA_DIR: dataDir, PUBLIC_BASE_URL: "http://x" });
    const store = getBlobStore(env, DEFAULT_TENANT)!;
    const oldH = await store.put(new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    // Backdate well before any real "now - days" cutoff so the boot sweep deletes it.
    await utimes(join(dataDir, "shots", oldH), new Date(0), new Date(0));
    const stop = startFsSweeper(env, 30);
    try {
      expect(typeof stop).toBe("function");
      expect(await waitUntil(async () => (await store.get(oldH)) === null)).toBe(true);
    } finally {
      stop(); // clears the interval so the test process can exit
    }
  });
});
