// @vitest-environment node

// widget/build.mjs sets `legalComments: "none"`, so the artifact every relay serves into
// third-party pages carries the notices its bundled dependencies require only through its banner.
// Without one, the build ships snapdom's code with no license name and no copyright string
// anywhere in it.
//
// `legalComments: "eof"` would change nothing. esbuild only preserves comments it recognizes as
// legal (`//!`, `/*!`, `@license`, `@preserve`), and snapdom's dist files contain none of
// those markers. The build would look fixed, the bytes would be identical, and a test asserting
// the option's value rather than the artifact's content would agree. An explicit banner is the
// only thing that puts the notice in the file.
//
// The package list is derived by running esbuild's own module resolution, NOT by reading whatever
// build.mjs recorded. That is the difference between a guard and a mirror: asking the build what
// it bundled and then checking it attributed those exact things proves only that it is
// self-consistent. A dependency added next year, bundled and unattributed, fails here.

import { describe, it, expect, beforeAll } from "vitest";
import { build } from "esbuild";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";

const BUNDLE = resolve(process.cwd(), "../relay/public/widget.js");

/** The package root for a bundled input path. pnpm nests, so the LAST node_modules segment wins. */
function packageRootOf(input: string): string | null {
  const abs = resolve(process.cwd(), input);
  const i = abs.lastIndexOf("/node_modules/");
  if (i === -1) return null;
  const rest = abs.slice(i + "/node_modules/".length).split("/");
  const name = rest[0]!.startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]!;
  return join(abs.slice(0, i), "node_modules", name);
}

let bundledPackages: { name: string; root: string }[];
let bundle: string;

beforeAll(async () => {
  const result = await build({
    entryPoints: ["src/index.ts"],
    bundle: true, format: "iife", target: ["es2020"],
    define: { __WIDGET_VERSION__: '"0.0.0-test"' },
    metafile: true, write: false,
  });
  const roots = new Map<string, string>();
  for (const input of Object.keys(result.metafile.inputs)) {
    const root = packageRootOf(input);
    if (!root) continue;
    const name = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name as string;
    roots.set(name, root);
  }
  bundledPackages = [...roots].map(([name, root]) => ({ name, root }));

  // The artifact is a BUILD OUTPUT under the gitignored relay/public, so it exists only after
  // `node build.mjs` has run, which is why this package's test script builds first. Named here
  // rather than left to surface as a bare ENOENT from readFileSync, which on a clean checkout is a
  // stack trace that says nothing about the cause.
  if (!existsSync(BUNDLE)) {
    throw new Error(`${BUNDLE} does not exist. This spec inspects the built bundle; run \`pnpm --dir widget build\` first (the package's test script does this for you).`);
  }
  bundle = readFileSync(BUNDLE, "utf8");
});

describe("third-party attribution in the shipped widget", () => {
  // A guard on the guard. If module resolution changes and nothing is found to be bundled, every
  // assertion below passes over an empty list and says nothing at all.
  it("finds the third-party code that is actually bundled", () => {
    expect(bundledPackages.map((p) => p.name), "no bundled dependency found, so the checks below are vacuous")
      .toContain("@zumer/snapdom");
  });

  it("carries each bundled package's copyright line", () => {
    const missing: string[] = [];
    for (const { name, root } of bundledPackages) {
      const licenseFile = readdirSync(root).find((f) => /^licen[cs]e/i.test(f));
      expect(licenseFile, `${name} ships no LICENSE file, so there is nothing to reproduce -- check its terms by hand`).toBeDefined();
      const text = readFileSync(join(root, licenseFile!), "utf8");
      const copyright = text.split("\n").find((l) => /copyright/i.test(l))?.trim();
      expect(copyright, `${name}'s LICENSE has no copyright line`).toBeTruthy();
      if (!bundle.includes(copyright!)) missing.push(`${name}: ${copyright}`);
    }
    expect(missing, "bundled into customer pages with the notice its license requires stripped").toEqual([]);
  });

  // MIT requires the permission notice, not just the copyright line: "The above copyright notice
  // and this permission notice shall be included in all copies or substantial portions".
  it("carries the permission notice too, which is what MIT actually asks for", () => {
    const missing: string[] = [];
    for (const { name, root } of bundledPackages) {
      const licenseFile = readdirSync(root).find((f) => /^licen[cs]e/i.test(f));
      if (!licenseFile) continue;
      const text = readFileSync(join(root, licenseFile), "utf8");
      if (!/permission is hereby granted/i.test(text)) continue; // not an MIT-shaped license
      if (!bundle.includes("Permission is hereby granted")) missing.push(name);
    }
    expect(missing, "the copyright line alone does not satisfy MIT").toEqual([]);
  });

  // The break this catches that a build-option assertion would not: `legalComments: "eof"` on a
  // dependency with no legal-comment markers produces a byte-identical bundle. Checking the
  // artifact is the only check that can tell the difference.
  it("proves the notice is in the artifact, not merely requested in the build config", () => {
    expect(existsSync(BUNDLE), "no built bundle to inspect -- run the build first").toBe(true);
    expect(bundle).toMatch(/Copyright \(c\)/i);
  });
});
