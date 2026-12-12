import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const DS_DIST = dirname(require.resolve("@greenwichsteps/design-system/tokens.css"));

// icon.svg is the relay's default favicon, the tab icon of its status page and admin
// (scripts/copy-assets.mjs copies it from the design system). The design system namespaces every
// mark under a brand directory (design-system PATTERNS.md).
const read = (p: string) => readFileSync(join(DS_DIST, "identity", "burnside", p), "utf8");

describe("the relay's favicon", () => {
  it("icon.svg has the magenta tile and the exact canonical shape geometry", () => {
    const svg = read("icon.svg");
    expect(svg).toContain('rx="8"');
    expect(svg).toContain("fill: #FF4D9D");
    expect(svg).toContain('x="6.2" y="19.8"');
    expect(svg).toContain('x="13.2" y="12.8"');
    expect(svg).toContain('cx="23.2" cy="8.8" r="3.4"');
    expect((svg.match(/class="bs-ink"/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  // The master self-inverts via its own dark-mode media query rather than fill="currentColor":
  // currentColor resolves only when the SVG is inlined, so it could never do the job for an
  // <img>-based consumer.
  it("icon.svg self-inverts instead of relying on currentColor", () => {
    const svg = read("icon.svg");
    expect(svg).toContain("prefers-color-scheme: dark");
  });
});
