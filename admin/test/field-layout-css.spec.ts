// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Two layout rules the node suite cannot see rendered, so the stylesheet is read (the browser
 * suite measures the site-address row). A bare label (wizard, sign-in) keeps its spacing, and only
 * there (the shell's spacing is .ds-stack's, so no label rule reaches in); a site-address row
 * wraps, giving its hint the whole line under the input.
 */
const css = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the admin stylesheet", () => {
  it("spaces a bare label on the wizard and sign-in screens only", () => {
    const rule = css.match(/([^{}]*label\.ds-label)\s*\{([^}]*)\}/);
    expect(rule, "the label rule is gone").toBeTruthy();
    expect(rule![2]).toMatch(/margin:\s*var\(--ds-space-4\) 0 var\(--ds-space-1\)/);
    expect(rule![1]!.trim(), "reaches into the shell or a .ds-field, doubling the spacing").toBe(":is(.auth, .mk) label.ds-label");
  });

  it("lets a site-address row wrap and gives its hint the whole line, under the input", () => {
    expect(css).toMatch(/\.app-inline\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.app-inline\s*>\s*\.ds-help\s*\{[^}]*flex:\s*1 0 100%/);
  });
});
