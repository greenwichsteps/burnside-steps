#!/usr/bin/env node
// The npm release cooldown, extended to the GitHub Actions it does not cover.
//
// THE GAP. `pnpm-workspace.yaml` sets `minimumReleaseAge` so a newly published npm version cannot
// reach a build inside the window where a compromised release is usually noticed and unpublished.
// That is a pnpm setting: it governs the npm registry and nothing else. This repository also pins
// eight third-party GitHub Actions, and nothing in pnpm holds them to the same bar.
//
// The argument is stronger for an action, not weaker. An action runs inside the job, with the job's
// full environment, which is why these are pinned to SHAs. But a SHA pin defends against a TAG
// BEING MOVED, which is a different attack from a freshly published malicious release: pin the bad
// SHA and the pin faithfully installs the bad code. Without this check an action six days past
// publication lands and nothing objects, while an npm package six days old is refused.
//
// WHY A SCRIPT AND NOT A TEST. Publication dates live on GitHub, so this needs the network, and
// the suite is hermetic on purpose: the fact being checked is not in the repository. Wired into
// CI so it actually runs: a guard nothing runs is not a guard.
//
// WHY relay/scripts. The CI workflow (.github/workflows/ci.yml) calls this, so it lives where the
// workflow that runs it, and every fork, has it. Same reason check-dependencies.mjs and
// workflow-pinning.spec.ts sit in relay: a fork inherits these workflows and wants this cooldown
// as much as we do, arguably more.
//
// Usage:  node relay/scripts/check-action-cooldown.mjs [--json]
//         GITHUB_TOKEN is used when present; without it the API allows 60 requests an hour, which
//         is enough for these pins but shared per IP on a runner.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../../", import.meta.url);
const read = (p) => readFileSync(fileURLToPath(new URL(p, ROOT)), "utf8");
const asJson = process.argv.includes("--json");

/**
 * Deliberate exceptions, in pnpm's own shape and for pnpm's own stated reason: it records a bypass
 * in a `minimumReleaseAgeExclude` block rather than letting one through quietly, because an
 * exception nobody can see is not a record of anything.
 *
 * Checked in BOTH directions below. An entry whose pin has aged past the window, or whose pin is no
 * longer in any workflow, FAILS -- otherwise this list rots into a set of permissions nobody reads.
 *
 * @type {{ action: string, sha: string, why: string }[]} */
export const COOLDOWN_EXCEPTIONS = [];

/** The window, read from pnpm-workspace.yaml rather than restated, so the npm cooldown and the
 *  Actions cooldown cannot drift apart. Changing one changes both. */
