// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { PanelHost } from "../panel-host";

// A top bar that is one flex row and does not wrap sets the page's width on a phone. The kit's
// .ds-app owns the phone layout: below 720px it is one column, the sidebar is one bar above the
// page, and the nav moves into the menu that bar opens, one item per line.
// Covers: the nav never sets the page's width. No horizontal scroll at phone width is measured
// by the browser suite's layout-checks scroll check. jsdom does no layout, so this pins the kit's
// rules and the classes they hang on; it is not a measurement.
const kitCss = () => {
  // admin/package.json, which declares the kit.
  const require = createRequire(new URL("../package.json", import.meta.url));
  return readFileSync(require.resolve("@greenwichsteps/design-system/ui.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, ""); // comments first: the kit's prose names these properties
};

/** The body of every `@media (max-width: 720px)` block, braces balanced. */
function phoneBlocks(css: string): string[] {
  const out: string[] = [];
  const head = /@media\s*\(max-width:\s*720px\)\s*\{/g;
  for (let m; (m = head.exec(css)); ) {
    let depth = 1, i = head.lastIndex;
    for (; i < css.length && depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
    out.push(css.slice(head.lastIndex, i - 1));
  }
  return out;
}

describe("the sidebar stacks above the page on a phone", () => {
  it("the kit's phone rules drop the sidebar column and set the menu's nav in a column", () => {
    const blocks = phoneBlocks(kitCss());
    expect(blocks.length, "control: no 720px block found in the kit, so this proves nothing").toBeGreaterThan(0);
    // `(?:^|[\s}])` so `.ds-app__sidebar .ds-sidenav` or `.ds-app__main` cannot stand in for these.
    expect(blocks.some((b) => /(?:^|[\s}])\.ds-app__menu \.ds-sidenav\s*\{[^}]*flex-direction:\s*column/.test(b)), "the menu's nav is not a column on a phone").toBe(true);
    expect(blocks.some((b) => /(?:^|[\s}])\.ds-app\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(b)), "the shell keeps its sidebar column on a phone").toBe(true);
  });

  it("the shell carries the classes those rules target", async () => {
    // shell.ts reaches dom.ts, which reads #app at module load; there is no DOM in this environment.
    vi.stubGlobal("document", { getElementById: () => null });
    const { shell } = await import("../shell");
    vi.unstubAllGlobals();
    const host = { tabs: [], account: { email: "a@b.c" } } as unknown as PanelHost;
    const html = shell(host, "projects", "");
    expect(html).toContain('class="ds-app"');
    expect(html, "the nav is not inside the phone menu").toMatch(/class="ds-app__menu"[^>]*>\s*<nav class="ds-sidenav"/);
  });
});
