import { describe, it, expect } from "vitest";
import { buildIssueDescription, buildRedactedContent } from "../src/format";
import { buildIssueTitle, parseUserAgent } from "../src/issue-fields";
import { redactKey } from "../src/format";
import { REDACTED } from "../src/redact";
import type { Meta, ProjectConfig } from "../src/types";

const meta: Meta = {
  projectId: "demo", title: "Button is misaligned on the pricing card",
  description: "It overlaps the footer on 1280px.",
  reporterName: "Ada", url: "https://x.com/pricing",
  viewport: { w: 1280, h: 800, dpr: 2 },
  consoleLog: [{ level: "error", ts: 1720000000000, text: "boom" }], sdk: "2.0.0",
};

describe("buildIssueTitle", () => {
  it("collapses whitespace and trims", () => { expect(buildIssueTitle("  line1\nline2 ")).toBe("line1 line2"); });
});

// Every field on this path goes through the encoders. Asserted on the RENDERED string rather than
// on the helper, because the defect to catch is a call site choosing the wrong helper, which a unit
// test of the helpers themselves cannot see.
describe("buildIssueDescription encodes every field it interpolates", () => {
  it("encodes the screenshot link target, so a ) cannot close it early", () => {
    const d = buildIssueDescription(meta, "https://cdn.example.com/a(b) c.jpg", false);

    // The literal would end the markdown target at the first ")", spilling "c.jpg)" into the body.
    expect(d).not.toContain("![screenshot](https://cdn.example.com/a(b) c.jpg)");
    expect(d).toContain("%28");
    expect(d).toContain("%29");
    expect(d).toContain("%20");
  });

  // The same helper, the other call site, and the one that takes visitor-controlled input: a page
  // URL containing ")" would end its own link target and spill the remainder into the issue body as
  // live markdown.
  it("encodes parentheses in the Page link target, which encodeURIComponent leaves alone", () => {
    const d = buildIssueDescription({ ...meta, url: "https://x.com/a)](javascript:alert(1))" }, null, false);
    expect(d).toContain("%29");
    expect(d).not.toContain("](javascript:");
  });

  it("encodes a tag name carrying markdown or raw HTML", () => {
    const d = buildIssueDescription(meta, null, false, undefined, undefined, ["<img src=x onerror=alert(1)>", "**bold**"]);

    // Raw HTML renders live in GitHub and GitLab issue bodies; markdown emphasis silently restyles.
    expect(d).not.toContain("<img src=x");
    expect(d).toContain("&lt;img");
    expect(d).not.toContain("**bold**");
  });

  it("still escapes the table delimiter", () => {
    // The failure to fear in the other direction: mdCell must still escape "|", or a tag name
    // containing one silently adds a column to the table.
    const d = buildIssueDescription(meta, null, false, undefined, undefined, ["a|b"]);
    expect(d).toContain("\\|");
    expect(d).not.toMatch(/\| Type \| a\|b \|/);
  });
});

describe("parseUserAgent", () => {
  it("detects Chrome on macOS", () => {
    const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
    expect(parseUserAgent(ua)).toEqual({ browser: "Chrome", os: "macOS" });
  });
  it("falls back to Unknown for null", () => {
    expect(parseUserAgent(null)).toEqual({ browser: "Unknown", os: "Unknown" });
  });
});

