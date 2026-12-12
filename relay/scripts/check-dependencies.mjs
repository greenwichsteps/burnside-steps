#!/usr/bin/env node
// The dependency half of the release gate: licenses, git pins and undeclared imports.
//
// Without it nothing in CI looks at dependencies at all: nothing stops a production-path direct
// dependency that carries no license, or a widget bundle that strips the MIT attribution of the
// third-party code it embeds in customer pages.
//
// This lives in relay/scripts so the CI job that runs it, and every fork, has it: forkers need
// this gate more than we do.
//
//   node relay/scripts/check-dependencies.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

class DependencyCheckFailure extends Error {}
const fail = (msg) => { throw new DependencyCheckFailure(msg); };

/**
 * Permissive licenses that are safe to redistribute inside an AGPL project AND inside the widget
 * bundle that runs on a customer's own pages. Deliberately a short list: anything else -- copyleft,
 * source-available, dual-licensed, unknown -- has to be looked at by a person and pinned below with
 * a reason, rather than waved through by a policy nobody remembers writing.
 */
const ALLOWED = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "CC0-1.0",
  "Unlicense",
  "BlueOak-1.0.0",
]);

/**
 * Consciously accepted exceptions. Each needs a reason and an owner, and each is checked in BOTH
 * directions: an unpinned bad license fails, and a pin whose package no longer appears fails too,
 * so this cannot rot into a list of permissions for dependencies that left.
 */
// Empty, which is the outcome this list is for. The design system needs no entry: it is licensed
// upstream (MIT, with its fonts/ directory outside that grant).
//
// This script FAILS on an exception that no longer describes anything installed, so a license
// arriving upstream is what deletes an entry. An allow-list that cannot go stale is worth more than
// the exceptions it holds.
const ACCEPTED = [];

/**
 * A git dependency whose ref is a name rather than a commit.
 *
 * A tag such as `#v0.7.1` is a name its owner can move, so the specifier means "whatever that
 * points at when you resolve it" -- here, in the image, and in every fork. The committed lockfile
 * pins the resolved commit with an integrity hash, so a moved tag cannot reach a
 * `--frozen-lockfile` install; it reaches anyone who regenerates the lockfile, which is every fork
 * that adds a dependency of its own.
 *
 * A property over every manifest rather than a check on one dependency, so the next git
 * dependency is covered too.
 */
const GIT_SPEC = /^(git\+|git:|github:)/;
const FULL_SHA = /#[0-9a-fA-F]{40}$/;

const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/**
 * Every tracked package.json in the repo, with its dependency declarations flattened.
 * @param {string} repoDir
 * @returns {{ file: string, deps: Record<string, string> }[]}
 */
export function manifestsIn(repoDir) {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*package.json"], { encoding: "utf8", cwd: repoDir })
    .split("\n").filter(Boolean).filter((f) => !f.includes("node_modules/"));
  return files.map((file) => {
    const json = JSON.parse(readFileSync(`${repoDir}${file}`, "utf8"));
    /** @type {Record<string, string>} */
    const deps = {};
    for (const field of DEP_FIELDS) Object.assign(deps, json[field] ?? {});
    return { file, deps };
  });
}

export function unpinnedGitDeps(manifests) {
  const out = [];
  for (const { file, deps } of manifests) {
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== "string") continue;
      if (!GIT_SPEC.test(spec) && !spec.includes(".git")) continue;
      if (FULL_SHA.test(spec)) continue;
      out.push({ file, name, spec });
    }
  }
  return out;
}

/**
 * The same git package declared at two different refs.
 *
 * Declaring the design system in every package that imports it (rather than letting them resolve
 * it off the hoisted root) means its commit sha is written out once per manifest. The failure that
 * invites is a bump that misses one: two copies of a redistributed package in one tree, with
 * nothing to say so. Git dependencies only -- registry ranges legitimately differ per package, and
 * reporting those would make this noise nobody reads.
 */
export function conflictingGitDeps(manifests) {
  /** @type {Map<string, Map<string, string[]>>} name -> spec -> files */
  const byName = new Map();
  for (const { file, deps } of manifests) {
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== "string") continue;
      if (!GIT_SPEC.test(spec) && !spec.includes(".git")) continue;
      const specs = byName.get(name) ?? new Map();
      specs.set(spec, [...(specs.get(spec) ?? []), file]);
      byName.set(name, specs);
    }
  }
  return [...byName]
    .filter(([, specs]) => specs.size > 1)
    .map(([name, specs]) => ({ name, declarations: [...specs].map(([spec, files]) => ({ spec, files })) }));
}

