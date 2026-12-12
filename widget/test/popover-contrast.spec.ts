// @vitest-environment node

// The popover renders no visible <label> for either field -- the accessible names come from
// aria-label -- so the only thing a sighted reporter has to go on is the placeholder, and its
// contrast matters as much as a label's would. This is the surface every one of an operator's end
// users sees, on a page we do not control.
//
// Written as a sweep of every color the sheet sets rather than the two placeholder rules, so
// interactive text such as .bs-tag-add and .bs-tag-chip (the "＋ Tag" control and the chips
// themselves) is measured too.
//
// jsdom cannot do this: it computes no layout, so axe's color-contrast rule is disabled in
// a11y.spec.ts and always will be. The sheet is a template string the widget owns, so reading the
// declared values and doing WCAG's arithmetic on them is not a workaround, it is the only place
// the question can be answered at all. The gap it leaves is real and worth naming: a color set
// from JavaScript, or inherited from the host page through a property :host does not reset,
// is invisible here.

import { describe, it, expect } from "vitest";
import { STYLES } from "../src/styles";
import { TOKENS, parseTokens } from "../src/tokens";

const TOKEN_VALUES = parseTokens(TOKENS);

interface Rule { selector: string; decls: Record<string, string> }

const RULES: Rule[] = [...STYLES.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => {
    const decls: Record<string, string> = {};
    for (const part of m[2]!.split(";")) {
      const i = part.indexOf(":");
      if (i === -1) continue;
      const prop = part.slice(0, i).trim();
      if (prop && !prop.startsWith("--")) decls[prop] = part.slice(i + 1).trim();
    }
    return { selector: m[1]!.trim(), decls };
  });

/** One `var(--bs-x)` lookup, or a literal. Color tokens in this sheet never nest, so a leftover
 *  var() is a bug here, not a case to handle silently. */
function literal(value: string): string {
  const v = value.trim();
  const ref = v.match(/^var\(\s*(--[\w-]+)\s*\)$/);
  const out = ref ? (TOKEN_VALUES[ref[1]!] ?? "").trim() : v;
  if (!out || out.includes("var(")) throw new Error(`cannot resolve color ${JSON.stringify(value)}`);
  return out;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const rgb = (h: string): [number, number, number] => {
  // Anything else would parse as NaN, and a NaN ratio passes every comparison below unmeasured.
  if (!HEX.test(h)) throw new Error(`not an opaque hex color: ${JSON.stringify(h)}`);
  const s = h.replace("#", "");
  const full = s.length === 3 ? [...s].map((c) => c + c).join("") : s;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
};
const luminance = (c: [number, number, number]) =>
  c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; })
   .reduce((s, v, i) => s + [0.2126, 0.7152, 0.0722][i]! * v, 0);
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(rgb(a)), luminance(rgb(b))];
  const [hi, lo] = x > y ? [x, y] : [y, x];
  return (hi + 0.05) / (lo + 0.05);
};

/** An rgba() as the opaque color it paints over `under`; any other color unchanged. */
const over = (c: string, under: string): string => {
  const m = c.match(/^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/);
  if (!m) return c;
  const a = Number(m[4]);
  const base = rgb(under);
  return `#${[m[1], m[2], m[3]].map((v, i) => Math.round(Number(v) * a + base[i]! * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
};

// Exempt by WCAG 1.4.3, which sets no contrast requirement for text in an inactive component.
const PINNED = new Map<string, string>([
  [".bs-popover .bs-send:disabled",
   "Submit is disabled once the report is submitted, and after a failure that sending again can't fix."],
  [".bs-popover .bs-send[aria-disabled=\"true\"]",
   "Submit is aria-disabled while it reads \"Submitting…\"."],
]);

const SURFACE = literal("var(--bs-surface)");

/** What a rule's text sits on: its own background, a translucent one composited over the surface. */
const backgroundOf = (r: Rule): string => {
  const v = r.decls.background ?? r.decls["background-color"];
  return !v || v === "transparent" || v === "none" ? SURFACE : over(literal(v.match(/^(?:[a-z-]+\([^)]*\)|\S+)/i)![0]), SURFACE);
};
const ratioOf = (r: Rule): number => {
  const bg = backgroundOf(r);
  return contrast(over(literal(r.decls.color!), bg), bg);
};

describe("widget text contrast", () => {
  it("colors no text on the popover surface below 4.5:1", () => {
    const failures: string[] = [];
    for (const r of RULES) {
      if (!r.decls.color || PINNED.has(r.selector)) continue;
      // A rule that paints its own background is measured against that, not the surface.
      const ratio = ratioOf(r);
      if (ratio < 4.5) failures.push(`${r.selector} { color: ${r.decls.color} } is ${ratio.toFixed(2)}:1 on ${backgroundOf(r)}`);
    }
    expect(failures, "text below WCAG 1.4.3's 4.5:1 on the surface every end user sees").toEqual([]);
  });

  // A pin that has been fixed should break the build and be deleted, not sit here describing a
  // problem that no longer exists.
  it("every pinned exception is still an actual failure", () => {
    const stale: string[] = [];
    for (const [selector] of PINNED) {
      const r = RULES.find((x) => x.selector === selector);
      if (!r?.decls.color) { stale.push(`${selector} matches no rule any more`); continue; }
      if (ratioOf(r) >= 4.5) stale.push(`${selector} now clears 4.5:1 -- delete the pin`);
    }
    expect(stale, "pins that no longer describe a real failure").toEqual([]);
  });
});
