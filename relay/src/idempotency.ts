import type { Env } from "./types";
import type { TenantId } from "./storage/types";

/**
 * Making a retry safe rather than merely warned about.
 *
 * Every throw from `destination.submit` answers one status, `502 upstream failure`, with only its
 * `maybeFiled` and `permanent` flags differing. That includes a truncated body on a GitHub 201 and
 * a missing `web_url` on a GitLab 2xx. The widget keeps Submit unless the failure is permanent, so
 * without a submission id on the path a retry after a successful-but-unreported file would create
 * a second issue and a second R2 object.
 *
 * `maybeFiled` tells the reporter we could not confirm it. That is the honest message and it does
 * not make the retry safe: it asks a person to go and check their tracker, and they press Submit
 * again regardless. This is the half that makes doing so harmless.
 *
 * FOUR STATES, and the distinctions are the design:
 *
 *   (absent)   nothing known. Proceed.
 *   pending    an attempt started and never recorded an outcome: the isolate died, or the deadline
 *              passed. It MAY have been filed, so a repeat is answered maybeFiled rather than filed
 *              again. Conservative deliberately -- a duplicate issue in someone's tracker is worse
 *              than a second "we could not confirm this".
 *   filed      the outcome, replayed verbatim. The case this exists for: the issue exists,
 *              the URL is known, and the reporter gets it instead of a second issue.
 *   (cleared)  a DEFINITE refusal, where nothing was created. Deleted so a genuine retry can
 *              genuinely succeed -- leaving it would turn a transient GitHub 503 into a
 *              permanently un-submittable report, which is worse than a duplicate.
 *
 * WHERE IT IS STORED, and why not the config store. The obvious home is `requireConfigStore`,
 * which both deployments already have. It is the wrong one: the Node self-host backs that with a
 * JSON file held in memory and rewritten WHOLE on every put, so a record per submission would
 * rewrite the operator's config file on every piece of feedback and grow it without bound. So:
 * Workers KV where there is one, an in-process map with the same expiry where there is not. A
 * self-host restart loses the window, and the worst case of that is the duplicate this prevents --
 * no worse than keeping no record at all.
 */
export interface SubmissionOutcome {
  issueUrl?: string;
  /** Set when the destination could not confirm; replayed so a repeat does not file again. */
  maybeFiled?: boolean;
}

type Stored = { state: "pending" } | ({ state: "filed" } & SubmissionOutcome);

/** A day: long enough for a reporter who walks away and comes back, short enough to expire. */
const TTL_SECONDS = 60 * 60 * 24;

const key = (tenantId: TenantId, submissionId: string) => `submission:${tenantId}:${submissionId}`;

/**
 * The self-host's backing. Module scope is correct here and only here: the Node relay is one
 * long-lived process, whereas a Worker isolate is neither long-lived nor singular, which is why
 * the KV path exists at all rather than this being used everywhere.
 */
const memory = new Map<string, { rec: Stored; expiresAtMs: number }>();

function memGet(k: string, nowMs: number): Stored | null {
  const hit = memory.get(k);
  if (!hit) return null;
  if (hit.expiresAtMs <= nowMs) { memory.delete(k); return null; }
  return hit.rec;
}

function memPut(k: string, rec: Stored, nowMs: number): void {
  // Opportunistic eviction. Without it a long-running self-host holds every submission id it has
  // ever seen, since nothing else sweeps this map.
  if (memory.size > 5000) for (const [mk, v] of memory) if (v.expiresAtMs <= nowMs) memory.delete(mk);
  memory.set(k, { rec, expiresAtMs: nowMs + TTL_SECONDS * 1000 });
}

/**
 * @returns the recorded outcome for a repeat, or null when this is the first attempt.
 *
 * A storage failure answers null: not knowing has to let the submission proceed. That costs the
 * duplicate this prevents, in the narrow window where KV is also down; the opposite would refuse to
 * file someone's report because a cache was unavailable.
 */
export async function recallSubmission(env: Env, tenantId: TenantId, submissionId: string, nowMs = Date.now()): Promise<SubmissionOutcome | null> {
  const k = key(tenantId, submissionId);
  try {
    const raw = env.CONFIG ? await env.CONFIG.get(k) : JSON.stringify(memGet(k, nowMs) ?? null);
    if (!raw || raw === "null") return null;
    const rec = JSON.parse(raw) as Stored;
    if (rec.state === "pending") return { maybeFiled: true };
    return { ...(rec.issueUrl ? { issueUrl: rec.issueUrl } : {}), ...(rec.maybeFiled ? { maybeFiled: true } : {}) };
  } catch {
    return null;
  }
}

/**
 * Written BEFORE the destination call. After it, the window this closes is exactly where it is
 * absent.
 */
export async function markPending(env: Env, tenantId: TenantId, submissionId: string, nowMs = Date.now()): Promise<void> {
  await write(env, key(tenantId, submissionId), { state: "pending" }, nowMs);
}

export async function recordSubmission(env: Env, tenantId: TenantId, submissionId: string, outcome: SubmissionOutcome, nowMs = Date.now()): Promise<void> {
  await write(env, key(tenantId, submissionId), { state: "filed", ...outcome }, nowMs);
}

/** For a refusal where nothing was created, so the reporter can actually try again. */
export async function forgetSubmission(env: Env, tenantId: TenantId, submissionId: string): Promise<void> {
  const k = key(tenantId, submissionId);
  try {
    if (env.CONFIG) await env.CONFIG.delete(k);
    else memory.delete(k);
  } catch { /* best effort: a stuck record expires on its own */ }
}

async function write(env: Env, k: string, rec: Stored, nowMs: number): Promise<void> {
  try {
    if (env.CONFIG) await env.CONFIG.put(k, JSON.stringify(rec), { expirationTtl: TTL_SECONDS });
    else memPut(k, rec, nowMs);
  } catch {
    // Best effort throughout. Failing to remember an attempt must never fail the attempt.
  }
}

/** Test seam only: the module-level map would otherwise leak state between cases. */
export function __resetIdempotencyMemory(): void { memory.clear(); }
