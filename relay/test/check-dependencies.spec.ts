import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { unpinnedGitDeps, conflictingGitDeps, manifestsIn } from "../scripts/check-dependencies.mjs";

// A git dependency is pinned by commit sha, not by a tag such as `git+https://...#v0.7.1`. A tag is
// a name its owner can move, so the specifier says "whatever that name points at when you resolve
// it" -- in our build, in the Docker image, and in every fork. The committed lockfile pins the
// resolved commit with an integrity hash, so a moved tag cannot reach a `--frozen-lockfile`
// install, but it reaches anyone regenerating the lockfile, which includes every fork that adds a
// dependency of its own.
//
// Written as a property over every manifest rather than a check on one dependency: the next git
// dependency will not remember this.

const REPO = fileURLToPath(new URL("../../", import.meta.url));

describe("unpinnedGitDeps", () => {
  const at = (spec: string) => unpinnedGitDeps([{ file: "package.json", deps: { "a-pkg": spec } }]);

  it("reports a git dependency pinned to a tag", () => {
    expect(at("git+https://github.com/o/r.git#v0.7.1")).toHaveLength(1);
  });

  it("reports one pinned to a branch", () => {
    expect(at("git+https://github.com/o/r.git#main")).toHaveLength(1);
  });

  it("reports one with no ref at all", () => {
    expect(at("git+https://github.com/o/r.git")).toHaveLength(1);
  });

  // `#semver:^1.0.0` resolves against the tags in the repo, so it is a moving target twice over.
  it("reports a semver range against a git repo", () => {
    expect(at("git+https://github.com/o/r.git#semver:^1.0.0")).toHaveLength(1);
  });

  // A short sha is not a name, but codeload wants the full one and a 7-character prefix can become
  // ambiguous as a repository grows.
  it("reports an abbreviated commit", () => {
    expect(at("git+https://github.com/o/r.git#b0486f4")).toHaveLength(1);
  });

  it("reports the github: shorthand on a tag", () => {
    expect(at("github:o/r#v1.0.0")).toHaveLength(1);
  });

  it("accepts a full commit sha", () => {
    // Deliberately a fake one: the real pin lives in package.json, and a second copy here would be
    // a second thing to update and a 40-character hex string for a secret scanner to worry about.
    expect(at(`git+https://github.com/o/r.git#${"decafbad".repeat(5)}`)).toEqual([]);
  });

  // A sha somewhere in the URL is not a pinned ref. Anchoring matters: without it, a repository
  // whose own name or path contains a hex run would read as pinned while the ref stayed a tag.
  it("reports a tag ref even when the url contains a sha-shaped string", () => {
    expect(at(`git+https://github.com/o/${"decafbad".repeat(5)}.git#v1.0.0`)).toHaveLength(1);
  });

  // Attributable to the ref, not to the string being long: an ordinary registry range must not be
  // reported, or the check is noise and gets turned off.
  it("says nothing about a registry version", () => {
    expect(at("^4.13.0")).toEqual([]);
    expect(at("workspace:*")).toEqual([]);
    expect(at("catalog:")).toEqual([]);
  });

  it("names the file and package it found, so the failure is actionable", () => {
    const [first] = at("git+https://github.com/o/r.git#v0.7.1");
    expect(first).toMatchObject({ file: "package.json", name: "a-pkg" });
  });
});

describe("conflictingGitDeps", () => {
  const m = (file: string, spec: string) => ({ file, deps: { "a-pkg": spec } });

  // The design system is declared in every manifest that imports it, which means the same commit
  // sha is written out several times. The failure that invites is a bump that misses one: two
  // copies of a redistributed package in one tree, and nothing to say so.
  it("reports one package declared at two different refs", () => {
    const found = conflictingGitDeps([
      m("package.json", "git+https://github.com/o/r.git#" + "a".repeat(40)),
      m("pkg-b/package.json", "git+https://github.com/o/r.git#" + "b".repeat(40)),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]!.name).toBe("a-pkg");
  });

  it("says nothing when every declaration agrees", () => {
    const spec = "git+https://github.com/o/r.git#" + "a".repeat(40);
    expect(conflictingGitDeps([m("package.json", spec), m("pkg-b/package.json", spec)])).toEqual([]);
  });

  // Attributable to git dependencies: registry ranges legitimately differ per package, and
  // reporting those would make this noise nobody reads.
  it("says nothing about registry versions that differ", () => {
    expect(conflictingGitDeps([m("package.json", "^4.1.0"), m("pkg-b/package.json", "^4.2.0")])).toEqual([]);
  });

  it("finds no disagreement in the real tree", () => {
    const found = conflictingGitDeps(manifestsIn(REPO));
    expect(found, `these declare one package at different refs: ${JSON.stringify(found)}`).toEqual([]);
  });

  // The guard on the guard: the design system really is declared more than once, so a version of
  // this check that silently looked at one manifest would pass the case above for the wrong reason.
  it("is looking at a package that really is declared more than once", () => {
    const declaring = manifestsIn(REPO).filter((m) => "@greenwichsteps/design-system" in m.deps);
    expect(declaring.length).toBeGreaterThan(1);
  });
});