function windowMs() {
  const src = read("pnpm-workspace.yaml").replace(/^\s*#.*$/gm, "");
  const m = /^minimumReleaseAge:\s*(\d+)\s*$/m.exec(src);
  if (!m) {
    console.error("pnpm-workspace.yaml no longer sets minimumReleaseAge, so there is no window to "
      + "hold these pins to. Either restore it or delete this check deliberately.");
    process.exit(1);
  }
  return Number(m[1]) * 60_000;
}

/** Every SHA-pinned action, with the version label beside it. workflow-pinning.spec.ts already
 *  proves those labels are consistent (one version per SHA, one SHA per version), which is what
 *  makes the label safe to use as a release-lookup key below. */
export function pins() {
  const dir = "./.github/workflows/";
  const out = [];
  for (const f of readdirSync(fileURLToPath(new URL(dir, ROOT))).filter((n) => /\.ya?ml$/.test(n))) {
    const text = read(dir + f);
    for (const line of text.split("\n")) {
      const m = /^\s*(?:-\s*)?uses:\s*([\w.-]+\/[\w.-]+)@([0-9a-f]{40})(?:\s*#\s*(\S+))?/.exec(line);
      if (m) out.push({ file: f, action: m[1], sha: m[2], label: m[3] ?? null });
    }
  }
  // One entry per distinct pin: the same action appears in several jobs and its age is one fact.
  const seen = new Map();
  for (const p of out) if (!seen.has(`${p.action}@${p.sha}`)) seen.set(`${p.action}@${p.sha}`, p);
  return [...seen.values()];
}

const gh = async (path) => {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (res.status === 403 || res.status === 429) {
    console.error(`GitHub API refused ${path} (${res.status}). Rate limited: set GITHUB_TOKEN. `
      + "Exiting non-zero rather than reporting these pins as fine, because an unanswered question "
      + "is not a pass.");
    process.exit(1);
  }
  return res.ok ? res.json() : null;
};

/**
 * When this pin became installable. The LATER of the commit and, when the label names a release,
 * that release's publication.
 *
 * Both, because they answer different halves and neither alone is right. The commit is when the
 * code came into existence; the release is when it became a thing people install. A release can be
 * published a day after its commit, so commit-date-alone would call it a day older than it was
 * installable -- and at a six-versus-seven-day boundary that day is the whole question. A bare SHA
 * with no matching release falls back to the commit, which is all there is to go on.
 */
async function installableAt(pin) {
  const commit = await gh(`repos/${pin.action}/commits/${pin.sha}`);
  const commitAt = commit?.commit?.committer?.date ?? commit?.commit?.author?.date ?? null;
  if (!commitAt) return { at: null, from: "unknown" };
  let at = commitAt, from = "commit";
  if (pin.label) {
    const rel = await gh(`repos/${pin.action}/releases/tags/${pin.label}`);
    if (rel?.published_at && Date.parse(rel.published_at) > Date.parse(commitAt)) {
      at = rel.published_at;
      from = `release ${pin.label}`;
    }
  }
  return { at, from };
}

/**
 * Only when invoked directly. One small check does not need a separate library file and runner,
 * so the run is guarded instead and the module stays importable -- which is what lets
 * workflow-pinning.spec.ts hold the exception list hermetically, with no network.
 */
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

async function main() {
  const win = windowMs();
  const all = pins();
  if (all.length === 0) {
    console.error("no SHA-pinned actions found, so this check would pass by finding nothing.");
    process.exit(1);
  }

  const now = Date.now();
  const rows = [];
  for (const pin of all) {
    const { at, from } = await installableAt(pin);
    const excepted = COOLDOWN_EXCEPTIONS.find((e) => e.action === pin.action && pin.sha.startsWith(e.sha));
    const ageMs = at ? now - Date.parse(at) : null;
    rows.push({ ...pin, at, from, ageDays: ageMs === null ? null : Math.floor(ageMs / 86_400_000),
      tooNew: ageMs !== null && ageMs < win, unknown: at === null, excepted: !!excepted });
  }

  const days = Math.round(win / 86_400_000);
  if (asJson) {
    console.log(JSON.stringify({ windowDays: days, pins: rows, exceptions: COOLDOWN_EXCEPTIONS }, null, 2));
  } else {
    console.log(`action cooldown, ${days}-day window from pnpm-workspace.yaml\n`);
    for (const r of rows) {
      const state = r.unknown ? "UNKNOWN" : r.tooNew ? (r.excepted ? "too new, excepted" : "TOO NEW") : "ok";
      console.log(`  ${r.action.padEnd(28)} ${String(r.ageDays ?? "?").padStart(4)}d  ${state.padEnd(18)} (${r.from})`);
    }
  }

  // A pin younger than the window with nothing written down about it.
  const offenders = rows.filter((r) => r.tooNew && !r.excepted);
  // A pin whose age could not be established. Not a pass: see gh() above.
  const unknown = rows.filter((r) => r.unknown);
  // Both directions. An exception that is no longer earning its place must go, or the list becomes
  // permissions nobody reads.
  const stale = COOLDOWN_EXCEPTIONS.filter((e) => {
    const pin = rows.find((r) => r.action === e.action && r.sha.startsWith(e.sha));
    return !pin || !pin.tooNew;
  });

  const problems = [];
  for (const o of offenders) {
    problems.push(`${o.action}@${o.sha.slice(0, 12)} is ${o.ageDays}d old, inside the ${days}-day `
      + `window (${o.from}). Wait it out, or add an entry to COOLDOWN_EXCEPTIONS saying why not.`);
  }
  for (const u of unknown) {
    problems.push(`${u.action}@${u.sha.slice(0, 12)}: could not establish when this became installable.`);
  }
  for (const s of stale) {
    const pin = rows.find((r) => r.action === s.action && r.sha.startsWith(s.sha));
    problems.push(`COOLDOWN_EXCEPTIONS entry for ${s.action}@${s.sha.slice(0, 12)} is no longer needed `
      + (pin ? `(the pin is now ${pin.ageDays}d old). Delete it.` : "(that pin is in no workflow). Delete it."));
  }

  if (problems.length) {
    console.error(`\nFAILED:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`\nAll ${rows.length} pins are past the ${days}-day window, or excepted with a reason.`);
}