describe("buildIssueDescription", () => {
  it("embeds the asset URL and console details", () => {
    const d = buildIssueDescription(meta, "https://uploads.linear.app/abc", false);
    expect(d).toContain("It overlaps the footer");
    expect(d).toContain("![screenshot](https://uploads.linear.app/abc)");
    expect(d).toContain("[2024-07-03T09:46:40.000Z] [error] boom");
  });
  it("notes screenshot unavailable when no asset", () => {
    const d = buildIssueDescription(meta, null, false);
    expect(d).toContain("_Screenshot unavailable._");
    expect(d).not.toContain("![screenshot]");
  });
  it("notes upload failure distinctly", () => {
    const d = buildIssueDescription(meta, null, true);
    expect(d).toContain("_Screenshot upload failed._");
  });
  it("uses 'Anonymous' when no reporter", () => {
    const d = buildIssueDescription({ ...meta, reporterName: undefined }, null, false);
    expect(d).toContain("| Reporter | Anonymous |");
  });
  it("renders a metadata table with device, screen and pin position", () => {
    const withPin: Meta = { ...meta, pin: { xPct: 0.62, yPct: 0.41 } };
    const d = buildIssueDescription(withPin, "https://uploads.linear.app/abc", false, { browser: "Safari", os: "macOS" });
    expect(d).toContain("| Reporter | Ada |");
    expect(d).toContain("| Device | macOS · Safari |");
    expect(d).toContain("1280×800 @\u200B2×");
    expect(d).toContain("pin at 62%, 41%");
    expect(d).toContain("[/pricing](https://x.com/pricing)");
  });
  it("omits the pin cell when there is no pin", () => {
    const d = buildIssueDescription(meta, null, false);
    expect(d).not.toContain("pin at");
  });
  it("escapes a pipe in the reporter name so the table row isn't split", () => {
    const d = buildIssueDescription({ ...meta, reporterName: "Bob | evil" }, null, false);
    expect(d).toContain("| Reporter | Bob \\| evil |");
  });
  it("collapses a newline in the reporter name to a space in the table cell", () => {
    const d = buildIssueDescription({ ...meta, reporterName: "Bob\nEvil" }, null, false);
    expect(d).toContain("| Reporter | Bob Evil |");
    expect(d).not.toContain("| Reporter | Bob\nEvil |");
  });
  it("escapes a literal pipe in the page path so the Page table row isn't split", () => {
    const d = buildIssueDescription({ ...meta, url: "https://x.com/a|b/pricing" }, null, false);
    expect(d).toContain("| Page | [/a\\|b/pricing](https://x.com/a%7Cb/pricing) |");
  });
  it("adds a Tags row with the resolved tag name(s)", () => {
    expect(buildIssueDescription(meta, null, false, undefined, undefined, ["Bug"])).toContain("| Tags | Bug |");
    expect(buildIssueDescription(meta, null, false, undefined, undefined, ["Bug", "Checkout"])).toContain("| Tags | Bug, Checkout |");
  });
  it("omits the Tags row when there are no tag names", () => {
    expect(buildIssueDescription(meta, null, false)).not.toContain("| Tags |");
    expect(buildIssueDescription(meta, null, false, undefined, undefined, [])).not.toContain("| Tags |");
  });
});

// A console entry's `ts` is client-supplied and validate.ts only checks it is finite (isNum), so it
// can arrive far outside the range Date accepts (±8.64e15), where toISOString() throws RangeError.
// That runs on the submit path, so a hostile timestamp must not turn a submission into a 500.
describe("console timestamp formatting is total", () => {
  it("does not throw for an out-of-range timestamp and still produces a usable line", () => {
    const withLog: Meta = { ...meta, consoleLog: [{ level: "error", ts: 1e300, text: "boom" }] };
    let d = "";
    expect(() => { d = buildIssueDescription(withLog, null, false); }).not.toThrow();
    expect(d).toContain("[1e+300] [error] boom");
  });

  it("does not throw for a negative out-of-range timestamp", () => {
    const withLog: Meta = { ...meta, consoleLog: [{ level: "error", ts: -1e300, text: "boom" }] };
    let d = "";
    expect(() => { d = buildIssueDescription(withLog, null, false); }).not.toThrow();
    expect(d).toContain("[-1e+300] [error] boom");
  });

  it("still formats the boundary (8.64e15) as a date", () => {
    const withLog: Meta = { ...meta, consoleLog: [{ level: "log", ts: 8.64e15, text: "edge" }] };
    const d = buildIssueDescription(withLog, null, false);
    expect(d).toContain("[+275760-09-13T00:00:00.000Z] [log] edge");
  });

  it("formats ts: 0 (validate.ts's substitute for a non-numeric input) as the epoch, not as looking broken", () => {
    const withLog: Meta = { ...meta, consoleLog: [{ level: "log", ts: 0, text: "no ts" }] };
    const d = buildIssueDescription(withLog, null, false);
    expect(d).toContain("[1970-01-01T00:00:00.000Z] [log] no ts");
  });
});

