// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Two layout rules the node suite cannot see rendered, so the stylesheets are read (the browser
 * suite measures the site-address row). A bare label (wizard, sign-in) keeps its spacing, and only
 * there (the shell's spacing is .ds-stack's, so no label rule reaches in); a site-address row is the
 * kit's .ds-field--inline, which wraps and gives its hint the whole line under the input.
 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8"));
const kit = strip(readFileSync(createRequire(new URL("../package.json", import.meta.url)).resolve("@greenwichsteps/design-system/ui.css"), "utf8"));
/** The declarations of the unconditional rule whose selector is exactly `selector`, or null. */
function rule(sheet: string, selector: string): string | null {
  const flat = sheet.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, "");
  for (const m of flat.matchAll(/([^{}]+)\{([^}]*)\}/g)) if (m[1]!.trim().replace(/\s+/g, " ") === selector) return m[2]!;
  return null;
}

describe("the admin stylesheet", () => {
  it("spaces a bare label on the wizard and sign-in screens only", () => {
    const rule = css.match(/([^{}]*label\.ds-label)\s*\{([^}]*)\}/);
    expect(rule, "the label rule is gone").toBeTruthy();
    expect(rule![2]).toMatch(/margin:\s*var\(--ds-space-4\) 0 var\(--ds-space-1\)/);
    expect(rule![1]!.trim(), "reaches into the shell or a .ds-field, doubling the spacing").toBe(":is(.ds-auth, .mk) label.ds-label");
  });

  it("lets a site-address row wrap and gives its hint the whole line, under the input", () => {
    expect(rule(kit, ".ds-field--inline") ?? "", "the kit's inline field does not wrap").toMatch(/flex-wrap:\s*wrap/);
    expect(rule(kit, ".ds-field--inline > .ds-help") ?? "", "the hint does not take the whole line").toMatch(/flex:\s*1 0 100%/);
    // The row is built on it, and no local rule turns the wrap or the hint's line back off.
    const page = readFileSync(fileURLToPath(new URL("../project-page.ts", import.meta.url)), "utf8");
    expect(page, "the site-address row is not the kit's inline field").toMatch(/<div class="ds-field ds-field--inline"><input class="ds-input origin"/);
    // The one local rule on the row is the phone rule that gives the address the whole line.
    const local = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1]!.split(/,(?![^(]*\))/)).map((x) => x.trim()).filter((x) => /\.ds-field--inline(?![\w-])/.test(x));
    expect(local, "a local rule restyles the kit's row").toEqual([".ds-field--inline > .ds-input:is(.origin, #accessKey)"]);
  });
});
