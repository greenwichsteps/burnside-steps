// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The website and docs spell it "color", so a dashboard saying "Button colour" leaves a reader
// looking for the docs' name unable to find it on screen. This reads every string literal in the
// dashboard's source (comments stripped first, so a comment ABOUT the British spelling can't trip
// it) and refuses the British spelling.
const DIR = fileURLToPath(new URL("../", import.meta.url));

function literals(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  return [...code.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)].map((m) => m[0]);
}

describe("dashboard text uses US spelling", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));

  it("reads the dashboard's source files", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("never shows 'colour'", () => {
    const hits = files.flatMap((f) =>
      literals(readFileSync(DIR + f, "utf8"))
        .filter((s) => /colour/i.test(s))
        .map((s) => `${f}: ${s.slice(0, 80)}`),
    );
    expect(hits).toEqual([]);
  });
});
