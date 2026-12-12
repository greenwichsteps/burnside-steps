// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The kit resets every margin, so a pair of blocks nobody spaces sits flush, and one inline margin
// per pair drifts. Vertical space between blocks in the shell comes only from `.ds-stack`, and
// this sweep reads EVERY admin module rather than a list of known sites, so a new screen that
// reaches for an inline margin is caught where it is written.
//
// Covers: no in-shell markup spaces itself with an inline margin; none renders the display
// serif or the `.muted` class (the kit's `.ds-note` is used instead). Layout itself is measured in
// the browser suite, not here.
const ADMIN = fileURLToPath(new URL("../", import.meta.url));
const OUTSIDE_SHELL = new Set(["wizard.ts", "app.ts", "auth-screens.ts"]); // outside the sidebar shell
const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const files = readdirSync(ADMIN).filter((f) => f.endsWith(".ts") && !OUTSIDE_SHELL.has(f));
const sources = files.map((f) => ({ f, src: stripComments(readFileSync(ADMIN + f, "utf8")) }));
const offenders = (re: RegExp) => sources.filter(({ src }) => re.test(src)).map(({ f }) => f);
// Class tokens are matched whole, so `ds-h1` does not match `ds-h10` or `app-ds-h1`.
const token = (name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`);

describe("in-shell markup takes its vertical rhythm from .ds-stack", () => {
  it("is read from every admin module in the shell, and stacks somewhere", () => {
    expect(files.length, "the sweep read too few files to prove anything").toBeGreaterThanOrEqual(5);
    expect(sources.some(({ src }) => token("ds-stack").test(src)), "control: no .ds-stack found").toBe(true);
    expect(files, "control: panel.ts is not swept").toContain("panel.ts");
  });

  it("no in-shell markup spaces itself with inline margins", () => {
    expect(offenders(new RegExp("style=[\"'][^\"']*" + "margin"))).toEqual([]);
  });

  it("no in-shell markup uses the display serif", () => {
    const serif = ["ds-h1", "ds-h2", "ds-display"].map(token);
    expect(sources.filter(({ src }) => /class="[^"]*"/.test(src) && [...src.matchAll(/class="([^"]*)"/g)].some((m) => serif.some((t) => t.test(m[1]!)))).map(({ f }) => f)).toEqual([]);
  });

  it("no in-shell text uses the muted class", () => {
    expect(sources.filter(({ src }) => [...src.matchAll(/class="([^"]*)"/g)].some((m) => token("muted").test(m[1]!))).map(({ f }) => f)).toEqual([]);
  });

  // A card with no inline margins and no stack sets its inputs, status line and button row flush.
  // A card with one child does not need it, but the cheap rule is "every card stacks", so adding a
  // second child later cannot open the gap.
  it("every card stacks its children", () => {
    const bare = sources.flatMap(({ f, src }) => [...src.matchAll(/class="([^"]*)"/g)]
      .filter((m) => token("ds-card").test(m[1]!) && !token("ds-stack").test(m[1]!)).map((m) => `${f}: ${m[1]}`));
    expect(bare).toEqual([]);
  });
});
