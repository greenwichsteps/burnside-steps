/**
 * Whether a failed submission might nonetheless have filed something.
 *
 * If every throw out of a destination mapped to one `502 upstream failure`, the widget would
 * re-enable Submit and the reporter would press it, because from where they sit nothing happened.
 * If the tracker had in fact created the issue -- a timeout after the request went out, or a 2xx
 * whose body we could not read -- that retry would file a second one.
 *
 * The reporter cannot check: they have no access to the operator's tracker, which is why the
 * success state deliberately shows no issue link. So the only honest thing to do is say which kind
 * of failure it was and let them decide.
 *
 * Submit is NOT taken away from them. A duplicate issue is an annoyance for the operator; a bug
 * report that was actually lost and never re-sent is the product failing at the one thing it does.
 * Between those, the reporter should be told the truth and keep the button.
 */
export class MaybeFiledError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MaybeFiledError";
  }
}

/**
 * Send a request whose failure would be ambiguous. A throw here means the request left and no
 * answer came back: a timeout, a reset connection, a DNS failure. Some of those never reached the
 * tracker at all, but nothing in the response tells us which, so they are all reported as "maybe".
 */
export async function sendOnce(send: () => Promise<Response>, what: string): Promise<Response> {
  try {
    return await send();
  } catch (cause) {
    throw new MaybeFiledError(`${what} did not answer, so the report may or may not have been filed`, { cause });
  }
}

/**
 * A failure that retrying cannot fix.
 *
 * Distinct from MaybeFiledError, which answers a different question. MaybeFiledError is about
 * DUPLICATE RISK: did this maybe already file? PermanentError is about RETRYABILITY: is there any
 * point trying again? A revoked token is permanent and definitely filed nothing; a timeout is
 * transient and may have filed something. They are orthogonal, and collapsing them would tell a
 * reporter to retry a 401.
 *
 * Thrown where the knowledge is, rather than inferred from a message string at the boundary. Each
 * destination knows whether its own failure is a refusal: an unset token, a host that is not
 * allow-listed, a 4xx that is not 429.
 *
 * DEFAULT IS TRANSIENT. Anything not explicitly permanent stays retryable, because the two mistakes
 * are not equal: telling somebody to try again when they need not costs one wasted click, while
 * telling them not to bother when it would have worked loses a bug report.
 */
export class PermanentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PermanentError";
  }
}

export function isPermanent(e: unknown): boolean {
  return e instanceof PermanentError;
}

/**
 * Whether an HTTP status from a destination means "never" rather than "not now".
 *
 * 429 is the exception that makes this worth a function: it is a 4xx that means later, and grouping
 * it with the refusals would tell a reporter to give up during a window that clears in a minute.
 */
export function statusIsPermanent(status: number, headers?: Headers): boolean {
  // GitHub answers both of its rate limits with 403 as well as 429, and says which by its
  // headers. A rate limit means "later"; read as a refusal it would lose the report, put the
  // refusing warning on the dashboard and report it to onDestinationFailure as permanent.
  if (status === 403 && headers && (headers.get("retry-after") !== null || headers.get("x-ratelimit-remaining") === "0")) return false;
  return status >= 400 && status < 500 && status !== 429;
}

/**
 * A failed create, as the error the rest of the relay reads. A gateway's 502 or 504 comes
 * from something in front of the tracker and can arrive after the issue was created, so it is "may
 * have filed": the reporter isn't told to resend into a duplicate. A 503 and other 5xx are the
 * tracker saying it didn't process the request, so a retry stays possible straight away (see
 * submit-idempotency.spec.ts). A refusal is permanent.
 */
export const GATEWAY_STATUSES = new Set([502, 504]);
export function createFailure(tracker: string, res: Response): Error {
  if (GATEWAY_STATUSES.has(res.status)) return new MaybeFiledError(`${tracker} issue create failed: ${res.status}`);
  return statusIsPermanent(res.status, res.headers)
    ? new PermanentError(`${tracker} issue create failed: ${res.status}`)
    : new Error(`${tracker} issue create failed: ${res.status}`);
}
