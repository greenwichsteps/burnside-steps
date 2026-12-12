import type { WidgetConfig, SubmitMeta } from "./types";

// `shotTooLarge` is the relay reporting that it filed the issue but dropped the attached
// screenshot for exceeding its cap. Success, with a caveat the reporter should see.
// `shotSkipped` is the same shape for other causes: the relay declined screenshots for this site
// (`shotSkippedReason: "storage"`), or the image was not a JPEG or PNG.
// `maybeFiled` is the relay saying it could not tell whether the report was filed: the tracker
// took the request and never answered, or answered in a way we could not read. Pressing Send again
// then risks a duplicate, which the reporter cannot check for themselves.
type SubmitResult =
  | { ok: true; issueUrl?: string; shotTooLarge?: boolean; shotSkipped?: boolean; shotSkippedReason?: "storage" }
  // `ticket` is the relay's verdict on the submission ticket, a fixed vocabulary. "expired" and
  // "missing" are recoverable, and the widget refetches and retries them once, silently.
  // `permanent` is the relay saying a retry cannot work. Distinct from `maybeFiled`,
  // which is about duplicate risk: a revoked token is permanent AND definitely filed nothing.
  // `reason` is what the reporter is told, derived here because this is the last place the HTTP
  // status exists. The two booleans alone would collapse four of the six reasons into "Couldn't
  // submit. Try again.", including a 429, where retrying at once is the one thing guaranteed to
  // fail.
  | { ok: false; error: string; reason: FailureReason; maybeFiled?: boolean; permanent?: boolean; ticket?: string };

/**
 * What a failed send means for the reporter, which is not the same as what went wrong.
 *
 *   maybe-filed   it may already be filed; another press risks a duplicate
 *   permanent     the relay says no retry can work: the operator's destination is broken
 *   rate-limited  429; worth sending again, but not immediately
 *   too-large     413. NOT "shorten it": the widget caps title, description, console and screenshot
 *                 at about 5 MB against the relay's 8 MB, so its own text cannot cause this. A proxy
 *                 in front of a self-hosted relay can (nginx's default limit is 1 MB, and its 413 is
 *                 HTML, hence classifying on the status and not the body)
 *   rejected      any other 4xx: the site refused the request (unknown origin, malformed meta, a
 *                 ticket that will never verify). Resending the same thing gets the same answer
 *   transient     5xx, 408, and a ticket that was only expired or missing, which the next press
 *                 refetches
 *
 * The order matters. maybe-filed wins over everything, a permanent failure included: "this might
 * already be filed" is what a reporter needs before they press anything again, and whose fault it
 * is comes second. permanent then wins over the status.
 */
export const FAILURE_REASONS = ["maybe-filed", "permanent", "rate-limited", "too-large", "rejected", "transient"] as const;
export type FailureReason = typeof FAILURE_REASONS[number];

export function failureReason(status: number, p: { maybeFiled?: boolean; permanent?: boolean; ticket?: string }): FailureReason {
  if (p.maybeFiled === true) return "maybe-filed";
  if (p.permanent === true) return "permanent";
  if (status === 429) return "rate-limited";
  if (status === 413) return "too-large";
  if (status === 403 && (p.ticket === "expired" || p.ticket === "missing")) return "transient";
  if (status >= 400 && status < 500 && status !== 408) return "rejected";
  return "transient";
}

export async function submitFeedback(
  config: WidgetConfig, meta: SubmitMeta, screenshot: Blob | null, timeoutMs = 30000,
): Promise<SubmitResult> {
  // Dry run short-circuits before anything is built or sent. Gating here rather than at
  // the call site keeps a single choke point: this is the only function that talks to
  // the relay, so no future caller can bypass it by accident and file a real issue from
  // a demo page. No issueUrl, because no issue exists.
  if (config.dryRun) return { ok: true };

  const fd = new FormData();
  fd.set("meta", JSON.stringify(meta));
  if (screenshot) fd.set("screenshot", screenshot, "screenshot.jpg");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.relay}/api/submit`, { method: "POST", body: fd, signal: controller.signal });
    let payload: { ok?: boolean; issueUrl?: string; error?: string; shotTooLarge?: boolean; shotSkipped?: boolean; shotSkippedReason?: string; maybeFiled?: boolean; permanent?: boolean; ticket?: string } = {};
    try { payload = await res.json(); } catch { /* non-JSON error body */ }
    if (res.ok && payload.ok) return { ok: true, issueUrl: payload.issueUrl, shotTooLarge: payload.shotTooLarge, shotSkipped: payload.shotSkipped, ...(payload.shotSkippedReason === "storage" ? { shotSkippedReason: "storage" as const } : {}) };
    const ticket = typeof payload.ticket === "string" ? payload.ticket : undefined;
    return { ok: false, error: payload.error ?? `Request failed (${res.status})`, reason: failureReason(res.status, { ...payload, ticket }), maybeFiled: payload.maybeFiled === true, permanent: payload.permanent === true, ...(ticket !== undefined ? { ticket } : {}) };
  } catch (e) {
    // The relay never answered US, so the same doubt applies one layer out: it may have
    // filed the issue and the response is what went missing. An abort is the widget's own 30s
    // deadline, which the relay's shorter upstream timeout sits inside, so the request was very
    // likely still in flight rather than never sent.
    //
    // Except when the browser says it is offline: then the request never left, nothing can have
    // been filed, and "it may already have been filed" would tell the visitor not to resend.
    if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, error: "Offline", reason: "transient" };
    return { ok: false, error: e instanceof Error && e.name === "AbortError" ? "Timed out" : "Network error", reason: "maybe-filed", maybeFiled: true };
  } finally {
    clearTimeout(timer);
  }
}
