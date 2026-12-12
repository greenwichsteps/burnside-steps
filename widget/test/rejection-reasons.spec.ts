import { describe, it, expect, vi, afterEach } from "vitest";
import { submitFeedback, failureReason, FAILURE_REASONS } from "../src/submit";
import { Popover } from "../src/popover";
import type { WidgetConfig, SubmitMeta } from "../src/types";

/**
 * Not every relay rejection gets "Couldn't submit. Try again." and Submit again: on a 429,
 * retrying at once is guaranteed to fail and adds load to the limiter that refused them, and a 403
 * for a misconfigured site is fixed by no number of retries. submit.ts carries the relay's answer out
 * faithfully, and the reason has to survive the trip to the popover.
 *
 * One test per rejection. Each response is shaped exactly as relay/src/ingress.ts
 * sends it, goes through the real submitFeedback, and is rendered by the real Popover. Assertions
 * are on the EXACT sentence and button label, so no row can pass on a neighbor's copy.
 */

const config: WidgetConfig = { projectId: "p", relay: "https://relay.example.com", mode: "on" };
const meta = { projectId: "p", title: "t" } as unknown as SubmitMeta;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function respond(status: number, body: string, contentType = "application/json") {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers: { "Content-Type": contentType } })));
}
async function shown() {
  const res = await submitFeedback(config, meta, null);
  if (res.ok) throw new Error("the stubbed response was treated as a success");
  const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
  p.setError(res.reason);
  const send = p.el.querySelector<HTMLButtonElement>(".bs-send")!;
  return { reason: res.reason, status: p.el.querySelector(".bs-status")!.textContent, button: send.textContent, disabled: send.disabled };
}

const RATE = "Too many reports were submitted just now. Wait a minute, then submit again.";
const LARGE = "This report is too large for this site to accept.";
const REJECTED = "This site couldn't accept your feedback.";
const TRANSIENT = "Couldn't submit. Try again.";
const PERMANENT = "This site's feedback isn't reaching its destination.";
const MAYBE = "We couldn't confirm this was submitted. It may already have been filed.";

describe("what the reporter is shown, per relay response", () => {
  it("429 rate limited: wait, then send again", async () => {
    respond(429, JSON.stringify({ ok: false, error: "rate limited" }));
    expect(await shown()).toEqual({ reason: "rate-limited", status: RATE, button: "Submit again", disabled: false });
  });

  it("413 payload too large: not a retry", async () => {
    respond(413, JSON.stringify({ ok: false, error: "payload too large" }));
    expect(await shown()).toEqual({ reason: "too-large", status: LARGE, button: "Submit", disabled: true });
  });

  // nginx's default client_max_body_size is 1 MB and its 413 is an HTML page, so a self-hosted
  // relay behind it answers with no JSON at all. Classified on the status for exactly this.
  it("413 from a proxy in front of the relay, with an HTML body", async () => {
    respond(413, "<html><body>413 Request Entity Too Large</body></html>", "text/html");
    expect(await shown()).toEqual({ reason: "too-large", status: LARGE, button: "Submit", disabled: true });
  });

  it("403 forbidden: the site refused it", async () => {
    respond(403, JSON.stringify({ ok: false, error: "forbidden" }));
    expect(await shown()).toEqual({ reason: "rejected", status: REJECTED, button: "Submit", disabled: true });
  });

  it("400 meta is not valid JSON: the site refused it", async () => {
    respond(400, JSON.stringify({ ok: false, error: "meta is not valid JSON" }));
    expect(await shown()).toEqual({ reason: "rejected", status: REJECTED, button: "Submit", disabled: true });
  });

  it("403 invalid submission ticket that will never verify: the site refused it", async () => {
    respond(403, JSON.stringify({ ok: false, error: "invalid submission ticket", ticket: "bad-signature" }));
    expect(await shown()).toEqual({ reason: "rejected", status: REJECTED, button: "Submit", disabled: true });
  });

  // The widget refetches on "expired" and "missing" before this is ever shown, and the next
  // press refetches again. So this one is honestly worth another try.
  it("403 invalid submission ticket that was only expired: try again", async () => {
    respond(403, JSON.stringify({ ok: false, error: "invalid submission ticket", ticket: "expired" }));
    expect(await shown()).toEqual({ reason: "transient", status: TRANSIENT, button: "Submit again", disabled: false });
  });

  it("502 upstream failure: try again", async () => {
    respond(502, JSON.stringify({ ok: false, error: "upstream failure" }));
    expect(await shown()).toEqual({ reason: "transient", status: TRANSIENT, button: "Submit again", disabled: false });
  });

  it("502 permanent: the site's destination is broken", async () => {
    respond(502, JSON.stringify({ ok: false, error: "upstream failure", permanent: true }));
    expect(await shown()).toEqual({ reason: "permanent", status: PERMANENT, button: "Submit", disabled: true });
  });

  it("502 maybe filed: it may already be there", async () => {
    respond(502, JSON.stringify({ ok: false, error: "upstream failure", maybeFiled: true }));
    expect(await shown()).toEqual({ reason: "maybe-filed", status: MAYBE, button: "Submit again", disabled: false });
  });

  it("the network threw: it may already be there", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await shown()).toEqual({ reason: "maybe-filed", status: MAYBE, button: "Submit again", disabled: false });
  });
});

