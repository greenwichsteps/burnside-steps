import { describe, it, expect } from "vitest";
import { parseMeta } from "../src/validate";

const base = {
  projectId: "demo", title: "Button misaligned", url: "https://x.com",
  viewport: { w: 100, h: 200, dpr: 1 }, consoleLog: [], sdk: "2.0.0",
};

describe("parseMeta", () => {
  it("accepts a valid payload", () => { expect(parseMeta(base).ok).toBe(true); });
  it("rejects a non-object", () => { expect(parseMeta("nope").ok).toBe(false); });
  it("rejects empty title", () => { expect(parseMeta({ ...base, title: "" }).ok).toBe(false); });
  it("rejects title over 120 chars", () => { expect(parseMeta({ ...base, title: "x".repeat(121) }).ok).toBe(false); });
  it("accepts a title that is ≤120 after trimming even if raw length exceeds 120", () => {
    const r = parseMeta({ ...base, title: "x".repeat(119) + "   " });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.title).toBe("x".repeat(119));
  });
  it("rejects a title whose trimmed length exceeds 120", () => {
    expect(parseMeta({ ...base, title: "  " + "x".repeat(121) + "  " }).ok).toBe(false);
  });
  it("accepts optional description and rejects >5000", () => {
    expect(parseMeta({ ...base, description: "detail" }).ok).toBe(true);
    expect(parseMeta({ ...base, description: "x".repeat(5001) }).ok).toBe(false);
  });
  it("clamps pin coords to 0..1", () => {
    const r = parseMeta({ ...base, pin: { xPct: 1.5, yPct: -0.2 } });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.pin).toEqual({ xPct: 1, yPct: 0 });
  });
  // `title` is required; a `comment` field stands in for neither the title nor the description.
  it("refuses a payload with `comment` and no `title`", () => {
    const { title: _t, ...noTitle } = base;
    expect(parseMeta(noTitle), "control: the payload is refused without a title").toEqual({ ok: false, error: "title 1–120 chars" });
    expect(parseMeta({ ...noTitle, comment: "the button does nothing" })).toEqual({ ok: false, error: "title 1–120 chars" });
  });
  it("ignores `comment` beside a title: it is not the description", () => {
    const r = parseMeta({ ...base, comment: "the button does nothing" });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.title).toBe("Button misaligned");
    expect(r.value.description, "a comment field became the issue's description").toBeUndefined();
  });
  it("rejects missing projectId", () => { expect(parseMeta({ ...base, projectId: "" }).ok).toBe(false); });
  it("rejects bad viewport", () => { expect(parseMeta({ ...base, viewport: { w: "a", h: 1, dpr: 1 } }).ok).toBe(false); });
  it("caps consoleLog to 50 and truncates text to 500", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ level: "log", ts: i, text: "y".repeat(900) }));
    const r = parseMeta({ ...base, consoleLog: many });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.consoleLog).toHaveLength(50);
    expect(r.value.consoleLog[0]!.text.length).toBe(500);
  });
  it("caps a console entry level to 20 chars", () => {
    const r = parseMeta({ ...base, consoleLog: [{ level: "x".repeat(50), ts: 1, text: "hi" }] });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.consoleLog[0]!.level.length).toBe(20);
  });
  it("rejects an overlong reporterName", () => { expect(parseMeta({ ...base, reporterName: "z".repeat(101) }).ok).toBe(false); });

  // /api/submit is public, so these two need a bound tighter than MAX_BODY (8MB). They
  // truncate rather than reject: the reporter does not choose the query string on the page
  // they happen to be reporting from, so a long URL must not cost them the whole report.
  it("truncates an overlong url to 2048 chars rather than rejecting", () => {
    const long = `https://x.com/?q=${"a".repeat(9000)}`;
    const r = parseMeta({ ...base, url: long });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.url).toHaveLength(2048);
    expect(r.value.url).toBe(long.slice(0, 2048));
  });
  it("truncates an overlong sdk to 40 chars", () => {
    const r = parseMeta({ ...base, sdk: "v".repeat(500) });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.sdk).toHaveLength(40);
  });
  it("leaves an ordinary url and sdk untouched", () => {
    const r = parseMeta({ ...base, url: "https://x.com/pricing?ref=nav", sdk: "2.0.0" });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.url).toBe("https://x.com/pricing?ref=nav");
    expect(r.value.sdk).toBe("2.0.0");
  });
  it("parses selected tag ids", () => {
    const r = parseMeta({ ...base, tags: ["bug", "checkout"] });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.tags).toEqual(["bug", "checkout"]);
  });
  it("leaves tags undefined when tags is not an array", () => {
    const r = parseMeta({ ...base, tags: "bug" });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.tags).toBeUndefined();
  });
  it("leaves tags undefined when all entries are filtered out (empty result)", () => {
    const r = parseMeta({ ...base, tags: [123, "", "x".repeat(61)] });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.tags).toBeUndefined();
  });
  it("leaves tags undefined when absent", () => {
    const r = parseMeta(base);
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.tags).toBeUndefined();
  });
  it("truncates more than 20 tag ids to 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => `tag-${i}`);
    const r = parseMeta({ ...base, tags: many });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.tags).toHaveLength(20);
    expect(r.value.tags).toEqual(many.slice(0, 20));
  });
});

