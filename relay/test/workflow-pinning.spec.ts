import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Every `uses:` in these workflows is pinned by SHA, not a moving major tag: these jobs hold
// `packages: write` and push the `latest` image that every self-hoster's `docker compose up`
// pulls. A tag is a name its owner can move, and an action runs with the job's full environment.
//
// Lives in relay/test, as check-dependencies.mjs lives in relay/scripts, so that a fork, which
// inherits these workflows, inherits this check with them.

const DIR = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
const workflows = existsSync(DIR) ? readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)) : [];
const textOf = (f: string) => readFileSync(DIR + f, "utf8");

describe("the workflows", () => {
  // Every assertion below is a filter over a list. An empty list passes them all.
  it("are there to check at all", () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  it("pin every third-party action to a full commit sha", () => {
    const unpinned: string[] = [];
    for (const f of workflows) {
      for (const line of textOf(f).split("\n")) {
        const m = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(line);
        if (!m) continue;
        const ref = m[1]!;
        if (ref.startsWith("./")) continue; // a local composite action is this repository
        if (!/@[0-9a-f]{40}$/.test(ref)) unpinned.push(`${f}: ${ref}`);
      }
    }
    expect(unpinned, `pin these to a commit sha: ${unpinned.join(", ")}`).toEqual([]);
  });

  it("actually contain actions to pin, so the check above is not vacuous", () => {
    const uses = workflows.flatMap((f) => textOf(f).split("\n").filter((l) => /^\s*(?:-\s*)?uses:/.test(l)));
    expect(uses.length).toBeGreaterThan(5);
  });

  // A job-level `env:` is handed to every step in the job, including third-party actions. A
  // username there is a flag telling the job whether credentials exist; a token there is the
  // credential itself, offered to seven steps when one needs it.
  it("keep credentials out of job-level environments", () => {
    const leaked: string[] = [];
    for (const f of workflows) {
      const lines = textOf(f).split("\n");
      let inJobEnv = false;
      for (const line of lines) {
        if (/^\s*env:\s*$/.test(line)) {
          // Job level is four spaces in (jobs: -> <job>: -> env:); a step's own env is deeper.
          inJobEnv = /^ {4}env:\s*$/.test(line);
          continue;
        }
        if (/^\s*\w[\w-]*:/.test(line) && !/^ {6}\S/.test(line)) inJobEnv = inJobEnv && /^ {6}/.test(line);
        if (!inJobEnv) continue;
        const m = /^\s*([A-Z_]*(?:TOKEN|PASSWORD|SECRET|KEY))\s*:/.exec(line);
        if (m) leaked.push(`${f}: ${m[1]}`);
      }
    }
    expect(leaked, `pass these to the one step that needs them: ${leaked.join(", ")}`).toEqual([]);
  });
});

/**
 * The version comment beside a pin is the only human-readable part of it, and it is what somebody
 * reads when asking "are we on a safe release of this action?". A 40-character SHA answers that
 * question to nobody.
 *
 * A stale one is easy to leave behind: bump a SHA in several places and re-label only some of them,
 * and the same pin ends up annotated with two different versions in one file.
 *
 * A wrong annotation is worse than none. It reads as a deliberate decision to stay on an old
 * major, and an auditor who trusts it concludes something false about what actually runs with the
 * job's full environment.
 */
describe("the version comments beside those pins", () => {
  /** Every `uses: owner/repo@sha # comment` across the workflows. */
  const pins = workflows.flatMap((f) =>
    textOf(f).split("\n").flatMap((line) => {
      const m = /^\s*(?:-\s*)?uses:\s*(\S+?)@([0-9a-f]{40})\s*#\s*(\S+)/.exec(line);
      return m ? [{ file: f, action: m[1]!, sha: m[2]!, version: m[3]! }] : [];
    }),
  );

  it("exist to check, so the assertions below are not vacuous", () => {
    expect(pins.length, "no annotated pins found, so this whole block passes for free").toBeGreaterThan(0);
  });

  it("give one version per sha, across every workflow", () => {
    const bySha = new Map<string, Set<string>>();
    for (const p of pins) {
      if (!bySha.has(p.sha)) bySha.set(p.sha, new Set());
      bySha.get(p.sha)!.add(p.version);
    }
    const disagreeing = [...bySha]
      .filter(([, versions]) => versions.size > 1)
      .map(([sha, versions]) => {
        const where = pins.filter((p) => p.sha === sha).map((p) => `${p.file}:${p.version}`).join(", ");
        return `${sha.slice(0, 12)}... is labeled ${[...versions].join(" and ")} (${where})`;
      });
    expect(disagreeing, "one commit cannot be two releases: at least one comment is lying").toEqual([]);
  });

  // The other direction. Two different SHAs sharing a version label is the same defect mirrored:
  // one of them was bumped and kept the old label.
  it("give one sha per version, per action", () => {
    const byKey = new Map<string, Set<string>>();
    for (const p of pins) {
      const k = `${p.action} ${p.version}`;
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k)!.add(p.sha);
    }
    const disagreeing = [...byKey]
      .filter(([, shas]) => shas.size > 1)
      .map(([k, shas]) => `${k} maps to ${shas.size} different commits`);
    expect(disagreeing, "one release cannot be two commits: at least one comment is lying").toEqual([]);
  });
});