describe("content-injection neutralization", () => {
  it("neutralizes a markdown image/link injected via the description", () => {
    const evil: Meta = { ...meta, description: "![x](https://evil.com/p.png) [phish](https://phish.example)" };
    const d = buildIssueDescription(evil, null, false);
    expect(d).not.toContain("![x](https://evil.com/p.png)");
    expect(d).not.toContain("[phish](https://phish.example)");
    expect(d).toContain("https://evil.com/p.png"); // text preserved, just escaped so it renders literally
  });
  it("neutralizes a markdown link injected via the reporter name", () => {
    const d = buildIssueDescription({ ...meta, reporterName: "[Acme](https://phish.example)" }, null, false);
    expect(d).not.toContain("[Acme](https://phish.example)");
  });
  it("neutralizes raw HTML injected via the description", () => {
    const d = buildIssueDescription({ ...meta, description: "<img src=x onerror=alert(1)>" }, null, false);
    expect(d).not.toContain("<img src=x");
    expect(d).toContain("&lt;img");
  });
  it("keeps an attacker console log from breaking out of the code fence", () => {
    const evil: Meta = { ...meta, consoleLog: [{ level: "log", ts: 1, text: "a\n```\n![x](https://evil.com/p.png)" }] };
    const d = buildIssueDescription(evil, null, false);
    // content has a 3-backtick run, so the wrapping fence widens to 4 backticks (open+close = 2)
    // and the inner ``` cannot terminate the block early.
    expect((d.match(/`{4}/g) || []).length).toBe(2);
  });
  it("prevents a crafted meta.url from breaking out of the page link target", () => {
    const evil: Meta = { ...meta, url: "https://evil.com/a)![pwn](https://evil.com/p.png" };
    const d = buildIssueDescription(evil, null, false);
    expect(d).not.toContain(")![pwn](https://evil.com/p.png"); // ) and ( are percent-encoded, no breakout
  });
});

describe("buildIssueDescription key stripping", () => {
  it("strips the default 'burnside' key param from both the link text and the link target", () => {
    const keyed: Meta = { ...meta, url: "https://x.com/pricing?burnside=SECRET123456" };
    const d = buildIssueDescription(keyed, null, false);
    expect(d).not.toContain("SECRET123456");
    expect(d).toContain("| Page | [/pricing](https://x.com/pricing) |");
  });
  it("preserves other query params while stripping the key", () => {
    const keyed: Meta = { ...meta, url: "https://x.com/pricing?utm=ad&burnside=SECRET123456&ref=email" };
    const d = buildIssueDescription(keyed, null, false);
    expect(d).not.toContain("SECRET123456");
    expect(d).toContain("https://x.com/pricing?utm=ad&ref=email");
  });
  it("leaves a URL with no key param unchanged", () => {
    const plain: Meta = { ...meta, url: "https://x.com/pricing?utm=ad" };
    const d = buildIssueDescription(plain, null, false);
    expect(d).toContain("| Page | [/pricing](https://x.com/pricing?utm=ad) |");
  });
  it("honors a custom keyParam", () => {
    const keyed: Meta = { ...meta, url: "https://x.com/pricing?pass=SECRET123456" };
    const d = buildIssueDescription(keyed, null, false, undefined, "pass");
    expect(d).not.toContain("SECRET123456");
    expect(d).toContain("| Page | [/pricing](https://x.com/pricing) |");
  });
  it("does not strip a differently-named param when a custom keyParam is honored", () => {
    const keyed: Meta = { ...meta, url: "https://x.com/pricing?burnside=NOTSTRIPPED&pass=SECRET123456" };
    const d = buildIssueDescription(keyed, null, false, undefined, "pass");
    expect(d).not.toContain("SECRET123456");
    expect(d).toContain("burnside=NOTSTRIPPED");
  });
});

describe("redactKey", () => {
  it("replaces every occurrence of the key with [redacted]", () => {
    expect(redactKey("a KEY0123456789ab b KEY0123456789ab", "KEY0123456789ab")).toBe("a [redacted] b [redacted]");
  });
  it("returns text unchanged when no key is set", () => {
    expect(redactKey("has KEY0123456789ab inside", undefined)).toBe("has KEY0123456789ab inside");
    expect(redactKey("has KEY0123456789ab inside", "")).toBe("has KEY0123456789ab inside");
  });
  it("also redacts the percent-encoded form of a key with encodable characters", () => {
    const key = "my secret gate phrase!";
    const text = `visited https://x.com/?burnside=${encodeURIComponent(key)} then done`;
    const out = redactKey(text, key);
    expect(out).not.toContain(encodeURIComponent(key));
    expect(out).toContain("[redacted]");
  });
});


// redact.spec.ts covers the scrubber itself. These assert the CALL SITES, because the defect to
// catch is not a wrong scrubber but a path that never calls one: stripKeyParam on its own deletes a
// single parameter (our own access key) and lets everything else through. A unit test of a helper
// cannot see a formatter that fails to call it, and that is exactly where things go missing.
const project: ProjectConfig = { teamId: "t", origins: ["https://x.com"], accessKey: "k".repeat(20), keyParam: "burnside" };
const at = (url: string, log: string[] = []): Meta => ({
  ...meta, url, consoleLog: log.map((text) => ({ level: "log" as const, ts: 1720000000000, text })),
});

describe("end-user secrets never reach the tracker", () => {
  it("redacts a reset token in the page URL", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/reset?token=s3cr3t-abc"), null, false, null);
    expect(description).not.toContain("s3cr3t-abc");
    expect(description).toContain(REDACTED);
  });

  // The label rendered in the table is only the path, so the value hides in the LINK TARGET where
  // it looks clean and is one hover, or one API read, away. Asserting on the whole description is
  // what catches that; asserting on the visible cell would pass with the token still in the link.
  it("redacts it in the link target, not just the visible label", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/reset?token=s3cr3t-abc"), null, false, null);
    const target = /\]\((https?:[^)]*)\)/.exec(description)?.[1] ?? "";
    expect(target, "the markdown link target still carries the token").not.toContain("s3cr3t-abc");
  });

  it("redacts an email address in the page URL", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/verify?email=ada@example.com"), null, false, null);
    expect(description).not.toContain("ada@example.com");
  });

  it("redacts an OAuth token in the fragment", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/cb#access_token=live-token-value"), null, false, null);
    expect(description).not.toContain("live-token-value");
  });

  // The route around any care taken over the url field: the host page logs its own location.href
  // and console-buffer.ts captures it verbatim.
  it("redacts a URL the host page logged into its own console", () => {
    const { description } = buildRedactedContent(
      project, at("https://x.com/p", ["navigated to https://x.com/reset?token=logged-secret"]), null, false, null);
    expect(description).not.toContain("logged-secret");
  });

  it("still says which page it was, which is the whole point of the field", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/settings/billing?token=abc"), null, false, null);
    expect(description).toContain("/settings/billing");
  });

  it("leaves a URL carrying nothing sensitive exactly as it was", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/pricing?plan=pro"), null, false, null);
    expect(description).toContain("plan=pro");
    expect(description).not.toContain(REDACTED);
  });

  it("takes the operator's extra parameter names from project config", () => {
    const withExtra = { ...project, redactParams: ["tenant"] };
    const { description } = buildRedactedContent(withExtra, at("https://x.com/p?tenant=acme-corp"), null, false, null);
    expect(description).not.toContain("acme-corp");
  });

  // stripKeyParam does something different: it DELETES our own access key rather than marking
  // it, because nobody should learn one was there. Both run.
  it("still deletes the project's own access key outright", () => {
    const { description } = buildRedactedContent(project, at("https://x.com/p?burnside=" + "k".repeat(20)), null, false, null);
    expect(description).not.toContain("k".repeat(20));
    expect(description).not.toContain("burnside=");
  });
});

