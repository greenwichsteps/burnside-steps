import { describe, it, expect } from "vitest";
import { nodeCompatEnabled, readJsonc, scanWorker } from "./helpers/worker-runtime";

// The relay's Worker must not use what its production runtime does not have. The workerd
// suite cannot catch this -- its plugin runs our code with nodejs_compat on regardless of
// wrangler.jsonc -- so it is checked here, from the module graph wrangler would bundle.

const relayUrl = new URL("../wrangler.jsonc", import.meta.url);
const fixtureUrl = new URL("./fixtures/node-worker/wrangler.jsonc", import.meta.url);

const obsolete = (name: string) =>
  `${name} now runs with nodejs_compat, so Node's globals exist in production and this guard no ` +
  "longer describes a real limit. Delete it, or narrow it to what is still missing.";

describe("the scan", () => {
  it("reports each Node-only global and built-in import the Worker reaches, and nothing else", async () => {
    const { uses } = await scanWorker(fixtureUrl);
    // Exact, so a decoy (comment, string, property, parameter, local binding) that matched would
    // fail this as surely as a real use that was missed. unreachable.js is absent by the same token.
    expect(uses.map((u) => `${u.file}: ${u.use}`).sort()).toEqual([
      "index.js: Buffer",
      'index.js: import "events"',
      'index.js: import "node:crypto"',
      "index.js: process",
      "index.js: setImmediate",
    ]);
  });

  it("scans the relay's real graph: its entry, its modules, and not the Node build", async () => {
    // Without this, a graph that silently resolved nothing would pass the assertion below.
    const { files } = await scanWorker(relayUrl);
    expect(files).toContain("src/index.ts");
    expect(files).toContain("src/admin-auth.ts");
    expect(files.filter((f) => f.startsWith("src/node/"))).toEqual([]);
  });
});

describe("nodeCompatEnabled", () => {
  it("follows the flag, and the date from which wrangler turns it on by default", () => {
    expect(nodeCompatEnabled({ compatibility_date: "2026-07-14" })).toBe(false);
    expect(nodeCompatEnabled({ compatibility_date: "2026-07-14", compatibility_flags: ["nodejs_compat"] })).toBe(true);
    expect(nodeCompatEnabled({ compatibility_date: "2026-08-04" })).toBe(true);
    expect(nodeCompatEnabled({ compatibility_date: "2026-08-04", compatibility_flags: ["no_nodejs_compat"] })).toBe(false);
  });
});

describe("the relay Worker uses only what its runtime provides", () => {
  it("wrangler.jsonc", async () => {
    expect(nodeCompatEnabled(readJsonc(relayUrl)), obsolete("relay/wrangler.jsonc")).toBe(false);
    expect((await scanWorker(relayUrl)).uses).toEqual([]);
  });
});
