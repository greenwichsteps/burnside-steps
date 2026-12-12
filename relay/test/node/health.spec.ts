import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildServerConfig } from "../../src/node/env";
import { handleHealth, resetHealthCache } from "../../src/health";

// The probes go through getConfigStore/getBlobStore rather than env.CONFIG/env.SHOTS, so
// that the self-host answers about the stores it actually has -- a JSON file and a directory of
// screenshots -- instead of reporting ok having checked nothing. Asserted here rather than assumed,
// because a probe written against the Cloudflare bindings would pass every Workers test and report
// `checked: []` on every Docker deployment.

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bs-health-")); resetHealthCache(); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("health on the Node self-host", () => {
  it("probes the filesystem-backed stores, not an unbound Cloudflare binding", async () => {
    const { env } = buildServerConfig({ DATA_DIR: dir });
    const r = await handleHealth(env);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, checked: ["config", "blobs"], failing: [] });
  });
});
