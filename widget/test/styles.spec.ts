import { describe, it, expect } from "vitest";
import { STYLES } from "../src/styles";
import { TOKENS, parseTokens } from "../src/tokens";

describe("STYLES", () => {
  it("injects the design tokens", () => {
    expect(STYLES).toContain("--bs-magenta: #FF4D9D;");
  });

  it("defines the component classes", () => {
    for (const cls of [".bs-rail", ".bs-annotator", ".bs-popover", ".bs-pin"]) {
      expect(STYLES).toContain(cls);
    }
  });

  it("drives components from tokens, not hard-coded colors", () => {
    expect(STYLES).toContain("var(--bs-magenta)");
    expect(STYLES).toContain("var(--bs-ink)");
    expect(STYLES).toContain("var(--bs-font-sans)");
  });

  it("every var(--bs-*) referenced in STYLES is a defined token (no dangling vars)", () => {
    const defined = new Set(Object.keys(parseTokens(`:root{${TOKENS}}`)));
    const used = new Set([...STYLES.matchAll(/var\((--bs-[a-z0-9-]+)/gi)].map((m) => m[1]!));
    const missing = [...used].filter((n) => !defined.has(n));
    expect(missing).toEqual([]);
  });
});
