import { describe, it, expect } from "vitest";
import process from "node:process";
import { demoProject, seedArgs, seedCommand, KEY } from "../scripts/seed-dev-kv.mjs";

describe("seed-dev-kv", () => {
  it("writes the key config-store reads for the default tenant", () => {
    // config-store.ts has `const PREFIX = "project:"`, and the default tenant is unprefixed
    // (storage/index.ts scopes only non-default tenants), so this is the exact key.
    expect(KEY).toBe("project:demo");
  });

  it("allows both loopback origins the demo page is served from", () => {
    // wrangler dev serves on localhost:8787; a browser may resolve either spelling, and
    // gate.ts does an exact-match includes() on the Origin header.
    expect(demoProject().origins).toEqual(["http://localhost:8787", "http://127.0.0.1:8787"]);
  });

  it("ships a placeholder team id, not a real one, but lets you override it", () => {
    // A real Linear team id would be meaningless to a forker and has no place as a shipped
    // default. This asserts the UNSET default, so DEMO_TEAM_ID must be cleared (not merely saved)
    // for the duration: anyone who exports it in their shell profile rather than retyping it
    // would otherwise break this assertion.
    const prev = process.env.DEMO_TEAM_ID;
    delete process.env.DEMO_TEAM_ID;
    try {
      expect(demoProject().teamId).toBe("replace-me-local-demo");
      expect(demoProject("team-override").teamId).toBe("team-override");
    } finally {
      if (prev !== undefined) process.env.DEMO_TEAM_ID = prev;
    }
  });

  it("reads the override from the environment, which is the path pnpm dev uses", () => {
    // demoProject("team-override") above exercises the explicit-argument path, but main() never calls
    // it that way: `pnpm dev` runs this script as a plain node process, and .dev.vars is only
    // ever parsed by wrangler, so the only route a developer actually has is the environment.
    const prev = process.env.DEMO_TEAM_ID;
    process.env.DEMO_TEAM_ID = "env-team";
    try { expect(demoProject().teamId).toBe("env-team"); }
    finally { if (prev === undefined) delete process.env.DEMO_TEAM_ID; else process.env.DEMO_TEAM_ID = prev; }
  });

  // wrangler's `kv key put` writes to local storage unless it is given --remote, and --binding
  // resolves through the config file to the real CONFIG namespace. --local is explicit so a change
  // in that default can never turn `pnpm dev` into a silent production write: its own named guard.
  // Asserted on both seedArgs() and seedCommand() — main() spawns the latter, and asserting only
  // on the former would let a future edit to seedCommand's own argv-building slip the flag.
  it("targets LOCAL storage, never remote", () => {
    const args = seedArgs(demoProject());
    expect(args).toContain("--local");
    expect(args).not.toContain("--remote");

    const command = seedCommand(demoProject());
    expect(command).toContain("--local");
    expect(command).not.toContain("--remote");
  });

  it("puts the value under the CONFIG binding", () => {
    const args = seedArgs(demoProject());
    expect(args.slice(0, 4)).toEqual(["kv", "key", "put", KEY]);
    expect(args).toContain("--binding");
    expect(args[args.indexOf("--binding") + 1]).toBe("CONFIG");
    expect(JSON.parse(args[4]!)).toEqual(demoProject());
  });
});

// The project `pnpm dev:review` files the dashboard's own feedback to.
describe("seed-dev-kv review project", () => {
  it("seeds the review project under its own key, locally, with a placeholder team", async () => {
    const { reviewProject, REVIEW_KEY, seedArgs } = await import("../scripts/seed-dev-kv.mjs");
    const prev = process.env.REVIEW_TEAM_ID;
    delete process.env.REVIEW_TEAM_ID;
    try {
      const p = reviewProject();
      expect(REVIEW_KEY).toBe("project:copy-review");
      expect(p.teamId).toBe("replace-me-local-review");
      expect(p.origins).toEqual(["http://localhost:8787", "http://127.0.0.1:8787"]);
      expect(p.tags.map((t: { name: string }) => t.name)).toEqual(["Change wording", "Needs explanation", "Bug"]);
      const args = seedArgs(p, REVIEW_KEY);
      expect(args).toContain(REVIEW_KEY);
      expect(args).toContain("--local");
    } finally { if (prev !== undefined) process.env.REVIEW_TEAM_ID = prev; }
  });
});
