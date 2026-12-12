// @vitest-environment node

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseTokens, TOKENS, BRAND, WIDGET_TOKEN_KEYS } from "../src/tokens";
import { STYLES } from "../src/styles";

const require = createRequire(import.meta.url);
const DS_DIST = dirname(require.resolve("@greenwichsteps/design-system/tokens.css"));

const canonical = {
  ...parseTokens(readFileSync(join(DS_DIST, "tokens.css"), "utf8")),
  ...parseTokens(readFileSync(join(DS_DIST, "themes", "burnside.css"), "utf8")),
};

// Mirror `--bs-*` key (widget/src/tokens.ts) → canonical `--ds-*` key (design-system dependency).
// Several names are not a simple prefix swap.
const NAME_MAP: Record<string, string> = {
  "--bs-ink": "--ds-ink",
  "--bs-surface": "--ds-white", // #FFFFFF lives in --ds-white; --ds-surface is a var() ref
  "--bs-magenta": "--ds-accent", // from burnside.css
  "--bs-magenta-press": "--ds-accent-press",
  "--bs-magenta-tint": "--ds-accent-tint",
  "--bs-on-magenta": "--ds-on-accent",
  "--bs-hairline": "--ds-hairline",
  "--bs-muted": "--ds-muted-ink",
  "--bs-hover": "--ds-hover-ink",
  "--bs-error": "--ds-error",
  "--bs-radius-sm": "--ds-radius-sm",
  "--bs-radius-md": "--ds-radius-md",
  "--bs-radius-lg": "--ds-radius-lg",
  "--bs-radius-pill": "--ds-radius-pill",
  "--bs-font-sans": "--ds-font-sans",
  "--bs-font-display": "--ds-font-display",
  "--bs-shadow-pop": "--ds-shadow-pop",
  "--bs-shadow-sm": "--ds-shadow-sm",
  "--bs-on-ink": "--ds-on-ink",
  "--bs-dur": "--ds-dur",
  "--bs-ease": "--ds-ease",
};

describe("design tokens", () => {
  it("parseTokens extracts custom properties from a :root block", () => {
    const out = parseTokens(":root { --a: 1px; --b: #FFF; }");
    expect(out["--a"]).toBe("1px");
    expect(out["--b"]).toBe("#FFF");
  });

  it("design-system dependency defines the core palette and radius with exact values", () => {
    expect(canonical["--ds-accent"]).toBe("#FF4D9D");
    expect(canonical["--ds-ink"]).toBe("#121317");
    expect(canonical["--ds-paper"]).toBe("#F4F2EC");
    expect(canonical["--ds-radius-md"]).toBe("10px");
    expect(canonical["--ds-radius-lg"]).toBe("16px");
  });

  it("widget token mirror does not drift from the design-system dependency", () => {
    const mirror = parseTokens(TOKENS);
    for (const bsKey of WIDGET_TOKEN_KEYS) {
      const dsKey = NAME_MAP[bsKey];
      expect(dsKey, `no name-map entry for ${bsKey}`).toBeDefined();
      expect(canonical[dsKey!], `missing ${dsKey} in the design-system dependency`).toBeDefined();
      expect(mirror[bsKey], `${bsKey} drifted from ${dsKey}`).toBe(canonical[dsKey!]);
    }
  });

  // Every token is written into the :host rule on the customer's page, so each one has to be read.
  // Comments are stripped first: one that names a token is not a use of it.
  it("includes only tokens the stylesheet reads", () => {
    const rules = STYLES.replace(/\/\*[\s\S]*?\*\//g, "");
    const unread = WIDGET_TOKEN_KEYS.filter((k) => !rules.includes(`var(${k})`));
    expect(unread, "written onto every customer page and read by nothing").toEqual([]);
  });

  it("BRAND JS constants match the canonical tokens (for canvas use)", () => {
    expect(BRAND.magenta).toBe(canonical["--ds-accent"]);
    expect(BRAND.ink).toBe(canonical["--ds-ink"]);
    expect(BRAND.paper).toBe(canonical["--ds-paper"]);
  });
});
