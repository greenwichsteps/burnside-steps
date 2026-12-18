// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

/**
 * At the cap New project is disabled, and a disabled button must not claim to be clickable. Run in
 * node: under jsdom, Vite rewrites `new URL(path, import.meta.url)` to an http URL, which
 * `fileURLToPath` refuses.
 */
describe("a disabled button's cursor", () => {
  /**
   * Asserted against the stylesheets, not the rendered button. `getComputedStyle(btn).cursor` in
   * jsdom, which loads no CSS, could never fail: `cursor: pointer` comes from the kit's `.ds-btn`
   * and jsdom does not know that rule exists. The kit's disabled rule sets it back, and nothing
   * local may set it to pointer again.
   */
  it("the kit stops a disabled button claiming to be clickable, and no local rule undoes it", () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
    const require = createRequire(fileURLToPath(new URL("../package.json", import.meta.url)));
    const kit = strip(readFileSync(require.resolve("@greenwichsteps/design-system/ui.css"), "utf8"));
    expect(kit, "a dead control still says clickable")
      .toMatch(/\.ds-btn:disabled[^{]*\{[^}]*cursor:\s*(default|not-allowed)/);
    const local = strip(readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8"));
    expect(local).not.toMatch(/:disabled[^{]*\{[^}]*cursor:\s*pointer/);
  });
});