// The capture embeds a page's web fonts, so a self-hosted face is drawn faithfully, but it refuses
// the third-party font hosts on its exclusion list, and text in their fonts can re-wrap in the
// screenshot. The reporter cannot see it happen and the operator has no other way to learn it, so
// the issue carries the caveat.
describe("the screenshot admits when a webfont could not be embedded", () => {
  const withHosts = (fontHostsSkipped: string[] | undefined, assetUrl: string | null = "https://cdn.example/s.jpg") =>
    buildIssueDescription({ ...meta, ...(fontHostsSkipped ? { fontHostsSkipped } : {}) }, assetUrl, false);

  const CAVEAT = "_Text may wrap differently from the live page: fonts from fonts.googleapis.com could not be embedded._";

  it("names the host, directly under the image it is about", () => {
    expect(withHosts(["fonts.googleapis.com"]))
      .toContain(`![screenshot](https://cdn.example/s.jpg)\n${CAVEAT}`);
  });

  it("lists several hosts in one line", () => {
    expect(withHosts(["fonts.googleapis.com", "use.typekit.net"]))
      .toContain("fonts from fonts.googleapis.com, use.typekit.net could not be embedded.");
  });

  it("says nothing when the capture was faithful", () => {
    expect(withHosts(undefined), "a faithful capture carried a caveat about wrapping that never happened")
      .not.toContain("could not be embedded");
  });

  // The caveat is about the image. With no screenshot there is nothing for it to qualify, and it
  // would read as a warning about the report itself.
  it("says nothing when there is no screenshot to qualify", () => {
    expect(withHosts(["fonts.googleapis.com"], null), "a comment-only report was given a screenshot caveat")
      .not.toContain("could not be embedded");
  });

  // validate.ts drops anything that is not hostname-shaped, so this is belt and braces. It is the
  // posture the rest of this file already takes: the formatter cannot check that its caller
  // validated, so it encodes anyway.
  it("encodes a host carrying markdown rather than rendering it live", () => {
    expect(withHosts(["[x](https://evil.example)"]), "markdown from a font host rendered as markup")
      .not.toContain("[x](https://evil.example)");
  });
});

