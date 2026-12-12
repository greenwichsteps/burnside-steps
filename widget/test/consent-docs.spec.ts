// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The reference page promises four things do not happen before `start()`: no request, no element,
 * no storage, no console capture. Each is a claim about this code, and a privacy promise that goes
 * stale silently is worse than one never made: a customer reads it, tells their DPO, and stops
 * checking.
 *
 * consent.spec.ts asserts each one against the code. This binds the DOC to them, so the page and
 * the behavior cannot drift apart in either direction.
 */
describe("the documented promises", () => {
  const doc = () => readFileSync(fileURLToPath(new URL("../../docs/widget-reference.mdx", import.meta.url)), "utf8");

  // The promises live in the page's "Waiting for consent" section.
  const consent = () => {
    const d = doc();
    const i = d.indexOf("## Waiting for consent");
    return i < 0 ? "" : d.slice(i, d.indexOf("\n## ", i + 1));
  };

  it("the page still makes the four promises consent.spec.ts checks", () => {
    const c = consent();
    expect(c, "no Waiting for consent section").not.toBe("");
    expect(c, "the attribute is undocumented").toMatch(/data-consent/);
    expect(c, "the page no longer says a deferred widget makes no request").toMatch(/no request/i);
    expect(c, "the page no longer says a deferred widget adds no element").toMatch(/no element/i);
    expect(c, "the page no longer says storage is untouched").toMatch(/no\s+storage/i);
    expect(c, "the page no longer says the console is untouched").toMatch(/no console capture/i);
  });

  // The distinction a customer is most likely to get wrong on their own, and the one that would
  // make them think they were covered when they were not.
  it("the page says manual mode is not a substitute", () => {
    expect(doc(), "nothing warns that a manual widget has already collected")
      .toMatch(/manual[\s\S]{0,300}(?:not|isn't) a substitute/i);
  });

  it("the page documents that an unknown value defers rather than being ignored", () => {
    expect(doc(), "a reader would expect a typo to be ignored, as data-mode's is")
      .toMatch(/data-consent[\s\S]{0,300}Any other\s+non-empty value also defers/);
  });
});