// The widget names the font hosts whose faces the capture could not embed, so the
// issue can admit the screenshot's text re-wrapped. /api/submit is public, so this list is
// attacker-supplied like every other field and lands in the operator's issue body.
describe("fontHostsSkipped", () => {
  const withHosts = (v: unknown) => parseMeta({ ...base, fontHostsSkipped: v });

  it("keeps a plausible host list", () => {
    const r = withHosts(["fonts.googleapis.com", "use.typekit.net"]);
    expect(r.ok && r.value.fontHostsSkipped).toEqual(["fonts.googleapis.com", "use.typekit.net"]);
  });

  // Validated by SHAPE rather than escaped on the way out. A hostname has no spaces, brackets,
  // parentheses or backticks, so anything that could close a markdown construct fails to be one.
  // That is a stronger guarantee than remembering to encode it at the one place it renders.
  it("drops an entry carrying markdown, so nothing can be injected into the issue body", () => {
    const r = withHosts(["[click](https://evil.example)", "fonts.gstatic.com"]);
    expect(r.ok && r.value.fontHostsSkipped,
      "a non-hostname survived into the issue body").toEqual(["fonts.gstatic.com"]);
  });

  it("drops an entry with a backtick, which would open a code span", () => {
    const r = withHosts(["a`b.com"]);
    expect(r.ok && r.value.fontHostsSkipped).toBeUndefined();
  });

  it("drops a non-string entry", () => {
    const r = withHosts([{ toString: () => "fonts.gstatic.com" }, 42, null]);
    expect(r.ok && r.value.fontHostsSkipped).toBeUndefined();
  });

  it("caps how many hosts one report can carry", () => {
    const many = Array.from({ length: 40 }, (_, i) => `h${i}.example.com`);
    const r = withHosts(many);
    expect(r.ok && (r.value.fontHostsSkipped ?? []).length).toBeLessThanOrEqual(10);
  });

  it("drops a host longer than a hostname can be", () => {
    const r = withHosts([`${"a".repeat(300)}.com`]);
    expect(r.ok && r.value.fontHostsSkipped).toBeUndefined();
  });

  // Absent and empty have to mean the same thing, because format.ts renders the caveat on
  // presence alone.
  it("omits the field entirely rather than sending an empty list", () => {
    const r = withHosts([]);
    expect(r.ok && r.value.fontHostsSkipped).toBeUndefined();
  });

  it("omits the field when it is not an array at all", () => {
    const r = withHosts("fonts.gstatic.com");
    expect(r.ok && r.value.fontHostsSkipped).toBeUndefined();
  });

  it("does not reject the whole report over a bad list", () => {
    expect(withHosts(["<script>"]).ok, "a cosmetic field cost the reporter their whole write-up").toBe(true);
  });
});

// The text a reporter selected on the page before pressing Comment.
describe("parseMeta quote", () => {
  const val = (extra: object) => { const r = parseMeta({ ...base, ...extra }); if (!r.ok) throw new Error(r.error); return r.value; };
  it("is optional", () => { expect(val({}).quote).toBeUndefined(); });
  it("a quote over 2000 characters is truncated, not rejected", () => {
    expect(val({ quote: "q".repeat(2500) }).quote).toBe("q".repeat(2000));
    expect(val({ quote: "kept" }).quote).toBe("kept");
  });
  it("a non-string quote is dropped", () => { expect(val({ quote: { x: 1 } }).quote).toBeUndefined(); });
  it("an empty or whitespace quote is dropped", () => {
    expect(val({ quote: "" }).quote).toBeUndefined();
    expect(val({ quote: "  \n " }).quote).toBeUndefined();
  });
});

// Why the widget took no screenshot: one of three words, or nothing.
describe("captureFailed", () => {
  it("keeps the three reasons the widget sends", () => {
    for (const reason of ["csp", "timeout", "error"]) {
      const r = parseMeta({ ...base, captureFailed: reason });
      if (!r.ok) throw new Error("expected ok");
      expect(r.value.captureFailed).toBe(reason);
    }
  });
  it("drops anything else rather than refusing the report", () => {
    for (const reason of ["CSP", "<b>x</b>", 1, true, null]) {
      const r = parseMeta({ ...base, captureFailed: reason });
      if (!r.ok) throw new Error(`refused a report over captureFailed ${String(reason)}`);
      expect(r.value.captureFailed).toBeUndefined();
    }
  });
});

// Half an emoji is not valid Unicode; a tracker may refuse the whole report over it.
describe("lone surrogates", () => {
  it("become U+FFFD in every free-text field, and a whole emoji is kept", () => {
    const half = "\uD83D";
    const r = parseMeta({ projectId: "p", title: `t${half}`, description: `d${half} 😀`, quote: `q${half}`, reporterName: `n${half}`, url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [{ level: "log", ts: 1, text: `c${half}` }], sdk: "2" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const v = r.value;
    for (const s of [v.title, v.description!, v.quote!, v.reporterName!, v.consoleLog[0]!.text]) expect(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])/.test(s.replace(/😀/g, "")), s).toBe(false);
    expect(v.description).toContain("😀");
    expect(v.title).toBe("t�");
  });
});
