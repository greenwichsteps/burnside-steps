// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// A link button inside a sentence, such as the Integrations link when a tracker is gone, is smaller
// than the sentence around it if a rule gives it its own size. A link button takes the size of the
// text it sits in, as a link does: the kit's reset for a <button class="ds-link"> inherits the font,
// and only the setup wizard's status line asks for small.
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const local = strip(readFileSync(new URL("../styles.css", import.meta.url), "utf8"));
const require = createRequire(new URL("../package.json", import.meta.url));
const kit = strip(readFileSync(require.resolve("@greenwichsteps/design-system/ui.css"), "utf8"));

describe("a link button's size", () => {
  it("is inherited from the sentence, by the kit's link-button rule", () => {
    const base = kit.match(/(^|\n)\.ds-link:where\(button\)\s*\{([^}]*)\}/);
    expect(base, "control: the kit has no link-button rule").not.toBeNull();
    expect(base![2]).toContain("font: inherit");
    expect(base![2]).not.toMatch(/font-size/);
  });

  it("is set locally only on the wizard's status line", () => {
    const sized = [...local.matchAll(/([^{}]*\.ds-link[^{}]*)\{([^}]*)\}/g)]
      .filter((m) => /font(-size)?\s*:/.test(m[2]!)).map((m) => m[1]!.trim());
    expect(sized).toEqual([".status .ds-link"]);
  });
});
