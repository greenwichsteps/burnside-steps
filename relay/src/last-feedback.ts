import { getConfigStore, type TenantId } from "./storage";
import type { Env } from "./types";

// One timestamp per project: when the destination last accepted a report. Not a counter
// and not a history. The dashboard reads it to say "last feedback 3 days ago" and nothing else.
//
// Its own key prefix, not `project:`, so listProjects never mistakes a record for a project.
const FEEDBACK_PREFIX = "feedback:";
export const feedbackKey = (projectId: string) => `${FEEDBACK_PREFIX}${projectId}`;

/** Best-effort by contract: it never rejects, because it runs on the path of a filed report. */
export async function recordLastFeedback(env: Env, tenantId: TenantId, projectId: string, now = Date.now()): Promise<void> {
  try {
    await getConfigStore(env, tenantId)?.put(feedbackKey(projectId), JSON.stringify({ at: now }));
  } catch (e) {
    // A KV write is limited to one per second per key, so a burst of reports 429s here. The report
    // is already filed; losing one timestamp of a burst costs nothing.
    console.warn("last feedback not recorded", { projectId, error: e instanceof Error ? e.name : "unknown" });
  }
}

/** Ids with no record, a corrupt record, or an unreadable store are simply absent from the map. */
export async function readLastFeedback(env: Env, tenantId: TenantId, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const store = getConfigStore(env, tenantId);
  if (!store) return out;
  await Promise.all(ids.map(async (id) => {
    try {
      const raw = await store.get(feedbackKey(id));
      if (!raw) return;
      const at = (JSON.parse(raw) as { at?: unknown }).at;
      if (typeof at === "number" && Number.isFinite(at)) out.set(id, at);
    } catch { /* absent */ }
  }));
  return out;
}

export async function forgetLastFeedback(env: Env, tenantId: TenantId, projectId: string): Promise<void> {
  try { await getConfigStore(env, tenantId)?.delete(feedbackKey(projectId)); } catch { /* best effort */ }
  try { await getConfigStore(env, tenantId)?.delete(failureKey(projectId)); } catch { /* best effort */ }
}

// When the destination last refused a report in a way retrying can't fix: a revoked or expired
// key, a repository or team that's gone. Without it the operator hears nothing (every report fails
// while Integrations says Connected); only an onDestinationFailure hook, where one is supplied,
// knows.
// The dashboard shows it while it is newer than the last report that got through, so it clears
// itself the moment one does. Its own prefix: "feedback-failed:" does not start with "feedback:".
const FAILURE_PREFIX = "feedback-failed:";
export const failureKey = (projectId: string) => `${FAILURE_PREFIX}${projectId}`;

/** Forgotten when the project's destination changes: the refusal was the old tracker's, and the
 *  badge would name the new one. Best-effort. */
export async function forgetLastFailure(env: Env, tenantId: TenantId, projectId: string): Promise<void> {
  try { await getConfigStore(env, tenantId)?.delete(failureKey(projectId)); } catch { /* best effort */ }
}

/** Best-effort, like recordLastFeedback: it runs on the path of a report that already failed. */
export async function recordLastFailure(env: Env, tenantId: TenantId, projectId: string, now = Date.now()): Promise<void> {
  try {
    await getConfigStore(env, tenantId)?.put(failureKey(projectId), JSON.stringify({ at: now }));
  } catch (e) {
    console.warn("last failure not recorded", { projectId, error: e instanceof Error ? e.name : "unknown" });
  }
}

/** Same shape and rules as readLastFeedback. */
export async function readLastFailure(env: Env, tenantId: TenantId, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const store = getConfigStore(env, tenantId);
  if (!store) return out;
  await Promise.all(ids.map(async (id) => {
    try {
      const raw = await store.get(failureKey(id));
      if (!raw) return;
      const at = (JSON.parse(raw) as { at?: unknown }).at;
      if (typeof at === "number" && Number.isFinite(at)) out.set(id, at);
    } catch { /* absent */ }
  }));
  return out;
}
