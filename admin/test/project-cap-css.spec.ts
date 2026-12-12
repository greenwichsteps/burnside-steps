// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * At the cap New project is disabled, and a disabled button must not claim to be clickable. Run in
 * node: under jsdom, Vite rewrites `new URL(path, import.meta.url)` to an http URL, which
 * `fileURLToPath` refuses.
 */
describe("a disabled button's cursor", () => {
  /**
   * Asserted against the stylesheet, not the rendered button. `getComputedStyle(btn).cursor` in
   * jsdom, which loads no CSS, could never fail: `cursor: pointer` comes from the kit's `.ds-btn`
   * and jsdom does not know that rule exists. Measured in Chrome, a disabled `.ds-btn` without
   * this rule reports `cursor: "pointer"`.
   */
  it("the stylesheet stops a disabled button claiming to be clickable", () => {
    const css = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");
    expect(css.replace(/\/\*[\s\S]*?\*\//g, ""), "a dead control still says clickable")
      .toMatch(/\.ds-btn:disabled[^{]*\{[^}]*cursor:\s*(default|not-allowed)/);
  });
});