// The selected text arrives as a blockquote above what the reporter wrote.
describe("buildIssueDescription quote", () => {
  it("renders the quote as a blockquote under a \"Selected text\" label above the description", () => {
    const d = buildIssueDescription({ ...meta, quote: "Line one\nLine two", description: "Better copy" }, null, false);
    expect(d.startsWith("**Selected text**\n\n> Line one\n> Line two\n\nBetter copy\n")).toBe(true);
  });

  it("a quote cannot break out of the blockquote", () => {
    const quote = "a\n\n# Heading\n</details>\n> nested\n![x](https://evil)";
    const d = buildIssueDescription({ ...meta, quote, description: "mine" }, null, false);
    const block = d.slice(d.indexOf("**Selected text**\n\n") + "**Selected text**\n\n".length, d.indexOf("\n\nmine"));
    for (const line of block.split("\n")) expect(line.startsWith(">"), line).toBe(true);
    expect(block.split("\n")).toHaveLength(6);
    expect(d).not.toMatch(/\n# /);
    expect(d).not.toContain("</details>\n> nested");
    expect(block).not.toContain("</details>");
    expect(d).not.toContain("![x](");
  });

  it("a description identical to the quote is not repeated", () => {
    const d = buildIssueDescription({ ...meta, quote: "Same words", description: "  Same words \n" }, null, false);
    expect(d.match(/Same words/g)).toHaveLength(1);
    expect(d.startsWith("**Selected text**\n\n> Same words\n\n|")).toBe(true);
  });

  it("URLs in the quote go through scrubText", () => {
    const d = buildIssueDescription({ ...meta, quote: "See https://x.com/reset?token=abc123 here" }, null, false);
    expect(d).not.toContain("abc123");
    expect(d).toContain(REDACTED);
  });

  it("no quote, no label", () => {
    const d = buildIssueDescription(meta, null, false);
    expect(d).not.toContain("Selected text");
    expect(d.startsWith("It overlaps the footer on 1280px.\n")).toBe(true);
  });
});

// With a quote, the description starts as page copy, so it gets the same
// token scrub as the quote: one edit must not expose what the blockquote redacted.
describe("buildIssueDescription quote and description scrub", () => {
  it("an edited prefill is scrubbed like the quote", () => {
    const quote = "Reset at https://x.com/reset?token=abc123";
    const d = buildIssueDescription({ ...meta, quote, description: quote + " typo here" }, null, false);
    expect(d).not.toContain("abc123");
  });
});

// CommonMark ends a line at a lone CR too, so a quote split only on \n would let a
// `\r\r1. item` start a list outside the blockquote.
describe("buildIssueDescription quote line endings", () => {
  it("a bare or CRLF carriage return cannot end the blockquote", () => {
    const d = buildIssueDescription({ ...meta, quote: "x\r\r1. forged\r\n    code", description: "mine" }, null, false);
    const block = d.slice(d.indexOf("**Selected text**\n\n") + "**Selected text**\n\n".length, d.indexOf("\n\nmine"));
    expect(block).not.toContain("\r");
    for (const line of block.split("\n")) expect(line.startsWith(">"), JSON.stringify(line)).toBe(true);
    expect(block.split("\n")).toHaveLength(4);
  });
});

// The dashboard's Screenshots screen finds a screenshot by report id, and says the id is "shown at
// the end of each issue", so every issue has to carry it.
describe("the report id", () => {
  it("is the issue's last line, so an owner can find the report's screenshot by it", () => {
    const d = buildIssueDescription({ ...meta, submissionId: "r_abc12345" }, null, false);
    expect(d.trimEnd().split("\n").at(-1)).toBe("_Report id: `r_abc12345`_");
  });
  it("is left out when the report carried none", () => {
    expect(buildIssueDescription(meta, null, false)).not.toMatch(/Report id/);
  });
});

// The issue says why there is no screenshot, so the site owner can fix the commonest cause.
describe("a report whose screenshot couldn't be taken", () => {
  it("says why, in place of \"unavailable\"", () => {
    expect(buildIssueDescription({ ...meta, captureFailed: "csp" }, null, false)).toContain("_No screenshot: this site's Content-Security-Policy blocked it. Allowing `img-src data:` lets the widget take one._");
    expect(buildIssueDescription({ ...meta, captureFailed: "timeout" }, null, false)).toContain("_No screenshot: the page took too long to capture._");
    expect(buildIssueDescription({ ...meta, captureFailed: "error" }, null, false)).toContain("_No screenshot: the visitor's browser couldn't take one._");
    expect(buildIssueDescription({ ...meta, captureFailed: "csp" }, null, false)).not.toContain("Screenshot unavailable");
  });
  it("an upload that failed still says so, and a report with no reason still says unavailable", () => {
    expect(buildIssueDescription({ ...meta, captureFailed: "csp" }, null, true)).toContain("_Screenshot upload failed._");
    expect(buildIssueDescription(meta, null, false)).toContain("_Screenshot unavailable._");
  });
});

// Visitor text is the operator's own account speaking in the tracker: an anonymous visitor
// must not be able to ping the operator's colleagues or, on GitLab, run quick actions with it.
describe("visitor text cannot mention or command the tracker", () => {
  // GitLab's own rule for a user reference, independent of the formatter's: an oracle copying the
  // formatter's lookbehind couldn't see an @ after "-", "." or "+".
  const mentionable = /(?<!\w)@[A-Za-z0-9_-]/;
  const command = /^\s*\/[a-z]/m;
  const body = (m: Partial<Meta>) => buildIssueDescription({ ...meta, ...m }, null, false);

  it("an @name in the description, quote or name is not a mention", () => {
    const d = body({ description: "cc @octocat and @org/team, ping @all", quote: "thanks @root", reporterName: "@jdoe" });
    expect(d.match(mentionable), "a mention survived").toBeNull();
    // Still readable: the @ and the name are both there.
    expect(d).toContain("@\u200Boctocat");
    expect(d).toContain("@\u200Bjdoe");
  });

  it("an email address is left as it is", () => {
    expect(body({ description: "write to jane@example.com" })).toContain("jane@example.com");
  });

  it("a line that starts with / is not a GitLab quick action, in the description or after indentation", () => {
    const d = body({ description: "/close\n  /assign me\nsee /pricing\n/confidential" });
    expect(d.match(command), "a quick action survived").toBeNull();
    // A path mid-line is untouched.
    expect(d).toContain("see /pricing");
  });

  it("a line of === under text is not a heading", () => {
    const d = body({ description: "Forged heading\n===" });
    expect(d).toMatch(/\\=\\=\\=/);
  });

  it("a lone carriage return in the name cannot split the table row", () => {
    const d = body({ reporterName: "Ada\r| Page | [x](https://evil.example) |" });
    const row = d.split("\n").find((l) => l.startsWith("| Reporter"))!;
    expect(d.split("\n").filter((l) => l.startsWith("| Page"))).toHaveLength(1);
    expect(row).not.toContain("\r");
  });
});

describe("an access key pasted into visitor text is redacted after escaping", () => {
  it("a key with - or _ is still found in the description and name", () => {
    const key = "my-secret_key-123456";
    const project = { id: "demo", origins: [], accessKey: key } as unknown as ProjectConfig;
    const { description } = buildRedactedContent(project, { ...meta, description: `the key is ${key}`, reporterName: key }, null, false, null);
    expect(description).not.toContain("secret");
    expect(description).toContain("[redacted]");
  });
});

describe("mentions: every @ a tracker would read, and none inside an address", () => {
  const body = (m: Partial<Meta>) => buildIssueDescription({ ...meta, ...m }, null, false);
  const outsideAddresses = (t: string) => t.replace(/(?:https?:\/\/|www\.)[^\s<>]+/gi, "");

  it("an @ after -, . or + is neutralized too", () => {
    const d = body({ description: "ping -@octocat .@hubot +@all (@team)" });
    expect(outsideAddresses(d).match(/(?<!\w)@[A-Za-z0-9_-]/), "a mention survived").toBeNull();
  });

  it("an @ inside a web address is left alone, so the link still works", () => {
    const d = body({ description: "see https://medium.com/@user/post and www.youtube.com/@channel" });
    expect(d).toContain("https://medium.com/@user/post");
    expect(d).toContain("www.youtube.com/@channel");
  });

  it("the title is neutralized as well, because GitLab notifies on title mentions", () => {
    const { title } = buildRedactedContent({ id: "demo", origins: [] } as unknown as ProjectConfig, { ...meta, title: "Checkout broken @all" }, null, false, null);
    expect(title).toBe("Checkout broken @\u200Ball");
  });
});


describe("the address exemption only covers real addresses", () => {
  const body = (m: Partial<Meta>) => buildIssueDescription({ ...meta, ...m }, null, false);
  it("www.@all, http://@all and an address cut by an escape don't shelter a mention", () => {
    for (const d of ["www.@all", "http://@all", "https://x.com/&lt;@all"]) {
      expect(body({ description: d }), d).toContain("@\u200Ball");
    }
  });
  it("a title is neutralized even inside something that looks like an address", () => {
    const { title } = buildRedactedContent({ id: "demo", origins: [] } as unknown as ProjectConfig, { ...meta, title: "see https://medium.com/@all" }, null, false, null);
    expect(title).toContain("@\u200Ball");
  });
});
