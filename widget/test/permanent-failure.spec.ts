import { describe, it, expect, vi, afterEach } from "vitest";
import { Popover } from "../src/popover";
import { failureReason } from "../src/submit";

/**
 * The reporter's half.
 *
 * A revoked destination token makes every submit fail with 401 forever. "Couldn't submit. Try
 * again." has the reporter retry something that can never work, then conclude the site is broken.
 * They would be right, and they would blame the wrong party.
 *
 * The relay says `permanent` when it knows. The widget then stops PROMISING a retry will help: it
 * says the problem is on the site's side, and grays Send out, since sending again cannot fix a
 * broken destination. The button stays on the card and the text stays in the form.
 */

const pop = () => new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
const textOf = (p: Popover) => (p.el.textContent || "").replace(/\s+/g, " ").trim();
afterEach(() => vi.restoreAllMocks());

describe("a failure that retrying can fix", () => {
  it("still invites a retry", () => {
    const p = pop();
    p.setError("transient");
    expect(textOf(p).toLowerCase()).toContain("try again");
  });
});

describe("a failure that retrying cannot fix", () => {
  // No "try again", now or later. Submit is grayed out for good in this form, so any promise of a
  // retry is one the form can't keep.
  it("doesn't tell the reporter to try again, now or later", () => {
    const p = pop();
    p.setError("permanent");
    expect(textOf(p).toLowerCase()).not.toMatch(/try again|retry/);
  });

  it("says the problem is not theirs, so they stop pressing the button", () => {
    const p = pop();
    p.setError("permanent");
    // The specific words are a copy choice. What this pins is that the reporter is told the
    // failure is on the site's side, because "Couldn't submit" alone reads as their own connection.
    expect(textOf(p).toLowerCase()).toMatch(/site|owner|isn't reaching|not reaching/);
  });

  /**
   * The sentence above the button and the button itself have to agree. Asserted on the BUTTON as
   * well as the whole popover, so a label that offers the retry fails here by name, and so does a
   * button left with no label at all.
   */
  it("does not offer a retry on the button, and keeps its label", () => {
    const p = pop();
    p.setError("permanent");
    const label = (p.el.querySelector(".bs-send")?.textContent || "").toLowerCase();
    expect(label, "the button contradicts the sentence directly above it").not.toMatch(/retry|try again/);
    expect(label.length, "the button lost its label entirely").toBeGreaterThan(0);
  });

  // The button stays. Sending again can't fix a broken destination, so Send is grayed out rather
  // than left pressable. It stays on the card, reading Submit.
  it("grays Send out, and keeps it on the card", () => {
    const p = pop();
    p.setError("permanent");
    const send = p.el.querySelector(".bs-send") as HTMLButtonElement;
    expect(send, "the send button vanished").toBeTruthy();
    expect(send.disabled).toBe(true);
    expect(send.textContent).toBe("Submit");
  });
});

describe("maybe-filed still takes precedence", () => {
  // A permanent failure that MIGHT have filed is the one combination where the duplicate warning
  // matters more: the reporter needs to know a second press could double-file before they are told
  // anything about whose fault it is.
  // The precedence lives in failureReason, so it is asserted there: the popover only renders the
  // reason it is given.
  it("warns about the duplicate rather than the permanence", () => {
    const reason = failureReason(502, { maybeFiled: true, permanent: true });
    expect(reason).toBe("maybe-filed");
    const p = pop();
    p.setError(reason);
    expect(textOf(p).toLowerCase()).toContain("already");
  });
});
