// @vitest-environment node

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const at = (rel: string) => join(REPO, rel);

type Manifest = {
  name: string;
  private?: boolean;
  license?: string;
  repository?: unknown;
  version?: string;
  files?: string[];
  bin?: Record<string, string>;
  exports?: Record<string, string>;
  scripts?: Record<string, string>;
  publishConfig?: { access?: string };
  engines?: { node?: string };
  dependencies?: Record<string, string>;
  "burnsidesteps-exports-note"?: string;
};

const read = (rel: string): Manifest => JSON.parse(readFileSync(at(rel), "utf8"));

// Every workspace manifest, found rather than listed. A package added later is covered on
// arrival instead of when someone remembers to extend an array.
function manifests(): { rel: string; pkg: Manifest }[] {
  return readdirSync(REPO, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(at(join(e.name, "package.json"))))
    .map((e) => ({ rel: join(e.name, "package.json"), pkg: read(join(e.name, "package.json")) }));
}

const publishable = () => manifests().filter((m) => m.pkg.private !== true);

describe("publishable packages", () => {
  it("finds workspace manifests to check", () => {
    expect(manifests().length, "no workspace package.json files found").toBeGreaterThan(0);
  });

  // Non-emptiness on the FILTERED set, not on manifests(). Without this, marking every package
  // private would empty the loops below and leave them green while checking nothing, so it is
  // asserted rather than assumed.
  it("finds at least one publishable package", () => {
    expect(publishable().map((m) => m.rel), "nothing is publishable").not.toEqual([]);
  });

  // npm renders a package with no license field as UNLICENSED, and a version cannot be
  // meaningfully unpublished after 72 hours. The same holds for the repo: there must never be a
  // public window where the code is unlicensed.
  it("declares a license on every publishable package", () => {
    const bad = publishable().filter((m) => m.pkg.license !== "AGPL-3.0-or-later");
    expect(bad.map((m) => m.rel), "missing or wrong license field").toEqual([]);
  });

  // For AGPL the route to source is the point, and the npm page has no other one.
  it("declares a repository on every publishable package", () => {
    const bad = publishable().filter((m) => !m.pkg.repository);
    expect(bad.map((m) => m.rel), "no repository field").toEqual([]);
  });

  // npm auto-includes LICENSE regardless of `files`, but it packs from the PACKAGE directory,
  // so the root copy never reaches the tarball.
  it("puts a LICENSE beside every publishable package.json", () => {
    const missing = publishable().filter((m) => !existsSync(at(join(m.rel, "..", "LICENSE"))));
    expect(missing.map((m) => m.rel), "no LICENSE in the package directory").toEqual([]);
  });

  // Two copies of one license drift silently, and the drifted one is the one that ships.
  it("keeps every package LICENSE byte-identical to the root one", () => {
    // Text comparison, not Buffer.equals: relay ships no @types/node (Node globals collide with
    // the Workers ambient types) and reads through the hand-written shim at
    // src/node/node-builtins.d.ts, whose readFileSync is two-argument and returns string. A
    // string comparison is exactly as strict as a byte comparison for text files and is if
    // anything a clearer statement of "these must be identical".
    const root = readFileSync(at("LICENSE"), "utf8");
    const drifted = publishable().filter(
      (m) => readFileSync(at(join(m.rel, "..", "LICENSE")), "utf8") !== root,
    );
    expect(drifted.map((m) => m.rel), "LICENSE has drifted from the root copy").toEqual([]);
  });

  // Two markers plus mutual agreement is not enough, proven by construction: a 12-line, 389-byte
  // file carrying the header, TERMS AND CONDITIONS, the section 13 heading, END OF TERMS AND
  // CONDITIONS and the closing line passes every marker check, while its fourth line reads
  // "ALL RIGHTS RESERVED. You may not copy, modify, or redistribute this software." Markers prove
  // markers are present, not that the AGPL body is.
  //
  // Length and hash are exact, so nothing but the canonical text passes. If the license is ever
  // legitimately replaced, both constants change with it, deliberately: this is the artifact that
  // cannot be corrected after publication, since an npm version cannot be meaningfully unpublished
  // after 72 hours.
  //
  // crypto.subtle rather than node:crypto: relay ships no @types/node and its hand-written shim at
  // src/node/node-builtins.d.ts does not declare node:crypto, while tsconfig.json includes test/.
  // An import would fail typecheck. crypto.subtle is in the Workers ambient types.
  // The text is ASCII, so UTF-8 bytes are the file's bytes.
  it("uses the real AGPL text at the root", async () => {
    const text = readFileSync(at("LICENSE"), "utf8");

    expect(text, "not the GNU AGPL v3 text").toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(text, "not version 3").toContain("Version 3, 19 November 2007");
    expect(text, "missing section 13 (Remote Network Interaction)").toContain(
      "13. Remote Network Interaction; Use with the GNU General Public License.",
    );
    expect(text, "missing the END OF TERMS AND CONDITIONS marker").toContain(
      "END OF TERMS AND CONDITIONS",
    );
    expect(
      text.trim().endsWith("<https://www.gnu.org/licenses/>."),
      "does not end with the real license's closing line",
    ).toBe(true);

    expect(text.length, "LICENSE is not the canonical length").toBe(34523);

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex, "LICENSE is not the canonical AGPL-3.0 text").toBe(
      "0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0",
    );
  });

  // files declares dist and public, both gitignored build outputs. Without a prepack hook a
  // publish from a clean checkout ships a tarball whose bin target does not exist, and
  // `npm pack --dry-run` on a developer machine looks healthy purely because a build has been
  // run there. The working tree is exactly what hides this.
  it("builds every gitignored path it declares in files", () => {
    const ignored = readFileSync(at(".gitignore"), "utf8");
    for (const { rel, pkg } of publishable()) {
      const declared = pkg.files ?? [];
      expect(declared.length, `${rel} declares no files`).toBeGreaterThan(0);

      // Both forms, because .gitignore uses them inconsistently and matching one silently
      // under-reports: one rule is `relay/public/*` (with a `!relay/public/.gitkeep` negation after
      // it) while another is `relay/dist/`. Matching only the trailing-slash form finds
      // dist, misses public, and still passes the non-emptiness check below.
      const dir = join(rel, "..");
      // Match a RULE, not any occurrence: `ignored.includes("relay/dist/")` is satisfied by a
      // comment that mentions it, so deleting the real rules and leaving a comment behind would
      // keep this green. Rules are whole lines; comments start with #.
      const lines = ignored
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "" && !l.startsWith("#"));

      // For the MULTI-SEGMENT paths this compares (`relay/dist`, `relay/public`), a leading
      // slash is redundant and a trailing `/` or `/*` is equivalent, but exact-string matching on
      // the raw line would reject the equivalent spellings `/relay/public/*` and `relay/dist`.
      // Strip the optional `!`, the optional leading slash, and either a trailing slash or a
      // trailing `/*`, so those spellings compare equal.
      //
      // This normalization is NOT valid in general. The leading slash is only cosmetic here
      // because every pattern compared already contains an internal slash and is therefore
      // anchored anyway. For a SINGLE-SEGMENT pattern the leading slash changes the match depth:
      // `data/` matches a `data` directory at any depth, `/data/` only at the root, and this repo's
      // .gitignore deliberately relies on that difference. Do not reuse `normalize` on
      // single-segment patterns.
      const normalize = (line: string) => {
        let p = line;
        if (p.startsWith("!")) p = p.slice(1);
        if (p.startsWith("/")) p = p.slice(1);
        if (p.endsWith("/*")) p = p.slice(0, -2);
        else if (p.endsWith("/")) p = p.slice(0, -1);
        return p;
      };
      const ignoredPaths = new Set(lines.filter((l) => !l.startsWith("!")).map(normalize));
      const negatedPaths = new Set(lines.filter((l) => l.startsWith("!")).map(normalize));

      const built = declared.filter((f) => ignoredPaths.has(`${dir}/${f}`));

      // A later `!` line can cancel a rule this check just matched -- `relay/dist/` followed by
      // `!relay/dist/` still satisfies the match above, but real git no longer ignores the path.
      // Whether that negation wins depends on gitignore's line-order and pattern-specificity
      // rules, which this check does not evaluate. A false pass here is fail-safe -- it just
      // means the check demands a prepack that likely already exists -- but silently guessing is
      // still wrong. Fail loudly instead and say so, rather than accept a rule it cannot verify.
      //
      // Known limit: this detects only a negation spelled as the SAME literal path. A wildcard
      // spelling such as `!relay/di*t/` cancels the rule as far as git is concerned, while
      // `normalize` leaves it as `relay/di*t`, which never equals `relay/dist`, so the guard
      // passes. Only git's own pattern matching (`git check-ignore`) would see that.
      const negationRisk = built.filter((f) => negatedPaths.has(`${dir}/${f}`));
      expect(
        negationRisk,
        `${rel}: ${negationRisk.join(", ")} matched a .gitignore rule that a later "!" line may ` +
          `cancel; this check does not resolve rule order, so verify with \`git check-ignore -v\` ` +
          `by hand`,
      ).toEqual([]);

      expect(built.length, `${rel}: no gitignored paths in files, so this check proved nothing`)
        .toBeGreaterThan(0);
      expect(built, `${rel}: expected both build outputs to be recognized as gitignored`)
        .toEqual(expect.arrayContaining(["dist", "public"]));

      // This only proves the two build scripts are NAMED in prepack, not that running prepack
      // actually produces dist/ and public/ -- `"prepack": "echo \"runs copy-assets.mjs and
      // build-node.mjs\""` builds nothing and still passes both checks below, the same defect the
      // .gitignore rule matching above guards against, one assertion over. This repo cannot prove
      // the hook WORKS without running it, and relay/scripts/verify-pack.mjs already does exactly
      // that in CI: it runs `npm pack` on a clean checkout, inspects the extracted tarball for the
      // files this hook is supposed to produce, and even executes the bin. That is the real proof;
      // this is only a name check, kept because it still catches a prepack that builds nothing at
      // all (`"prepack": "true"`).
      const prepack = pkg.scripts?.prepack ?? "";
      expect(
        prepack,
        `${rel} declares gitignored build outputs (${built.join(", ")}) with no prepack to build them`,
      ).toBeTruthy();
      for (const script of ["copy-assets.mjs", "build-node.mjs"]) {
        expect(prepack, `${rel}: prepack does not run ${script}, so it cannot fill ${built.join(" and ")}`)
          .toContain(script);
      }
    }
  });

  // Without this, `version: "banana"` with `access: "restricted"` passes every other test in this
  // file. Both fail at publish time rather than silently, so this is diagnostics, not a hole: a
  // scoped restricted publish 402s, and the tag-agreement gate in publish-image.yml rejects a
  // version that does not match the tag. Catching them here means finding out on a pull request
  // instead of mid-release.
  it("gives every publishable package a semver version and public access", () => {
    for (const { rel, pkg } of publishable()) {
      expect(pkg.version, `${rel} has no version`).toBeTruthy();
      expect(pkg.version, `${rel} version is not semver: ${pkg.version}`).toMatch(
        /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
      );
      expect(
        pkg.publishConfig?.access,
        `${rel} is scoped, so publishConfig.access must be "public" or npm 402s`,
      ).toBe("public");
    }
  });

  // The bin is the package's whole command surface: `burnside-relay` runs dist/server.js, the file
  // docs/self-host-node.mdx starts. A bin pointing outside files is a package that installs and
  // then cannot start.
  it("keeps every bin target inside a declared files entry", () => {
    for (const { rel, pkg } of publishable()) {
      const bins = Object.values(pkg.bin ?? {});
      expect(bins.length, `${rel} declares no bin`).toBeGreaterThan(0);
      for (const target of bins) {
        const top = target.replace(/^\.\//, "").split("/")[0]!;
        expect(pkg.files, `${rel}: bin ${target} is outside files`).toContain(top);
      }
    }
  });

  // The exports map is the interface for code that builds on the relay from source, not an npm
  // API, and src/ has to ship for it to resolve at all. The note is the only thing telling the
  // next reader that entry points resolving to TypeScript are deliberate; without it, someone
  // "fixes" them and breaks every consumer that builds from source. A substring check against the
  // KEY name only proves the key is present, not that it still explains anything: emptying the
  // value, replacing it with a one-word placeholder, or moving the key elsewhere in the file all
  // leave that check green.
  // Parse the JSON and assert the value itself carries its two load-bearing claims.
  it("ships src and explains why the exports map exists", () => {
    const pkg = read("relay/package.json");
    expect(pkg.files, "src is not shipped, so every declared export resolves to nothing")
      .toContain("src");

    const note = pkg["burnsidesteps-exports-note"];
    expect(note, "no exports-note value declared").toBeTypeOf("string");
    expect(
      (note ?? "").length,
      "exports-note is too short to actually explain anything",
    ).toBeGreaterThan(100);
    expect(
      note,
      "exports-note does not say the subpaths are for code built from source, not npm",
    ).toMatch(/from source/i);
    expect(
      note,
      "exports-note does not say these are NOT a supported npm API",
    ).toMatch(/not a supported npm api/i);
  });

  // npm renders the package directory's README on the package page, and falls back to nothing.
  // An empty page is the first thing a stranger evaluating the package would see.
  it("gives every publishable package a README", () => {
    const missing = publishable().filter((m) => !existsSync(at(join(m.rel, "..", "README.md"))));
    expect(missing.map((m) => m.rel), "no README in the package directory").toEqual([]);
  });
});

describe("relay package manifest", () => {
  const pkg = read("relay/package.json");
  it("is publishable (not private) with a version", () => {
    expect(pkg.private).toBeUndefined();
    expect(typeof pkg.version).toBe("string");
  });
  it("exposes the burnside-relay bin at dist/server.js", () => {
    expect(pkg.bin!["burnside-relay"]).toBe("dist/server.js");
  });
  it("ships dist and public and requires Node >=20", () => {
    expect(pkg.files).toEqual(expect.arrayContaining(["dist", "public"]));
    expect(pkg.engines!.node).toBe(">=20");
  });
  it("has a build:node script and no runtime dependencies", () => {
    expect(pkg.scripts!["build:node"]).toBe("node scripts/build-node.mjs");
    expect(pkg.dependencies ?? {}).toEqual({});
  });
});
