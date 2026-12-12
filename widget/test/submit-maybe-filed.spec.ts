import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Popover } from "../src/popover";

// If every failed submission looks the same to the reporter ("Couldn't submit. Try again."), a
// timeout that arrives AFTER the tracker created the issue invites a second one, and the reporter
// cannot check -- they have no access to the operator's tracker, which is why the success
// state deliberately shows no issue link.

const popover = () => new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
const statusOf = (p: Popover) => p.el.textContent ?? "";

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => vi.restoreAllMocks());

describe("what a failed send tells the reporter", () => {
  it("says it failed, and offers to submit again, after an ordinary failure", () => {
    const p = popover();
    document.body.appendChild(p.el);
    p.setError();
    expect(statusOf(p)).toContain("Couldn't submit");
    expect(p.el.textContent).toContain("Submit again");
  });

  it("says it could not be confirmed when the outcome is unknown", () => {
    const p = popover();
    document.body.appendChild(p.el);
    p.setError("maybe-filed");
    expect(statusOf(p)).toContain("may already have been filed");
    // "Retry" would assert the first one failed, which is the thing we do not know.
    expect(p.el.textContent).not.toContain("Retry");
    expect(p.el.textContent).toContain("Submit again");
  });

  // Taking the button away would leave a reporter with a report they can neither confirm nor
  // re-send. A duplicate is an annoyance; a lost bug report is the product failing at its one job.
  it("leaves Send available either way", () => {
    for (const maybe of [false, true]) {
      const p = popover();
      document.body.appendChild(p.el);
      p.setError(maybe ? "maybe-filed" : "transient");
      const btn = p.el.querySelector<HTMLButtonElement>(".bs-send");
      expect(btn?.disabled, `send was disabled for maybeFiled=${maybe}`).toBe(false);
    }
  });
});
