// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildId, digestOf, splitOutputs, reportedVersion, bundleOptions, noticesFor, PLACEHOLDER } from "../build.mjs";

// Each report carries the build that sent it (`reported`, which docs/widget-reference.mdx
// documents). With a single mutable rolling URL there is no other way to answer "which build
// produced this report", and a hand-bumped package version stays put across commits that change
// widget/src.

const OUT = fileURLToPath(new URL("../../relay/public/", import.meta.url));
const manifest = JSON.parse(readFileSync(OUT + "widget-manifest.json", "utf8")) as {
  version: string; build: string; reported: string; pinned: string;
  // The entry is not self-contained, so anything mirroring the widget needs
  // to know which other files belong to this build.
  chunks: string[];
};

describe("the build id", () => {
  it("is stable for identical input", () => {
    expect(buildId("same bytes", "same notices")).toBe(buildId("same bytes", "same notices"));
  });

  it("changes when the bundle changes", () => {
    expect(buildId("a", "n")).not.toBe(buildId("b", "n"));
  });

  // The notices are prepended to the shipped file, so a dependency whose license text changed
  // ships different bytes. An id computed over the bundle alone would call them the same build.
  it("changes when the third-party notices change", () => {
    expect(buildId("a", "n")).not.toBe(buildId("a", "m"));
  });

  it("is eight hex characters", () => {
    expect(buildId("a", "n")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("the version the widget reports", () => {
  it("carries the build id alongside the package version", () => {
    expect(reportedVersion("2.0.0", "ab12cd34")).toBe("2.0.0+ab12cd34");
  });

  // relay/src/validate.ts truncates `sdk` to 40 characters. A reported version that overflowed it
  // would arrive in the issue silently cut in half.
  it("fits the relay's 40-character sdk field", () => {
    expect(reportedVersion("2.0.0", "ab12cd34").length).toBeLessThanOrEqual(40);
  });
});

// Against the artifact that ships, not the script that writes it: widget's own test script builds
// first (`pnpm build && vitest run`), so this is the file a relay would serve.
describe("the built widget", () => {
  it("reports a version that identifies the build, not a bare 2.0.0", () => {
    expect(manifest.reported).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{8}$/);
    expect(manifest.reported).not.toBe(manifest.version);
    expect(manifest.reported).toBe(reportedVersion(manifest.version, manifest.build));
  });

  // Past the banner deliberately. The banner names the version too, so asserting over the whole
  // file passes even when the code carries the first pass's placeholder -- which is exactly what a
  // build that forgot its second pass would ship.
  const codeOf = (file: string) => {
    const js = readFileSync(OUT + file, "utf8");
    const end = js.indexOf("*/");
    expect(js.slice(0, 3), "the banner is no longer the first thing in the file").toBe("/*!");
    return js.slice(end + 2);
  };

  it("embeds that exact version in the code it serves, not only in its banner", () => {
    expect(codeOf("widget.js")).toContain(manifest.reported);
  });

  it("ships no trace of the first pass's placeholder", () => {
    expect(readFileSync(OUT + "widget.js", "utf8")).not.toContain(PLACEHOLDER);
  });

  // The rolling and pinned files are the same bytes, asserted where those artifacts are published,
  // so an operator reading a reported version can confirm it against either.
  it("embeds it in the pinned build too", () => {
    expect(codeOf(manifest.pinned)).toContain(manifest.reported);
  });

  // The published id has to be a digest of THIS widget, not a constant that happens to be
  // self-consistent everywhere it appears. Recomputed here from a fresh first pass -- in memory,
  // `write: false`, so the real artifacts are untouched -- and required to match.
  it("publishes an id actually derived from the bundle", async () => {
    const first = await build({ ...bundleOptions(PLACEHOLDER), write: false });
    const expected = digestOf(first.outputFiles!, noticesFor(first.metafile!));
    expect(manifest.build).toBe(expected);
  });
});

// The build produces three files, not one. A build that wrote only outputFiles[0] would build,
// print success, and publish a widget.js importing a chunk that was never written. It would 404 on
// its own code the first time anyone pressed the camera button.
describe("the split build publishes everything it references", () => {
  // Local, and WHOLE-file rather than past the banner: two of these assert on the banner itself,
  // which the outer describe's codeOf deliberately strips.
  const raw = (file: string) => readFileSync(OUT + file, "utf8");
  it("names a chunk in the manifest", () => {
    expect(Array.isArray(manifest.chunks) && manifest.chunks.length,
      "the manifest does not mention the chunks, so nothing mirroring the widget knows they exist")
      .toBeGreaterThan(0);
  });

  // LIMITATION, stated because it is easy to be fooled by. relay/public is gitignored and NOT
  // cleared between builds, and chunk names are content hashes -- so a build that writes only the
  // entry leaves the previous build's chunks in place under the same names, and the check below
  // passes on them: dropping the chunk writes is invisible here while every other case is caught.
  //
  // On a clean checkout, which is what CI has, dropping them fails immediately. The pairing
  // with the count assertion is what makes this useful locally too: an extra file on disk is
  // detectable even when a missing one is not.
  it("publishes exactly the chunks it says it did, and no strays", () => {
    const onDisk = readdirSync(OUT).filter((f) => /^widget-chunk-[\w.-]+\.js$/.test(f)).sort();
    expect(onDisk, "the published chunks and the manifest disagree")
      .toEqual([...(manifest.chunks as string[])].sort());
  });

  it("publishes every file widget.js imports", () => {
    const entry = raw("widget.js");
    const imported = [...entry.matchAll(/["']\.\/(widget-chunk-[\w.-]+\.js)["']/g)].map((m) => m[1]!);
    expect(imported.length, "widget.js imports nothing, so the split did not happen").toBeGreaterThan(0);
    for (const name of imported) {
      expect(() => raw(name), `widget.js imports ${name} and it was never written`).not.toThrow();
    }
  });

  // MIT requires the notice to travel with "all copies or substantial portions". With splitting,
  // snapdom's code is in a chunk -- so a banner on the entry alone attributes a file that does not
  // contain what is attributed, while the file that does ships bare.
  it("carries the third-party notice on every published file, not just the entry", () => {
    for (const name of ["widget.js", ...(manifest.chunks as string[])]) {
      expect(raw(name).slice(0, 600), `${name} ships without the license notice`)
        .toContain("MIT License");
    }
  });

  it("keeps the deferred chunk out of the eager path", () => {
    // The whole point: snapdom must be reached by a DYNAMIC import, or nothing is deferred.
    expect(raw("widget.js"), "snapdom is imported statically and ships to every visitor")
      .toMatch(/import\(["']\.\/widget-chunk-/);
  });

  it("finds the entry among the outputs rather than trusting their order", async () => {
    const built = await build({ ...bundleOptions(PLACEHOLDER), write: false });
    const { entry, chunks } = splitOutputs(built.outputFiles!);
    expect(entry.path.endsWith("/widget.js")).toBe(true);
    expect(chunks.length, "no chunks, so splitOutputs is not being exercised").toBeGreaterThan(0);
    // Order-independent: outputFiles has no documented order, which is what made indexing [0] wrong.
    const reversed = splitOutputs([...built.outputFiles!].reverse());
    expect(reversed.entry.path).toBe(entry.path);
  });
});
