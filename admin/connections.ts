import { apiFor } from "./dom";
import { TRACKERS, type TrackerKind } from "./integrations";
import type { errorMessage } from "./messages";

/**
 * The keys ("connections") each tracker holds, as the relay's GET /integrations lists
 * them. A tracker can hold several: two Linear workspaces, or two fine-grained GitHub tokens from
 * the same login. `default` is listed first; it is the one every project that names no connection
 * files through. `projects` are the ids of the projects filing through this key (a project that
 * stores its own token is listed under none).
 */
export type Connection = {
  id: string;
  name?: string;
  /** A pasted key's last four; a sign-in (`kind: "oauth"`) has none, so the relay sends none. */
  last4?: string;
  addedAt?: number;
  viewer?: string;
  /**
   * Linear only: `oauth` is a sign-in (its `name` is the workspace, `viewer` the person), `key` a
   * pasted key.
   */
  kind?: "oauth" | "key";
  /** A sign-in whose refresh Linear refused: it files nothing until it is reconnected. */
  needsReconnect?: boolean;
  /** Linear only: LINEAR_TOKEN in the relay's environment, with no stored key. */
  fromEnv?: boolean;
  /** Linear only: a stored `default` with LINEAR_TOKEN behind it, which takes over if it is removed. */
  envFallback?: boolean;
  projects: string[];
};

export type Connections = Record<TrackerKind, Connection[]>;

/**
 * Never rejects: apiFor turns a dropped connection into status 0. A tracker missing from a 200
 * answer reads as no connections.
 */
export async function loadConnections(apiBase: string): Promise<{ ok: true; connections: Connections; linearOAuth: boolean } | { ok: false; status: number }> {
  const { status, body } = await apiFor(apiBase)("/integrations");
  if (status !== 200) return { ok: false, status };
  const list = (kind: TrackerKind): Connection[] => {
    const c = body?.[kind]?.connections;
    return Array.isArray(c) ? (c as Connection[]) : [];
  };
  // Read here, not at module load: integrations.ts imports this module, so TRACKERS is not yet
  // defined then.
  const kinds = Object.keys(TRACKERS) as TrackerKind[];
  // Whether this relay has a Linear app configured, so Connect Linear is offered.
  return { ok: true, connections: Object.fromEntries(kinds.map((k) => [k, list(k)])) as Connections, linearOAuth: body?.linearOAuth === true };
}

/**
 * `list` with `c` in it: in place of the entry with its id, else at the end. A connection a
 * sign-in just made can be missing from the GET /integrations that follows (KV's list lags), and
 * the screen it returns to must still show it. A summary from `finish` carries no `projects`, so an
 * entry it replaces keeps its own, and a new one has none.
 *
 * Every other field is the summary's alone: the list can be up to a minute stale, and the summary
 * leaves fields out on purpose (needsReconnect once cleared, viewer when Linear names nobody, last4
 * on a sign-in), so a stale entry's value must not fill the gap.
 */
export function withConnection(list: Connection[], c: Connection): Connection[] {
  const old = list.find((x) => x.id === c.id);
  const merged = { ...c, projects: Array.isArray(c.projects) ? c.projects : old?.projects ?? [] };
  return old ? list.map((x) => (x.id === c.id ? merged : x)) : [...list, merged];
}

/**
 * The name the operator knows a key by: its own, else the tracker's, plus whose key it is when that
 * says more.
 */
export function connectionLabel(kind: TrackerKind, c: Connection): string {
  const name = c.name || TRACKERS[kind].name;
  // A sign-in is the workspace and the person; it has no key, so no last four.
  if (c.kind === "oauth") return c.viewer ? `${name} (Signed in as ${c.viewer})` : name;
  return c.viewer && c.viewer !== name ? `${name} (${c.viewer})` : name;
}

/**
 * POST a new key. `verified` is false when the relay saved it without reaching the tracker to
 * check it. A refusal's `error` is the relay's token, for errorMessage; it is never shown as is.
 * `host` is a GitLab project's host, sent so the relay can name the key from an allow-listed
 * self-managed instance; the relay ignores it for the other trackers, and callers send none there.
 */
export async function addConnection(apiBase: string, kind: TrackerKind, token: string, name?: string, host?: string): Promise<
  { ok: true; connection: Connection; verified: boolean } | { ok: false; error?: Parameters<typeof errorMessage>[0] & string; status: number }
> {
  const { status, body } = await apiFor(apiBase)(`/integrations/${kind}`, { method: "POST", body: JSON.stringify({ token, ...(name ? { name } : {}), ...(host ? { host } : {}) }) });
  if (status === 200 && body?.connection) return { ok: true, connection: body.connection as Connection, verified: body.verified !== false };
  return { ok: false, error: typeof body?.error === "string" ? body.error : undefined, status };
}