function productionLicenses() {
  // pnpm's own resolution rather than a hand-rolled walk of node_modules: it already knows which
  // packages are production-reachable through the workspace, which is the set that actually ships.
  const raw = execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], { encoding: "utf8", cwd: repoRoot() });
  /** @type {Record<string, { name: string, versions: string[] }[]>} */
  const byLicense = JSON.parse(raw);
  return Object.entries(byLicense).flatMap(([license, pkgs]) =>
    pkgs.map((p) => ({ name: p.name, license, versions: p.versions ?? [] })),
  );
}

/**
 * Every bare specifier a package imports, parsed rather than matched.
 *
 * A regex over `from "..."`, `require("...")` and friends is unshippable: it matches prose inside
 * comments and test names as freely as real imports. A gate with that signal-to-noise gets
 * switched off within a week, which is worse than not having one.
 *
 * esbuild is already a devDependency of this package, so the "is it worth a new dependency"
 * question has an answer of "there isn't one". `packages: "external"` makes it PARSE every file
 * and RESOLVE nothing, which is exactly the shape wanted: the metafile lists each bare specifier
 * with no filesystem lookups, and a comment cannot be mistaken for an import because nothing is
 * matching text.
 *
 * @param {string} repoDir
 * @param {string} pkgDir  workspace directory, "" for the repo root
 * @returns {Promise<Set<string>>}
 */
export async function importedSpecifiers(repoDir, pkgDir) {
  const esbuild = await import("esbuild");
  const base = join(repoDir, pkgDir);
  /** @type {string[]} */
  const entryPoints = [];
  const walk = (dir, isRoot) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    // A nested workspace is its own package and is checked as itself. Without this the ROOT
    // manifest is asked to declare every import in the repo, since its directory contains them all.
    if (!isRoot && entries.some((e) => e.isFile() && e.name === "package.json")) return;
    for (const e of entries) {
      // dist/ and public/ are build output: their imports are their sources' imports, already
      // counted, and a bundled file names packages the source never wrote.
      if (e.name === "node_modules" || e.name === "dist" || e.name === "public" || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) { walk(p, false); continue; }
      if (/\.(ts|tsx|mjs|js)$/.test(e.name) && !e.name.endsWith(".d.ts")) entryPoints.push(p);
    }
  };
  walk(base, true);

  /** @type {Set<string>} */
  const found = new Set();
  if (entryPoints.length === 0) return found;

  const result = await esbuild.build({
    entryPoints, bundle: true, packages: "external", metafile: true, write: false,
    outdir: join(base, ".check-dependencies-nowhere"), logLevel: "silent",
    platform: "neutral", format: "esm",
  });
  for (const info of Object.values(result.metafile.inputs)) {
    for (const im of info.imports ?? []) {
      if (im.external && !im.path.startsWith(".") && !im.path.startsWith("/")) found.add(im.path);
    }
  }

  // The one construct esbuild does not RECORD as an import, though it parses it fine: resolution
  // through `createRequire`, which is how copy-assets.mjs and several tests locate the design system.
  //
  // Matched textually, but only after esbuild has stripped the comments, and that is not fastidious:
  // on raw source this file's own explanatory comment contains the literal it looks for, so the
  // check reports findings that are sentences about itself. Strip first, always.
  for (const file of entryPoints) {
    const { code } = await esbuild.transform(readFileSync(file, "utf8"), {
      loader: file.endsWith(".ts") || file.endsWith(".tsx") ? "ts" : "js",
    }).catch(() => ({ code: "" }));
    for (const m of code.matchAll(RESOLVE_CALL)) {
      if (!m[1].startsWith(".") && !m[1].startsWith("/")) found.add(m[1]);
    }
  }
  return found;
}

// Bare builtins are still legal (`import "fs"`), and none of them is ever declared.
// Built from parts so this file never contains the literal string it searches for. Belt and
// braces on top of the comment stripping above, and it costs nothing.
const RESOLVE_CALL = new RegExp(["require", "\\.", "resolve", "\\(\\s*[\"']([^\"']+)[\"']"].join(""), "g");

const NODE_BUILTINS = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto",
  "dgram", "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2", "https",
  "inspector", "module", "net", "os", "path", "perf_hooks", "process", "punycode", "querystring",
  "readline", "repl", "stream", "string_decoder", "timers", "tls", "trace_events", "tty", "url",
  "util", "v8", "vm", "wasi", "worker_threads", "zlib",
]);

/** `@scope/name/sub` -> `@scope/name`; `name/sub` -> `name`. */
function packageOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * @param {Set<string>} specifiers
 * @param {Record<string, string>} deps
 * @returns {string[]} package names imported but not declared
 */
