// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// A link button inside a sentence, such as the Integrations link when a tracker is gone, is smaller
// than the sentence around it if .linklike sets its own extra-small size. A link button takes the
// size of the text it sits in, as a link does; only the setup wizard's status line asks for small.
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe(".linklike", () => {
  it("the base rule sets no size of its own", () => {
    const base = css.match(/(^|\n)\.linklike\s*\{([^}]*)\}/);
    expect(base, "control: no base .linklike rule").not.toBeNull();
    expect(base![2]).toContain("font: inherit");
    expect(base![2]).not.toMatch(/font-size/);
  });
});