describe("manifestsIn", () => {
  /** A throwaway repository with the given files, so the enumeration can be tested on one. */
  const sandbox = (files: Record<string, unknown>, body: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "bs-manifests-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      for (const [rel, json] of Object.entries(files)) {
        mkdirSync(join(dir, rel, ".."), { recursive: true });
        writeFileSync(join(dir, rel), JSON.stringify(json));
      }
      body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // A git devDependency runs in the build like any other, and nothing about a moveable ref is safer
  // there. The design system itself is a devDependency of relay, admin and widget.
  it("reads every kind of dependency declaration", () => {
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      sandbox({ "package.json": { name: "root", [field]: { tool: "git+https://github.com/o/r.git#main" } } }, (dir) => {
        expect(unpinnedGitDeps(manifestsIn(dir + "/")), `${field} was not read`).toHaveLength(1);
      });
    }
  });

  // The ignore rules already keep node_modules out of `git ls-files`, so the explicit filter only
  // earns its place in a repository that does not ignore it. Built here rather than assumed,
  // because a filter nothing can exercise is a filter nobody can trust: without it this fixture
  // reports a dependency tree's worth of manifests as if they were ours.
  it("skips installed packages even where nothing ignores them", () => {
    sandbox({
      "package.json": { name: "root" },
      "node_modules/vendored/package.json": { name: "v", dependencies: { x: "git+https://github.com/o/r.git#main" } },
    }, (dir) => {
      expect(manifestsIn(dir + "/").map((m) => m.file)).toEqual(["package.json"]);
    });
  });
});

describe("against the real tree", () => {
  it("finds a manifest to check at all", () => {
    // A gate that silently checks nothing passes forever. This is the guard on the guard.
    const files = manifestsIn(REPO);
    expect(files.length).toBeGreaterThan(1);
    expect(files.some((m) => m.file === "package.json")).toBe(true);
  });

  it("declares no git dependency on anything that can move", () => {
    const found = unpinnedGitDeps(manifestsIn(REPO));
    expect(found, `pin these to a full commit sha: ${JSON.stringify(found)}`).toEqual([]);
  });

  // The pin has to be the commit the build actually resolves, not merely some sha.
  it("pins the design system to the commit the lockfile resolves, in every manifest", () => {
    const specs = manifestsIn(REPO).flatMap(({ file, deps }) => {
      const spec = deps["@greenwichsteps/design-system"];
      return spec === undefined ? [] : [{ file, sha: spec.split("#")[1] ?? "" }];
    });
    expect(specs.length, "no manifest declares the design system").toBeGreaterThan(0);
    // The lockfile records the tarball it resolved and its integrity hash, so agreeing with it is
    // what makes the pin real. Deliberately not a `git ls-remote`: a network call would make the
    // suite depend on GitHub being up to tell us about a string we already have twice.
    const lock = readFileSync(REPO + "pnpm-lock.yaml", "utf8");
    for (const { file, sha } of specs) expect(lock, `${file} pins a commit the lockfile does not resolve`).toContain(`/${sha}`);
  });
});

/**
 * Every bare specifier a package imports should be declared by that package.
 *
 * Node's resolution walks up to the root `node_modules`, so an undeclared import works until
 * someone extracts the package on its own, and nothing else looks.
 *
 * A regex over `from "..."` is unshippable: it matches prose inside comments and test names as
 * freely as real imports. A gate with that signal-to-noise is switched off within a week, which is
 * worse than not having one.
 *
 * This parses instead, with esbuild -- already a devDependency of this package, so it costs no new
 * dependency. It is fast, and a comment cannot be mistaken for an import because nothing is
 * matching text.
 *
 * TWO BLIND SPOTS, both stated rather than hidden:
 *   - Type-only imports are erased before the metafile sees them. A package used ONLY for types is
 *     invisible here -- and already caught by `pnpm -r typecheck`, which fails outright when one is
 *     missing. Covered, just not by this.
 *   - `require.resolve()` through `createRequire` is not an import esbuild records. copy-assets.mjs
 *     and several tests resolve the design system that way, so that one construct is matched
 *     textually, which is narrow enough to be quiet where `from "..."` is not.
 */
