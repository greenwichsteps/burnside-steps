// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The shared cap note takes its upgrade advice from the host and names no screen itself. */
describe("the shared cap note", () => {
  it("takes its advice from the host, and projects-list.ts names no account or billing screen", () => {
    const src = readFileSync(fileURLToPath(new URL("../projects-list.ts", import.meta.url)), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    // Precondition, so the negative below can fail: the cap sentence and the host's hint are in the
    // stripped source.
    expect(src).toContain("cap-help");
    expect(src).toContain("host.upgradeHint");
    expect(src, "the shared note names a host's account or billing screen").not.toMatch(/account|billing/i);
  });
});
