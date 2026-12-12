import { describe, it, expect, afterEach } from "vitest";
import { readableDate } from "../dates";

// Dates a person reads, in their own time zone: "Jan 5, 2026", not an ISO date. The suite pins
// TZ=UTC (vitest.config.ts); the time-zone case sets its own zone and puts UTC back.
describe("readableDate", () => {
  afterEach(() => { process.env.TZ = "UTC"; });

  it("writes day, short month and year", () => {
    expect(readableDate(Date.UTC(2026, 0, 5, 12))).toBe("Jan 5, 2026");
    expect(readableDate(Date.UTC(2025, 11, 31, 12))).toBe("Dec 31, 2025");
  });

  it("follows the viewer's time zone, not UTC", () => {
    // 23:30 UTC on Jan 5 is already Jan 6 in Auckland, 13 hours ahead in January.
    const at = Date.UTC(2026, 0, 5, 23, 30);
    process.env.TZ = "Pacific/Auckland";
    expect(new Date(at).getTimezoneOffset(), "control: the time zone did not change").toBe(-780);
    expect(readableDate(at)).toBe("Jan 6, 2026");
  });
});