describe("undeclaredImports", () => {
  // The first bundles every package in the repo and the second all of relay, either of which can
  // take longer than the 5s default when every suite runs at once on a busy machine.
  const WHOLE_TREE_TIMEOUT = 30_000;

  it("finds nothing undeclared in the real tree", async () => {
    const { undeclaredImports } = await import("../scripts/check-dependencies.mjs");
    const found = await undeclaredImports(REPO);
    expect(found.map((f) => `${f.pkg} imports ${f.specifier} (${f.file})`),
      "a package imports something it does not declare, so extracting it breaks").toEqual([]);
  }, WHOLE_TREE_TIMEOUT);

  it("actually inspected something", async () => {
    const { importedSpecifiers } = await import("../scripts/check-dependencies.mjs");
    const specs = await importedSpecifiers(REPO, "relay");
    // Guard on the guard: a build that silently produced nothing would report a clean tree forever.
    expect(specs.size, "the parse found no imports at all in relay").toBeGreaterThan(3);
  }, WHOLE_TREE_TIMEOUT);

  it("sees an import that is not declared", async () => {
    const { undeclaredIn } = await import("../scripts/check-dependencies.mjs");
    expect(undeclaredIn(new Set(["axe-core", "vitest"]), { vitest: "^4" }))
      .toEqual(["axe-core"]);
  });

  it("ignores node builtins, which are never declared", async () => {
    const { undeclaredIn } = await import("../scripts/check-dependencies.mjs");
    expect(undeclaredIn(new Set(["node:fs", "fs", "node:crypto"]), {})).toEqual([]);
  });

  /**
   * Why comments are stripped before matching.
   *
   * esbuild does not record resolution through `createRequire` as an import, so that one construct
   * is matched textually. Over raw source, the explanatory comment above the matcher contains the
   * very literal it looks for -- so the check reports findings that are sentences about itself.
   * Stripping first is what prevents it.
   *
   * The literal is assembled from parts here for the same reason the matcher is: a test file is a
   * source file, and spelling it out would make this test the next false positive.
   */
  it("does not mistake a comment for a resolution call", async () => {
    const { importedSpecifiers } = await import("../scripts/check-dependencies.mjs");
    const dir = mkdtempSync(join(tmpdir(), "bs-imports-"));
    const call = ["require", ".", "resolve"].join("");
    writeFileSync(join(dir, "a.mjs"), [
      `// Explaining that ${call}("not-a-real-package") is the thing we look for.`,
      `/* And in a block comment too: ${call}("also-not-real") */`,
      `import { x } from "genuinely-imported";`,
      `export const y = x;`,
    ].join("\n"));
    const specs = await importedSpecifiers(dir + "/", "");
    expect([...specs], "a comment was read as a dependency").toEqual(["genuinely-imported"]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("still sees a real resolution call", async () => {
    const { importedSpecifiers } = await import("../scripts/check-dependencies.mjs");
    const dir = mkdtempSync(join(tmpdir(), "bs-imports-"));
    const call = ["require", ".", "resolve"].join("");
    writeFileSync(join(dir, "b.mjs"), `export const p = ${call}("some-package/entry.css");`);
    const specs = await importedSpecifiers(dir + "/", "");
    expect([...specs], "the one construct esbuild cannot see went unseen here too")
      .toContain("some-package/entry.css");
    rmSync(dir, { recursive: true, force: true });
  });

  // `@burnsidesteps/relay/storage` is declared as `@burnsidesteps/relay`. Comparing the whole
  // specifier would report every subpath import in the repo as undeclared.
  it("matches a subpath import against the package that provides it", async () => {
    const { undeclaredIn } = await import("../scripts/check-dependencies.mjs");
    expect(undeclaredIn(new Set(["@burnsidesteps/relay/storage", "lodash/get"]),
      { "@burnsidesteps/relay": "workspace:*" })).toEqual(["lodash"]);
  });
});
