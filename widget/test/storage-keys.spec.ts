// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// docs/data.mdx lists what the widget keeps on a visitor's device. There are four values, and one
// of them is the reporter's name, which is sent with every report.
//
// That list is only as accurate as the last time someone checked it against the code. This is that
// check: it fails when the set of stored values changes, so the list has to be revisited rather
// than quietly drifting out of date.

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const sources = readdirSync(SRC).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(SRC + f, "utf8"));
const all = sources.join("\n");

/** Every value the widget writes to the visitor's device, and what docs/data.mdx says about it. */
const STORED = [
  { literal: "bs-rail-top:", store: "localStorage", leavesTheBrowser: false, is: "where the launcher was dragged, per project" },
  { literal: "bs-feedback-on", store: "sessionStorage", leavesTheBrowser: false, is: "whether feedback was switched on this session" },
  { literal: "bs-key-ok:", store: "sessionStorage", leavesTheBrowser: false, is: "whether a key-protected widget was unlocked" },
  { literal: "bs-name", store: "sessionStorage", leavesTheBrowser: true, is: "the reporter's name, sent with every report" },
];

describe("what the widget stores on a visitor's device", () => {
  it("writes each of the documented keys", () => {
    for (const { literal, is } of STORED) {
      expect(all, `${literal} (${is}) is documented but never written`).toContain(literal);
    }
  });

  // The half that catches an ADDITION. Without it, a fifth key could appear and every assertion
  // above would still pass.
  it("writes nothing else", () => {
    const writes = [
      ...all.matchAll(/this\.storageSet\s*\(/g),        // through the sessionStorage helper
      ...all.matchAll(/\blocalStorage\.setItem\s*\(/g), // the one value kept past the session
    ];
    expect(
      writes.length,
      "the number of places the widget writes to device storage changed; if a value was added or " +
        "removed, docs/data.mdx lists them and has to be updated to match",
    ).toBe(STORED.length);
  });

  // The count above goes through the helper, so a direct sessionStorage write elsewhere would slip
  // past it. There is exactly one, and it is the helper's own body.
  it("has one place that touches sessionStorage, and it is the helper", () => {
    expect([...all.matchAll(/\bsessionStorage\.setItem\s*\(/g)]).toHaveLength(1);
    expect(all).toMatch(/private storageSet\([^)]*\)[^{]*\{\s*\n?\s*try \{ sessionStorage\.setItem/);
  });

  // The claim that matters most: "neither leaves their browser" would be false.
  it("has exactly one stored value that is sent with a report", () => {
    expect(STORED.filter((s) => s.leavesTheBrowser).map((s) => s.literal)).toEqual(["bs-name"]);
  });
});
