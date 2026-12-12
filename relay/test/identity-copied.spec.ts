import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// relay/scripts/copy-assets.mjs copies identity/ file-by-file, "only for what a relay page actually
// links", so it does not push our marketing material onto every operator's domain. Its rule,
// "extend this list only when a relay page adds a new identity reference", would otherwise live
// only in that comment: a page referencing a mark the list does not copy ships a broken image on
// every relay. So: every /identity/ path a relay-served page names must be one the script copies.
const at = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const read = (rel: string) => readFileSync(at(rel), "utf8");
const pages = [
  ...readdirSync(at("../../admin/")).filter((f) => /\.(ts|html)$/.test(f)).map((f) => `../../admin/${f}`),
  ...readdirSync(at("../static/")).filter((f) => f.endsWith(".html")).map((f) => `../static/${f}`),
];
const referenced = [...new Set(pages.flatMap((p) => [...read(p).matchAll(/\/identity\/burnside\/([\w.-]+)/g)].map((m) => m[1]!)))].sort();
const copied = [...read("../scripts/copy-assets.mjs").matchAll(/"identity\/burnside\/([\w.-]+)"/g)].map((m) => m[1]!);

describe("identity assets on a relay", () => {
  it("copies every mark a relay page references", () => {
    // Control. No admin page draws icon.svg (the sidebar brand is the wordmark), so the
    // sidebar's wordmark is what any read of these pages must find.
    expect(referenced, "control: the sidebar wordmark is referenced, or this read nothing").toContain("wordmark-short-light.svg");
    expect(referenced.filter((f) => !copied.includes(f)), "referenced by a relay page but never copied into relay/public").toEqual([]);
  });

  // The unsuffixed marks carry a prefers-color-scheme block, so they follow the OS and not the
  // page's data-theme. The admin has both themes, so a master would be wrong whenever the two
  // disagree; only the pinned variants say which ink they are.
  it("uses only pinned wordmarks, never the OS-following master", () => {
    const masters = referenced.filter((f) => /^wordmark(-short)?\.svg$/.test(f));
    expect(masters, "a self-inverting master, which follows the OS rather than the page").toEqual([]);
  });

  // A pinned mark is right in one theme only, so each one ships with its partner.
  it("references every pinned wordmark together with its partner", () => {
    const pinned = referenced.filter((f) => /^wordmark(-short)?-(light|dark)\.svg$/.test(f));
    expect(pinned.length, "control: the wizard's wordmark is referenced").toBeGreaterThan(0);
    for (const f of pinned) {
      const partner = f.includes("-light") ? f.replace("-light", "-dark") : f.replace("-dark", "-light");
      expect(referenced, `${f} has no ${partner}: the other theme gets the wrong ink`).toContain(partner);
    }
  });
});