describe("the rules every reason keeps", () => {
  // A failure that sending again can't fix grays Send out, and every other one keeps it pressable.
  it("grays Send out exactly where sending again can't help", () => {
    for (const r of FAILURE_REASONS) {
      const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
      p.setError(r);
      const hopeless = r === "permanent" || r === "too-large" || r === "rejected";
      expect(p.el.querySelector<HTMLButtonElement>(".bs-send")?.disabled, r).toBe(hopeless);
    }
  });

  it("never instructs a retry where resending cannot help", () => {
    for (const r of ["permanent", "too-large", "rejected"] as const) {
      const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
      p.setError(r);
      const button = (p.el.querySelector(".bs-send")?.textContent ?? "").toLowerCase();
      const status = (p.el.querySelector(".bs-status")?.textContent ?? "").toLowerCase();
      expect(button, `${r}: the button instructs a retry`).not.toMatch(/retry|try again|send again|submit again/);
      expect(status, `${r}: the sentence instructs a retry`).not.toMatch(/\btry again\b(?! later)|then (send|submit) again/);
    }
  });

  // A reason that fell through to another's copy would make two rows of the table identical.
  it("gives each reason a sentence of its own", () => {
    const sentences = FAILURE_REASONS.map((r) => {
      const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
      p.setError(r);
      return p.el.querySelector(".bs-status")?.textContent;
    });
    expect(new Set(sentences).size).toBe(FAILURE_REASONS.length);
  });

  // The reporter is a stranger on someone else's site: nothing about which credential or which
  // tracker is broken may reach them.
  it("names nothing of the operator's", () => {
    for (const r of FAILURE_REASONS) {
      const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [] });
      p.setError(r);
      expect(p.el.querySelector(".bs-status")?.textContent ?? "", r).not.toMatch(/linear|github|gitlab|token|origin|ticket|4\d\d|5\d\d/i);
    }
  });
});

describe("the order of precedence", () => {
  it("puts maybe-filed ahead of permanent, and both ahead of the status", () => {
    // The relay's explicit verdicts outrank any status, including the ones checked first below them.
    expect(failureReason(429, { maybeFiled: true })).toBe("maybe-filed");
    expect(failureReason(429, { permanent: true })).toBe("permanent");
    expect(failureReason(413, { permanent: true })).toBe("permanent");
  });

  it("treats 408 and 5xx as worth another try", () => {
    expect(failureReason(408, {})).toBe("transient");
    expect(failureReason(503, {})).toBe("transient");
  });
});
