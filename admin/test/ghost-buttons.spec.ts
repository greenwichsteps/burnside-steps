// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// A ghost button has no fill and no outline, so a ghost button with words on it looks like loose
// text. A ghost button is for a symbol alone (✕, ⋯), where the symbol is what says it can be
// pressed; anything with words is outlined (ds-btn--secondary). Swept over every admin module, so a
// new one is caught where it's written.
const DIR = fileURLToPath(new URL("../", import.meta.url));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const find = (f: string, src: string) => [...strip(src).matchAll(/<button\b[^>]*\bds-btn--ghost\b[^>]*>([\s\S]*?)<\/button>/g)]
  .map((m) => ({ f, label: m[1]!.replace(/<[^>]*>/g, "").replace(/\$\{[^}]*\}/g, "").trim() }));
const ghosts = readdirSync(DIR).filter((f) => f.endsWith(".ts")).flatMap((f) => find(f, readFileSync(DIR + f, "utf8")));

describe("ghost buttons", () => {
  // The admin may hold no ghost button at all, so the sweep may find none: the control is that it
  // finds one when there is one, worded and not.
  it("the sweep finds a ghost button when there is one", () => {
    const sample = "`<button type=\"button\" class=\"ds-btn ds-btn--ghost ds-btn--sm\" aria-label=\"x\">✕</button><button class=\"ds-btn ds-btn--ghost\">Add ${'a'}</button>`";
    expect(find("sample", sample).map((g) => g.label)).toEqual(["✕", "Add"]);
  });
  it("carry a symbol, never words", () => {
    expect(ghosts.filter((g) => /[a-z]/i.test(g.label)).map((g) => `${g.f}: ${g.label}`)).toEqual([]);
  });
});