export function undeclaredIn(specifiers, deps) {
  /** @type {Set<string>} */
  const missing = new Set();
  for (const spec of specifiers) {
    if (spec.startsWith("node:")) continue;
    const name = packageOf(spec);
    if (NODE_BUILTINS.has(name)) continue;
    if (!(name in deps)) missing.add(name);
  }
  return [...missing].sort();
}

/**
 * Every workspace package's undeclared imports.
 *
 * BLIND SPOT, stated rather than hidden: a type-only import is erased before the metafile sees it,
 * so a package used ONLY for types is invisible here. `pnpm -r typecheck` fails outright when one
 * is missing, so that case is covered -- just not by this.
 *
 * @param {string} repoDir
 */
export async function undeclaredImports(repoDir) {
  const out = [];
  for (const { file, deps } of manifestsIn(repoDir)) {
    const pkgDir = file.replace(/package\.json$/, "");
    const specs = await importedSpecifiers(repoDir, pkgDir);
    for (const name of undeclaredIn(specs, deps)) {
      out.push({ pkg: pkgDir || ".", specifier: name, file });
    }
  }
  return out;
}

function repoRoot() {
  // fileURLToPath, not `.pathname`: the URL form percent-encodes, so a checkout under a path with a
  // space would name a directory that doesn't exist.
  return fileURLToPath(new URL("../../", import.meta.url));
}

async function main() {
  const found = productionLicenses();

  // An empty result would make every check below pass in silence, which is the failure mode a gate
  // like this dies of: pnpm changing its output shape, or being run before install.
  if (found.length === 0) fail("pnpm reported no production dependencies at all; run this after `pnpm install`");

  const accepted = (pkg) => ACCEPTED.some((a) => a.name === pkg.name && a.license === pkg.license);

  const bad = found.filter((p) => !ALLOWED.has(p.license) && !accepted(p));
  if (bad.length) {
    fail(
      "production dependencies carry licenses that are neither permitted nor consciously accepted:\n" +
        bad.map((p) => `  ${p.name}@${p.versions.join(",")} -- ${p.license}`).join("\n") +
        "\n  Add the license to ALLOWED only if it is genuinely safe to redistribute, or pin the\n" +
        "  package in ACCEPTED with a reason. Do not widen ALLOWED to silence one package.",
    );
  }

  const stale = ACCEPTED.filter((a) => !found.some((p) => p.name === a.name && p.license === a.license));
  if (stale.length) {
    fail(
      "these exceptions no longer describe anything installed, so they are permissions for nothing:\n" +
        stale.map((a) => `  ${a.name} (${a.license}) -- ${a.why}`).join("\n"),
    );
  }

  const manifests = manifestsIn(repoRoot());
  // Same guard-on-the-guard as the license half above: no manifests means the enumeration broke,
  // and a check over nothing passes forever.
  if (manifests.length === 0) fail("found no package.json to check; run this inside the repository");
  const unpinned = unpinnedGitDeps(manifests);
  if (unpinned.length) {
    fail(
      "these dependencies come from git at a ref their owner can move:\n" +
        unpinned.map((u) => `  ${u.file}: ${u.name} -- ${u.spec}`).join("\n") +
        "\n  Pin each to a full commit sha. A tag or branch means the build resolves whatever that\n" +
        "  name points at, here and in every fork.",
    );
  }

  const conflicting = conflictingGitDeps(manifests);
  if (conflicting.length) {
    fail(
      "these packages are declared from git at more than one ref:\n" +
        conflicting.map((c) => `  ${c.name}\n` + c.declarations.map((d) => `    ${d.spec}\n      ${d.files.join(", ")}`).join("\n")).join("\n") +
        "\n  One package, one ref. Two means two copies of it in the tree.",
    );
  }

  const undeclared = await undeclaredImports(repoRoot());
  if (undeclared.length) {
    fail(
      "these packages import something they do not declare:\n" +
        undeclared.map((u) => `  ${u.pkg}: ${u.specifier}`).join("\n") +
        "\n  Node resolves these off the hoisted root today, so they work here and break the moment\n" +
        "  the package is extracted, published, or installed on its own. Declare each one.",
    );
  }

  console.log(`check-dependencies: OK, ${found.length} production packages, ${ACCEPTED.length} accepted exception(s), ${manifests.length} manifests pinned, imports declared`);
}

// Importable for its helpers without running the gate. Same guard as relay/scripts/copy-assets.mjs.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    if (err instanceof DependencyCheckFailure) {
      console.error(`FAILED: ${err.message}`);
      process.exit(1);
    }
    throw err;
  });
}
