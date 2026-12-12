import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// `pnpm dev` serves widget/demo/index.html, which posts as project "demo". Nothing declares that
// project: relay/wrangler.jsonc declares no projects, so the template a fork deploys ships none.
// Without this seed the demo widget 403s in gate.ts, and the only manual recovery is an
// ADMIN_SETUP_TOKEN secret plus the admin wizard.
//
// So: seed the project into LOCAL miniflare KV instead of putting it in the config. The
// template stays clean for forks and `pnpm dev` works out of the box.

export const KEY = "project:demo"; // config-store.ts's PREFIX + id; default tenant is unprefixed

export function demoProject(teamId = process.env.DEMO_TEAM_ID || "replace-me-local-demo") {
  return { teamId, origins: ["http://localhost:8787", "http://127.0.0.1:8787"] };
}

/**
 * The project `pnpm dev:review` files the admin dashboard's own feedback to (copy-assets.mjs
 * puts the widget on the dashboard). Its tags say what kind of change a line needs. The team comes
 * from REVIEW_TEAM_ID, or is chosen on the project's page once a tracker is connected, so no real
 * team id is written into the repo.
 */
export const REVIEW_KEY = "project:copy-review";
export function reviewProject(teamId = process.env.REVIEW_TEAM_ID || "replace-me-local-review") {
  return {
    name: "Copy review",
    teamId,
    origins: ["http://localhost:8787", "http://127.0.0.1:8787"],
    tags: [
      { id: "wording", name: "Change wording" },
      { id: "explain", name: "Needs explanation" },
      { id: "bug", name: "Bug" },
    ],
  };
}

// The pinned wrangler writes `kv key put` to local storage unless it is given --remote, and
// --binding resolves through the config file to the real CONFIG namespace. --local is explicit so
// a change in that default can never turn `pnpm dev` into a production write.
// relay/test/seed-dev-kv.spec.ts guards it by name.
export function seedArgs(project, key = KEY) {
  return ["kv", "key", "put", key, JSON.stringify(project), "--binding", "CONFIG", "--local"];
}

// Not a bare `wrangler`: `pnpm dev` runs this via `node relay/scripts/seed-dev-kv.mjs` from the
// repo root, and pnpm's PATH augmentation for that invocation only covers the root package's own
// node_modules/.bin, not relay's — so a bare spawnSync("wrangler", ...) fails to find the binary
// with ENOENT. Routing through `pnpm exec`, scoped to this directory via cwd, resolves relay's own
// wrangler the same way every other wrangler invocation in this repo's package.json does. Exported
// (not inlined into main) so the --local safety test covers the argv actually spawned, not just the
// seedArgs() helper underneath it.
export function seedCommand(project, key = KEY) {
  return ["exec", "wrangler", ...seedArgs(project, key)];
}

function wrangler(args) {
  // No `shell` option: with shell:true on Windows, Node joins argv with spaces for cmd.exe,
  // which strips double quotes — and JSON.stringify(project) is all quotes. That would seed
  // malformed JSON instead of failing. Better to fail loudly on an unsupported platform than
  // silently corrupt the value.
  return spawnSync("pnpm", args, { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8" });
}

function seed(project, key, what) {
  const r = wrangler(seedCommand(project, key));
  // Non-fatal on purpose: a failed seed should not stop `wrangler dev` from starting. You would
  // otherwise lose the whole dev loop over a demo project.
  if (r.status !== 0) {
    console.warn(`Could not seed ${what} (${r.status}). Its widget will 403.`);
    // spawnSync sets status:null and stderr:null on a spawn failure (e.g. ENOENT): the actual
    // cause lives on r.error.
    if (r.error) console.warn(r.error.message);
    if (r.stderr) console.warn(r.stderr.trim());
    return;
  }
  console.log(`Seeded ${key} → local CONFIG KV`);
}

function main(review) {
  seed(demoProject(), KEY, "the demo project");
  if (!review) return;
  // Only when missing: the review project is edited on its own page (team, connection), and
  // reseeding on every start would throw that away.
  const existing = wrangler(["exec", "wrangler", "kv", "key", "get", REVIEW_KEY, "--binding", "CONFIG", "--local"]);
  if (existing.status === 0 && existing.stdout.trim().startsWith("{")) { console.log(`${REVIEW_KEY} already set; leaving it`); return; }
  seed(reviewProject(), REVIEW_KEY, "the copy-review project");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.includes("--review"));
