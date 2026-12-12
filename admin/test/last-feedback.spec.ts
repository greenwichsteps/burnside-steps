import { describe, it, expect } from "vitest";
import { feedbackLabel, feedbackBadge } from "../last-feedback";

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms: number) => feedbackLabel(NOW - ms, NOW);

describe("feedbackLabel", () => {
  it("says a project with no feedback is waiting", () => {
    expect(feedbackLabel(undefined, NOW)).toBe("Waiting for first feedback");
  });
  it("reads just now under a minute", () => {
    expect(ago(0)).toBe("Last feedback just now");
    expect(ago(59_999)).toBe("Last feedback just now");
  });
  it("a future timestamp reads just now", () => {
    expect(feedbackLabel(NOW + 5 * MIN, NOW)).toBe("Last feedback just now");
  });
  it("counts minutes, singular at one", () => {
    expect(ago(MIN)).toBe("Last feedback 1 minute ago");
    expect(ago(5 * MIN)).toBe("Last feedback 5 minutes ago");
    expect(ago(HOUR - 1)).toBe("Last feedback 59 minutes ago");
  });
  it("counts hours, singular at one", () => {
    expect(ago(HOUR)).toBe("Last feedback 1 hour ago");
    expect(ago(3 * HOUR)).toBe("Last feedback 3 hours ago");
    expect(ago(24 * HOUR - 1)).toBe("Last feedback 23 hours ago");
  });
  it("reads yesterday from 24 to 48 hours", () => {
    expect(ago(24 * HOUR)).toBe("Last feedback yesterday");
    expect(ago(48 * HOUR - 1)).toBe("Last feedback yesterday");
  });
  it("counts days up to 30", () => {
    expect(ago(48 * HOUR)).toBe("Last feedback 2 days ago");
    expect(ago(29 * DAY)).toBe("Last feedback 29 days ago");
  });
  it("names the date from 30 days on, as a readable date", () => {
    expect(ago(30 * DAY)).toBe("Last feedback on Oct 25, 2026");
    expect(feedbackLabel(Date.UTC(2026, 0, 5, 12), NOW)).toBe("Last feedback on Jan 5, 2026");
  });
});

describe("feedbackBadge", () => {
  it("is a success badge when there is feedback and a plain one when not", () => {
    const on = feedbackBadge(NOW - 3 * HOUR, NOW);
    expect(on).toContain("ds-badge--success");
    expect(on).toContain("Last feedback 3 hours ago");
    const off = feedbackBadge(undefined, NOW);
    expect(off).toContain('class="ds-badge"');
    expect(off).not.toContain("--success");
    expect(off).toContain("Waiting for first feedback");
  });
});
