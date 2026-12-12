/**
 * Every outbound `fetch` carries a deadline. Without one, the consequences differ per caller and
 * none are theoretical:
 *
 *   - a stalled `api.github.com` outlives the widget's own 30s abort, so the reporter is told
 *     "Timed out" while the issue may in fact exist;
 *   - the Node self-host's drain is unbounded, so shutdown hangs on the same calls.
 *
 * Named rather than inlined so the policy is in one place and so timeouts.spec.ts can assert the
 * band they must stay inside. The exact numbers are a judgment; being finite is not.
 */

/** Issue creation and the rest of the ordinary API surface. Comfortably past a slow p99 without
 *  outliving the widget's own 30s abort, which is what decides what the reporter is told. */
export const API_TIMEOUT_MS = 10_000;

/** Screenshot uploads, which are up to 5 MB on a reporter's connection rather than ours. */
export const UPLOAD_TIMEOUT_MS = 20_000;

/** Calls made while an operator waits on a form: a token test in the admin panel. Failing fast and
 *  saying so beats a spinner, because the operator can retry and a stuck page reads as broken. */
export const INTERACTIVE_TIMEOUT_MS = 5_000;
