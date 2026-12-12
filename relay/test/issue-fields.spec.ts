import { describe, it, expect } from "vitest";
import { buildIssueDescription } from "../src/format";
import { issueFields } from "../src/issue-fields";
import type { Meta } from "../src/types";

// issueFields is the one place the issue's values are decided: the formatter renders every row
// from it.
const meta = (over: Partial<Meta> = {}): Meta => ({
  projectId: "demo",
  title: "Pay now is invisible",
  description: "Cannot see it",
  url: "https://shop.example/checkout?burnside=k3y-k3y-k3y-k3y-k3y&token=s3cret",
  pin: { xPct: 0.62, yPct: 0.31 },
  viewport: { w: 390, h: 844, dpr: 3 },
  consoleLog: [{ ts: Date.UTC(2026, 5, 15, 12, 4, 41, 220), level: "error", text: "boom at https://x.example/?token=abc" }],
  ...over,
} as Meta);

describe("issueFields", () => {
  it("decides every row the formatter renders", () => {
    const f = issueFields(meta(), { browser: "Safari", os: "iOS" }, "burnside", ["Bug"]);
    expect(f).toMatchObject({ reporter: "Anonymous", tags: "Bug", pagePath: "/checkout", device: "iOS · Safari", screen: "390×844 @\u200B3× · pin at 62%, 31%", description: "Cannot see it" });
    const body = buildIssueDescription(meta(), null, false, { browser: "Safari", os: "iOS" }, "burnside", ["Bug"]);
    for (const row of [`| Device | ${f.device} |`, `| Screen | ${f.screen} |`]) expect(body).toContain(row);
  });

  it("removes the access key and redacts secrets from the page and the console", () => {
    const f = issueFields(meta());
    expect(f.url).not.toContain("burnside=");
    expect(f.url).not.toContain("s3cret");
    expect(f.consoleLines).toHaveLength(1);
    expect(f.consoleLines[0]).toMatch(/^\[2026-06-15T12:04:41\.220Z\] \[error\] /);
    expect(f.consoleLines[0]).not.toContain("abc");
  });

  it("leaves Tags out when no tag is selected", () => {
    expect("tags" in issueFields(meta())).toBe(false);
  });
});