/**
 * pnpm's release-age cooldown reaches npm and not the Actions pinned here, which would be the wrong
 * way round: an action runs inside the job with the job's full environment, and a SHA pin defends
 * against a moved tag rather than against a freshly published malicious release.
 * `scripts/check-action-cooldown.mjs` covers the Actions, reading the window out of
 * pnpm-workspace.yaml so the two cooldowns cannot drift apart.
 *
 * That script needs the network and therefore is not a test. This is the half that does not: the
 * exception list is a written-down bypass, and a bypass for a pin that no longer exists is the
 * shape that turns an exception list into permissions nobody reads. The script catches it too, but
 * only when something runs it with a token; this catches it in the suite, immediately, for free.
 */
describe("the action cooldown's written-down exceptions", () => {
  it("each name a pin that is actually in a workflow", async () => {
    const { COOLDOWN_EXCEPTIONS, pins } = await import("../scripts/check-action-cooldown.mjs");
    const present = pins() as { action: string; sha: string }[];
    const orphans = (COOLDOWN_EXCEPTIONS as { action: string; sha: string }[])
      .filter((e) => !present.some((p) => p.action === e.action && p.sha.startsWith(e.sha)))
      .map((e) => `${e.action}@${e.sha}`);
    expect(orphans, "an exception is excusing a pin that is no longer here; delete it").toEqual([]);
  });

  /**
   * The sha is abbreviated so a full 40-character hex run does not land in a public source file and
   * read as a credential to a secret scanner. An abbreviation has to stay long enough to mean one
   * commit: twelve is what git abbreviates to, and a prefix short enough to match two pins would
   * excuse a pin nobody decided about.
   */
  it("abbreviate the sha far enough to still mean one commit", async () => {
    const { COOLDOWN_EXCEPTIONS, pins } = await import("../scripts/check-action-cooldown.mjs");
    const present = pins() as { action: string; sha: string }[];
    for (const e of COOLDOWN_EXCEPTIONS as { action: string; sha: string }[]) {
      expect(e.sha.length, `${e.action}: "${e.sha}" is too short to identify a commit`).toBeGreaterThanOrEqual(12);
      const hits = present.filter((p) => p.action === e.action && p.sha.startsWith(e.sha));
      expect(hits.length, `${e.action}: "${e.sha}" matches ${hits.length} pins, so it excuses more than one`).toBe(1);
    }
  });

  it("each say why, since an exception without a reason is just an allowance", async () => {
    const { COOLDOWN_EXCEPTIONS } = await import("../scripts/check-action-cooldown.mjs");
    for (const e of COOLDOWN_EXCEPTIONS as { action: string; why?: string }[]) {
      expect(e.why?.length ?? 0, `${e.action}: no reason recorded`).toBeGreaterThan(40);
    }
  });
});
