import type { Env, ProjectConfig } from "./types";
import { forgetLastFeedback, feedbackKey, failureKey } from "./last-feedback";
import { getConfigStore, requireConfigStore, DEFAULT_TENANT, mintTenantId } from "./storage";
import type { TenantId } from "./storage/types";

const PREFIX = "project:";
const TTL_MS = 60_000;
// Bound the per-isolate cache: the public multi-tenant ingress takes tenantId from the URL
// path (attacker-controlled, unbounded), so without a cap a flood of distinct ids grows the
// map until the isolate is OOM-killed. Evict the least recently used entry past this size.
export const CACHE_MAX = 1000;

export type ConnectionKind = "linear" | "github" | "gitlab";
const KINDS: readonly ConnectionKind[] = ["linear", "github", "gitlab"];
/** The sign-in part of a Linear connection: `token` is then the short-lived access token. */
export interface LinearOAuth { refreshToken: string; accessExpiresAt: number; refreshIssuedAt: number; userId: string; orgId: string; needsReconnect?: true }
export interface ConnectionRecord { token: string; name?: string; addedAt?: number; viewer?: string; fromEnv?: true; oauth?: LinearOAuth }
/** A stored `oauth` part that is not whole is dropped, so the record reads as a pasted key. */
function parseOAuth(v: unknown): LinearOAuth | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.refreshToken !== "string" || !o.refreshToken) return undefined;
  if (typeof o.accessExpiresAt !== "number" || typeof o.refreshIssuedAt !== "number") return undefined;
  if (typeof o.userId !== "string" || typeof o.orgId !== "string") return undefined;
  return { refreshToken: o.refreshToken, accessExpiresAt: o.accessExpiresAt, refreshIssuedAt: o.refreshIssuedAt, userId: o.userId, orgId: o.orgId, ...(o.needsReconnect === true ? { needsReconnect: true as const } : {}) };
}
/**
 * `extra`: each key registered with cachedTenantKey that the tenant's store holds, by its raw
 * value.
 */
export interface Resolved { projects: Map<string, ProjectConfig>; connections: Record<ConnectionKind, Map<string, ConnectionRecord>>; extra: ReadonlyMap<string, string> }
const cache = new Map<string, { at: number; data: Resolved }>();

export function invalidateConfigCache(tenantId?: TenantId): void {
  if (tenantId === undefined) {
    cache.clear();
    projectCache.clear();
    return;
  }
  cache.delete(tenantId);
  // The per-project cache is cleared by the same call, so writers keep one invalidation gesture
  // rather than two that can fall out of step.
  const prefix = `${tenantId}\u0000`;
  for (const key of projectCache.keys()) if (key.startsWith(prefix)) projectCache.delete(key);
}

const INTEGRATION_PREFIX = "integration:";
const CONNECTION_ID = /^[a-z0-9]{10}$/;
/** An id from outside is checked with this before any storage key is built from it. */
export function isConnectionId(s: unknown): s is string {
  return typeof s === "string" && (s === "default" || CONNECTION_ID.test(s));
}
function parseConnectionKey(name: string): { kind: ConnectionKind; id: string } | undefined {
  const [kind, id, ...rest] = name.slice(INTEGRATION_PREFIX.length).split(":");
  if (kind === undefined || !(KINDS as readonly string[]).includes(kind) || rest.length > 0) return undefined;
  if (id === undefined) return { kind: kind as ConnectionKind, id: "default" };
  // `default` is only ever the bare key, so `integration:<kind>:default` is not a connection.
  if (id === "default" || !CONNECTION_ID.test(id)) return undefined;
  return { kind: kind as ConnectionKind, id };
}

/** The keys cachedTenantKey registered, in registration order. */
const extraKeys = new Set<string>();

/**
 * A reader for one key a host keeps in each tenant's config store and reads on a hot path, such as
 * a plan resolved on every widget-config request. The key is read by the same tenant load as the
 * projects and connections, so it shares their cache: the 60-second TTL, the LRU bound, and every
 * invalidateConfigCache. A host reading it per request therefore costs no storage read of its own,
 * and a host that writes it calls invalidateConfigCache(tenantId) after the write, as every writer
 * here does.
 *
 * The reader answers the stored string, or undefined when the key is unset. Call this at module
 * load, before any request: a tenant loaded before the key was registered lacks it until that
 * load expires or is invalidated. A self-hosted relay registers none.
 */
export function cachedTenantKey(key: string): (env: Env, tenantId: TenantId) => Promise<string | undefined> {
  extraKeys.add(key);
  return async (env, tenantId) => (await loadConfig(env, tenantId)).extra.get(key);
}

async function readFromKV(env: Env, tenantId: TenantId): Promise<Resolved> {
  const projects = new Map<string, ProjectConfig>();
  const connections: Resolved["connections"] = { linear: new Map(), github: new Map(), gitlab: new Map() };
  const extra = new Map<string, string>();
  // A name the operator gave the env LINEAR_TOKEN: a stored `integration:linear` with no token.
  let envName: string | undefined;
  const store = getConfigStore(env, tenantId);
  if (store) {
    const names = await store.list(PREFIX);
    const raws = await Promise.all(names.map((name) => store.get(name)));
    names.forEach((name, i) => {
      const raw = raws[i];
      if (!raw) return;
      try { projects.set(name.slice(PREFIX.length), JSON.parse(raw) as ProjectConfig); } catch { /* skip corrupt */ }
    });
    // One list for every connection of every kind: `integration:<kind>` is the `default` one,
    // `integration:<kind>:<id>` the rest. A key that parses as neither is ignored.
    // KV `list` is eventually consistent, so a key written moments ago can be missing from it. The
    // bare `integration:<kind>` keys are therefore also read by keyed `get` (strongly consistent
    // per location) and merged in, so the `default` connection never depends on the listing.
    const connNames = [...new Set([...(await store.list(INTEGRATION_PREFIX)), ...KINDS.map((k) => `${INTEGRATION_PREFIX}${k}`)])];
    const connRaws = await Promise.all(connNames.map((name) => store.get(name)));
    connNames.forEach((name, i) => {
      const raw = connRaws[i];
      if (!raw) return;
      const parsed = parseConnectionKey(name);
      if (!parsed) return;
      try {
        const rec = JSON.parse(raw) as Partial<ConnectionRecord>;
        if (typeof rec.token !== "string" || !rec.token) {
          // Not a connection by itself. Only the env key below can take its name.
          if (parsed.kind === "linear" && parsed.id === "default" && typeof rec.name === "string" && rec.name) envName = rec.name;
          return;
        }
        connections[parsed.kind].set(parsed.id, {
          token: rec.token,
          ...(typeof rec.name === "string" ? { name: rec.name } : {}),
          ...(typeof rec.addedAt === "number" ? { addedAt: rec.addedAt } : {}),
          ...(typeof rec.viewer === "string" && rec.viewer ? { viewer: rec.viewer } : {}),
          ...(parseOAuth(rec.oauth) ? { oauth: parseOAuth(rec.oauth)! } : {}),
        });
      } catch { /* skip corrupt */ }
    });
    // A host's keys, each by a keyed read, one after another. See cachedTenantKey.
    for (const key of extraKeys) {
      const raw = await store.get(key);
      if (raw !== null) extra.set(key, raw);
    }
  }
  // env.PROJECT_MAP / env.LINEAR_TOKEN are a self-host bootstrap: default tenant only.
  if (tenantId === DEFAULT_TENANT) {
    if (projects.size === 0) for (const [id, p] of Object.entries(env.PROJECT_MAP ?? {})) projects.set(id, p);
    if (!connections.linear.has("default") && env.LINEAR_TOKEN) connections.linear.set("default", { token: env.LINEAR_TOKEN, fromEnv: true, ...(envName ? { name: envName } : {}) });
  }
  return { projects, connections, extra };
}

export async function loadConfig(env: Env, tenantId: TenantId, now = Date.now()): Promise<Resolved> {
  const c = cache.get(tenantId);
  if (c && now - c.at < TTL_MS) {
    // Move to the tail so the eviction below is true LRU. Map iteration is INSERTION order and
    // re-setting an existing key does not reorder it, so without this delete+set the head is the
    // first-inserted tenant -- typically the busiest one, which is the worst possible choice on a
    // hot isolate. Re-inserting `c` unchanged deliberately keeps the original `at`: this refreshes
    // recency, not the TTL.
    cache.delete(tenantId);
    cache.set(tenantId, c);
    return c.data;
  }
  const data = await readFromKV(env, tenantId);
  if (!cache.has(tenantId) && cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(tenantId, { at: now, data });
  return data;
}

/**
 * One project, one keyed read.
 *
 * Not through loadConfig, which resolves the WHOLE tenant: a KV `list`, a `get` per project, and
 * three more, concurrently and uncapped. This runs on /api/gate, on /api/submit and on
 * /api/widget-config, so it is per page view of every customer page carrying the widget, and
 * `maxProjects` can be `Infinity`. Past Cloudflare's subrequest ceiling that path would stop
 * working rather than merely slowing.
 *
 * Its own cache, cleared by the same `invalidateConfigCache` every writer here already calls, so
 * there is one invalidation gesture rather than two to keep in step. That matters more than
 * usual: `origins` is an allow-list, and a cache that outlives an edit to it is a security problem
 * rather than a staleness one.
 *
 * A MISS falls through to the full resolve rather than being cached as absent. Two reasons, and
 * they point the same way: the default tenant's PROJECT_MAP bootstrap only exists in the resolved
 * view, so a keyed read cannot see it; and `projectId` comes from the request body on the
 * multi-tenant ingress, so remembering absences is a way to fill this map with an attacker's
 * strings. The fallback is cheap because the resolve it lands on is itself cached.
 */
const projectCache = new Map<string, { at: number; config: ProjectConfig }>();

export async function getProjectConfig(env: Env, id: string, tenantId: TenantId, now = Date.now()): Promise<ProjectConfig | undefined> {
  const key = `${tenantId}\u0000${id}`;
  const hit = projectCache.get(key);
  if (hit && now - hit.at < TTL_MS) {
    // Move to the tail so the eviction below is true LRU, for the reason given for the tenant
    // cache above: Map iteration is insertion order, so oldest-first drops the
    // first-inserted project, which on a hot isolate is likely the busiest one. Re-inserting `hit`
    // unchanged deliberately keeps its original `at`: this refreshes recency, not the TTL.
    projectCache.delete(key);
    projectCache.set(key, hit);
    return hit.config;
  }

  const store = getConfigStore(env, tenantId);
  const raw = store ? await store.get(`${PREFIX}${id}`) : null;
  if (!raw) return (await loadConfig(env, tenantId, now)).projects.get(id);

  let config: ProjectConfig;
  try { config = JSON.parse(raw) as ProjectConfig; } catch { return undefined; }

  // Bounded like the tenant cache above and for the same reason: the id is
  // attacker-supplied on the multi-tenant path. An evicted entry costs one keyed read.
  if (!projectCache.has(key) && projectCache.size >= CACHE_MAX) {
    const oldest = projectCache.keys().next().value;
    if (oldest !== undefined) projectCache.delete(oldest);
  }
  projectCache.set(key, { at: now, config });
  return config;
}
export async function listProjects(env: Env, tenantId: TenantId): Promise<Map<string, ProjectConfig>> {
  return (await loadConfig(env, tenantId)).projects;
}
/**
 * A reverse index, so asking "is this origin known here?" is one keyed read rather than a read of
 * every project in the tenant.
 *
 * This runs on the submit path, the gate path and every CORS preflight. `listProjects` goes through
 * `loadConfig`, which does a KV `list` plus one `get` per project plus four more -- concurrently
 * and uncapped. `maxProjects` can be `Infinity`, so a large tenant would not merely make that
 * slow: past Cloudflare's subrequest ceiling the unauthenticated path would fail outright, and the
 * amplification would be reachable by anyone who can send a preflight.
 *
 * WHAT A STALE ENTRY COSTS, because that is the trade being made. The index is written beside the
 * project, so it can be missing or outlive it -- a crash between the two writes, or a project
 * saved without an index entry. A false POSITIVE means CORS headers are echoed for an origin no
 * project allows any more. It does NOT admit a submission: `handleSubmit` and `handleGate` re-check
 * `project.origins.includes(origin)` against the project's own record, which is the decision that
 * matters. So the worst case is that an unregistered origin learns it was once registered, which is
 * strictly less than the per-project check already refuses to reveal.
 *
 * A false NEGATIVE would be worse -- a legitimate widget refused CORS -- so a miss falls back to the
 * full scan rather than answering no, which also keeps a project saved without an index entry
 * working before it is saved again.
 */
const ORIGIN_PREFIX = "origin:";

/** Origins are attacker-supplied on the multi-tenant path, so the key is bounded and opaque. */
const originKey = (origin: string) => `${ORIGIN_PREFIX}${origin.slice(0, 255)}`;

export async function originInAnyProject(env: Env, origin: string, tenantId: TenantId): Promise<boolean> {
  const store = getConfigStore(env, tenantId);
  if (store) {
    try {
      if (await store.get(originKey(origin))) return true;
    } catch {
      // A failed index read is not an answer. Fall through to the scan.
    }
  }
  // Miss, or no store: the scan is the answer, so an origin the index lacks is still found.
  for (const p of (await listProjects(env, tenantId)).values()) if (p.origins.includes(origin)) return true;
  return false;
}

/**
 * Index every origin a project allows. Bounded by the same cap the admin API enforces on the list
 * itself (50), so a project cannot write an unbounded number of keys.
 */
async function indexOrigins(env: Env, cfg: ProjectConfig, tenantId: TenantId): Promise<void> {
  const store = getConfigStore(env, tenantId);
  if (!store) return;
  await Promise.all((cfg.origins ?? []).slice(0, 50).map((o) => store.put(originKey(o), "1").catch(() => {})));
}

/**
 * Remove the origins a project no longer allows.
 *
 * Only those NO OTHER project still uses, which is why this reads the remaining set rather than
 * deleting the old project's origins outright: two projects sharing an origin is ordinary, and
 * dropping the index entry for one of them would make the other's widget fail its preflight until
 * the entry was rewritten.
 */
async function unindexOrigins(env: Env, gone: string[], tenantId: TenantId): Promise<void> {
  const store = getConfigStore(env, tenantId);
  if (!store || gone.length === 0) return;
  const stillUsed = new Set<string>();
  for (const p of (await listProjects(env, tenantId)).values()) for (const o of p.origins ?? []) stillUsed.add(o);
  await Promise.all(gone.filter((o) => !stillUsed.has(o)).map((o) => store.delete(originKey(o)).catch(() => {})));
}

export async function writeProject(env: Env, id: string, cfg: ProjectConfig, tenantId: TenantId): Promise<void> {
  // The previous origins, read BEFORE the write, so an edit that removes one can retire its index
  // entry. Without this an origin stays allow-listed for CORS after the operator deletes it.
  const previous = (await getProjectConfig(env, id, tenantId))?.origins ?? [];
  await requireConfigStore(env, tenantId).put(`${PREFIX}${id}`, JSON.stringify(cfg));
  invalidateConfigCache(tenantId);
  // After the invalidation, so unindexOrigins reads the tenant's NEW state when deciding which
  // origins nothing uses any more.
  await indexOrigins(env, cfg, tenantId);
  await unindexOrigins(env, previous.filter((o) => !(cfg.origins ?? []).includes(o)), tenantId);
}
export async function deleteProject(env: Env, id: string, tenantId: TenantId): Promise<void> {
  const previous = (await getProjectConfig(env, id, tenantId))?.origins ?? [];
  await requireConfigStore(env, tenantId).delete(`${PREFIX}${id}`);
  await forgetLastFeedback(env, tenantId, id);
  invalidateConfigCache(tenantId);
  await unindexOrigins(env, previous, tenantId);
}
/**
 * `fromEnv`: the key is the environment's LINEAR_TOKEN itself. `envFallback`: a stored `default`
 * exists AND the environment also sets LINEAR_TOKEN (Import copies it), so deleting the stored key
 * hands the job back to the environment and projects keep filing. `last4` is a pasted key's only:
 * a sign-in's token is replaced every day, so its last four name nothing and are part of a live
 * token.
 */
export interface ConnectionSummary { id: string; kind: "oauth" | "key"; needsReconnect?: true; name?: string; last4?: string; addedAt?: number; viewer?: string; fromEnv?: true; envFallback?: true }

const connKey = (kind: ConnectionKind, id: string) => (id === "default" ? `${INTEGRATION_PREFIX}${kind}` : `${INTEGRATION_PREFIX}${kind}:${id}`);

function newConnectionId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  // Modulo over 256 favors the first few characters slightly. Ids are labels, not secrets, so the
  // bias does not matter.
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

async function writeConnection(env: Env, kind: ConnectionKind, id: string, rec: Omit<ConnectionRecord, "fromEnv">, tenantId: TenantId): Promise<void> {
  await requireConfigStore(env, tenantId).put(connKey(kind, id), JSON.stringify(rec));
  invalidateConfigCache(tenantId);
}

function summarize(env: Env, kind: ConnectionKind, id: string, c: ConnectionRecord, tenantId: TenantId): ConnectionSummary {
  const envToken = tenantId === DEFAULT_TENANT && kind === "linear" ? env.LINEAR_TOKEN : undefined;
  return {
    id,
    kind: c.oauth ? "oauth" : "key",
    ...(c.oauth?.needsReconnect ? { needsReconnect: true as const } : {}),
    ...(c.name ? { name: c.name } : {}),
    ...(c.oauth ? {} : { last4: c.token.slice(-4) }),
    ...(typeof c.addedAt === "number" ? { addedAt: c.addedAt } : {}),
    ...(c.viewer ? { viewer: c.viewer } : {}),
    ...(c.fromEnv ? { fromEnv: true as const } : {}),
    ...(id === "default" && !c.fromEnv && envToken ? { envFallback: true as const } : {}),
  };
}
export async function listConnections(env: Env, kind: ConnectionKind, tenantId: TenantId): Promise<ConnectionSummary[]> {
  const map = (await loadConfig(env, tenantId)).connections[kind];
  const out = [...map.entries()].map(([id, c]) => ({ s: summarize(env, kind, id, c, tenantId), t: c.addedAt ?? 0 }));
  out.sort((a, b) => (a.s.id === "default" ? -1 : b.s.id === "default" ? 1 : a.t - b.t));
  return out.map((x) => x.s);
}
/**
 * One connection's record from a resolved map, or by a keyed read when the map lacks it. `list` is
 * eventually consistent, so a connection added moments ago may be missing from the map; one keyed
 * read (strongly consistent per location) settles it before concluding it was removed. `default`
 * is already read by key in readFromKV, so it needs no fallback.
 */
async function findRecord(env: Env, map: Map<string, ConnectionRecord>, kind: ConnectionKind, id: string, tenantId: TenantId): Promise<ConnectionRecord | undefined> {
  const hit = map.get(id);
  if (hit || id === "default" || !isConnectionId(id)) return hit;
  return readStoredRecord(env, kind, id, tenantId);
}
/** A stored connection record by its key, or undefined when absent, tokenless or corrupt. */
async function readStoredRecord(env: Env, kind: ConnectionKind, id: string, tenantId: TenantId): Promise<ConnectionRecord | undefined> {
  const store = getConfigStore(env, tenantId);
  const raw = store ? await store.get(connKey(kind, id)) : null;
  if (!raw) return undefined;
  try {
    const rec = JSON.parse(raw) as Partial<ConnectionRecord>;
    if (typeof rec.token !== "string" || !rec.token) return undefined;
    const oauth = parseOAuth(rec.oauth);
    return {
      token: rec.token,
      ...(typeof rec.name === "string" ? { name: rec.name } : {}),
      ...(typeof rec.addedAt === "number" ? { addedAt: rec.addedAt } : {}),
      ...(typeof rec.viewer === "string" && rec.viewer ? { viewer: rec.viewer } : {}),
      ...(oauth ? { oauth } : {}),
    };
  } catch { return undefined; }
}
/** One connection's summary, found the way getConnectionToken finds its token. */
export async function getConnection(env: Env, kind: ConnectionKind, id: string, tenantId: TenantId): Promise<ConnectionSummary | undefined> {
  const rec = await findRecord(env, (await loadConfig(env, tenantId)).connections[kind], kind, id, tenantId);
  return rec ? summarize(env, kind, id, rec, tenantId) : undefined;
}
export async function getConnectionToken(env: Env, kind: ConnectionKind, id: string | undefined, tenantId: TenantId): Promise<string | undefined> {
  return (await findRecord(env, (await loadConfig(env, tenantId)).connections[kind], kind, id ?? "default", tenantId))?.token;
}
/**
 * One Linear connection's record, through the cache, the way getConnectionToken finds a token.
 * `getLinearAuthorization` (linear-oauth.ts) reads it to decide whether a refresh is due.
 */
export async function getLinearRecord(env: Env, id: string, tenantId: TenantId): Promise<ConnectionRecord | undefined> {
  return findRecord(env, (await loadConfig(env, tenantId)).connections.linear, "linear", id, tenantId);
}
/**
 * One Linear connection's record by a keyed read, never through the cache: what a refresh
 * re-reads to learn whether another writer already refreshed it. A keyed `get` is strongly
 * consistent per location, unlike `list`. The env LINEAR_TOKEN stands in for an absent `default`,
 * as it does in readFromKV.
 */
export async function readLinearRecordFresh(env: Env, id: string, tenantId: TenantId): Promise<ConnectionRecord | undefined> {
  if (!isConnectionId(id)) return undefined;
  const rec = await readStoredRecord(env, "linear", id, tenantId);
  if (rec) return rec;
  if (id === "default" && tenantId === DEFAULT_TENANT && env.LINEAR_TOKEN) return { token: env.LINEAR_TOKEN, fromEnv: true };
  return undefined;
}

/**
 * Which Linear connections hold a sign-in, so the daily keep-alive finds them without
 * reading every tenant. One key per connection, `linear-oauth:<tenantId>:<connectionId>`, in the
 * DEFAULT tenant's store: on a multi-tenant host that is the unprefixed namespace, so one `list`
 * covers every tenant; on a single-operator relay it is the only store. readFromKV lists
 * `project:` and `integration:` only, so a tenant's own reads never see these keys.
 *
 * Written BEFORE the record and removed AFTER it, so a failure between the two leaves an entry
 * with no connection behind it rather than a connection the keep-alive cannot find. The keep-alive
 * drops such entries; deleting a tenant removes its own (unindexTenantOAuthConnections).
 */
const OAUTH_INDEX_PREFIX = "linear-oauth:";
const oauthIndexKey = (tenantId: TenantId, id: string) => `${OAUTH_INDEX_PREFIX}${tenantId}:${id}`;
export async function indexOAuthConnection(env: Env, tenantId: TenantId, id: string): Promise<void> {
  await requireConfigStore(env, DEFAULT_TENANT).put(oauthIndexKey(tenantId, id), "1");
}
export async function unindexOAuthConnection(env: Env, tenantId: TenantId, id: string): Promise<void> {
  await requireConfigStore(env, DEFAULT_TENANT).delete(oauthIndexKey(tenantId, id));
}
/**
 * Where the last keep-alive run stopped, when it stopped at its budget: the entry
 * (`<tenantId>:<connectionId>`) it processed last, `after`, or null to start at the first. In the
 * DEFAULT store beside the index, under a key listOAuthConnections' `linear-oauth:` scan never
 * returns, and with no `/`, so on a multi-tenant host it reads as no tenant's.
 *
 * Stored as JSON with `lapStartedAt`, when the lap round every entry began. A value that is not a
 * JSON object reads as a cursor at the first entry with no lap time, rather than throwing on every
 * run: that run starts a new lap, and the cursor it saves or clears replaces the value.
 */
const KEEP_ALIVE_CURSOR = "linear-keep-alive:cursor";
export interface KeepAliveCursor { after: string | null; lapStartedAt?: number }
export async function readKeepAliveCursor(env: Env): Promise<KeepAliveCursor | null> {
  const store = getConfigStore(env, DEFAULT_TENANT);
  const raw = store ? await store.get(KEEP_ALIVE_CURSOR) : null;
  if (raw === null) return null;
  let v: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) v = parsed as Record<string, unknown>;
  } catch { /* not JSON: no position and no lap time */ }
  return {
    after: typeof v.after === "string" ? v.after : null,
    ...(typeof v.lapStartedAt === "number" ? { lapStartedAt: v.lapStartedAt } : {}),
  };
}
/** `null` clears it: the next run starts at the first entry, and a new lap. */
export async function writeKeepAliveCursor(env: Env, value: Required<KeepAliveCursor> | null): Promise<void> {
  const store = requireConfigStore(env, DEFAULT_TENANT);
  if (value === null) await store.delete(KEEP_ALIVE_CURSOR);
  else await store.put(KEEP_ALIVE_CURSOR, JSON.stringify({ after: value.after, lapStartedAt: value.lapStartedAt }));
}
/**
 * Every index entry of one tenant, for deleting the tenant: they live in the DEFAULT store, so
 * wiping the tenant's own keys never reaches them. Listed by `linear-oauth:<tenantId>:`, separator
 * included, so a tenant whose id is a prefix of another's takes only its own. Bounded by the
 * tenant's own sign-ins.
 */
export async function unindexTenantOAuthConnections(env: Env, tenantId: TenantId): Promise<void> {
  const store = requireConfigStore(env, DEFAULT_TENANT);
  for (const key of await store.list(oauthIndexKey(tenantId, ""))) await store.delete(key);
}
export async function listOAuthConnections(env: Env): Promise<{ tenantId: TenantId; id: string }[]> {
  const store = getConfigStore(env, DEFAULT_TENANT);
  if (!store) return [];
  const out: { tenantId: TenantId; id: string }[] = [];
  for (const key of await store.list(OAUTH_INDEX_PREFIX)) {
    const rest = key.slice(OAUTH_INDEX_PREFIX.length);
    const cut = rest.lastIndexOf(":");
    const id = rest.slice(cut + 1);
    if (cut <= 0 || !isConnectionId(id)) continue;
    // Minted: the tenant id this relay wrote into its own index key, from a TenantId it was handed.
    out.push({ tenantId: mintTenantId(rest.slice(0, cut)), id });
  }
  return out;
}
/**
 * Which connection holds this person's sign-in in this workspace, as one key in the TENANT's
 * store, `linear-signin:<orgId>:<userId>` -> connection id, so finding it is a keyed read
 * rather than a `list`, which lags. readFromKV lists `project:` and `integration:` only, so the
 * tenant's own reads never see it; deleting a tenant deletes it with every other key it has.
 * The ids are Linear's; each is encoded so neither can carry the separator into the other.
 *
 * Only a hint: findLinearSignIn confirms the record it names before answering it, so a pointer left
 * behind by a removed connection, or by one a reconnect gave to someone else, is never answered.
 */
const SIGNIN_PREFIX = "linear-signin:";
const signInKey = (orgId: string, userId: string) => `${SIGNIN_PREFIX}${encodeURIComponent(orgId)}:${encodeURIComponent(userId)}`;
/** Best effort: without it, findLinearSignIn falls back to the scan. */
export async function rememberLinearSignIn(env: Env, tenantId: TenantId, oauth: Pick<LinearOAuth, "orgId" | "userId">, id: string): Promise<void> {
  try { await requireConfigStore(env, tenantId).put(signInKey(oauth.orgId, oauth.userId), id); } catch { /* the scan still finds it once `list` catches up */ }
}
/**
 * The Linear connection holding a sign-in by this person in this workspace, matched on Linear's
 * ids, never on names. Read from the store, as addConnection reads, not through the cache: first
 * the pointer and the record it names, both by keyed reads; then, when there is no pointer or it
 * no longer names this person's sign-in, the scan, whose non-default ids come from `list`. KV has
 * no compare-and-set, and caches a missing key's answer at the edge, so this alone cannot stop two
 * sign-ins by one person both adding: linear-signin.ts runs them one at a time and passes `hint`,
 * the id it stored this person's sign-in in last, kept outside KV. The hint is confirmed against
 * the record as the pointer is.
 */
export async function findLinearSignIn(env: Env, tenantId: TenantId, orgId: string, userId: string, hint?: string): Promise<string | undefined> {
  const store = getConfigStore(env, tenantId);
  if (store) {
    const holds = async (pointed: unknown): Promise<boolean> => {
      if (!isConnectionId(pointed)) return false;
      const rec = await readStoredRecord(env, "linear", pointed, tenantId);
      return !!rec?.oauth && rec.oauth.orgId === orgId && rec.oauth.userId === userId;
    };
    try {
      if (hint !== undefined && await holds(hint)) return hint;
      const pointed = await store.get(signInKey(orgId, userId));
      if (await holds(pointed)) return pointed!;
    } catch { /* a failed read is not an answer: the scan below decides */ }
  }
  for (const [id, c] of (await readFromKV(env, tenantId)).connections.linear) {
    if (c.oauth && c.oauth.orgId === orgId && c.oauth.userId === userId) return id;
  }
  return undefined;
}
export async function findConnectionByToken(env: Env, kind: ConnectionKind, token: string, tenantId: TenantId): Promise<string | undefined> {
  for (const [id, c] of (await loadConfig(env, tenantId)).connections[kind]) if (c.token === token) return id;
  return undefined;
}
export async function addConnection(env: Env, kind: ConnectionKind, rec: { token: string; name?: string; viewer?: string; notDefault?: true; oauth?: LinearOAuth }, tenantId: TenantId): Promise<ConnectionSummary> {
  // `notDefault`: a key a project brought with it always gets its own id, because `default` is what
  // every project that names no connection files through.
  // Read fresh, not through the cache. `default` is read by a keyed `get`, so whether it is taken
  // is reliable even when `list` has not caught up. Non-default ids come only from `list`, which
  // can lag: that can at worst make a very recent non-default add look absent here, and it can
  // never overwrite an existing connection, because an add to a taken `default` gets a new id.
  const existing = (await readFromKV(env, tenantId)).connections[kind];
  const id = existing.size === 0 && !rec.notDefault ? "default" : newConnectionId();
  const addedAt = Date.now();
  if (rec.oauth) await indexOAuthConnection(env, tenantId, id);
  await writeConnection(env, kind, id, { token: rec.token, addedAt, ...(rec.name ? { name: rec.name } : {}), ...(rec.viewer ? { viewer: rec.viewer } : {}), ...(rec.oauth ? { oauth: rec.oauth } : {}) }, tenantId);
  // After the record, so the pointer never names a connection not yet written.
  if (rec.oauth) await rememberLinearSignIn(env, tenantId, rec.oauth, id);
  return { id, kind: rec.oauth ? "oauth" : "key", ...(rec.oauth?.needsReconnect ? { needsReconnect: true as const } : {}), ...(rec.name ? { name: rec.name } : {}), ...(rec.oauth ? {} : { last4: rec.token.slice(-4) }), addedAt, ...(rec.viewer ? { viewer: rec.viewer } : {}) };
}
export async function updateConnection(env: Env, kind: ConnectionKind, id: string, patch: { token?: string; name?: string; viewer?: string; oauth?: LinearOAuth }, tenantId: TenantId): Promise<boolean> {
  if (!isConnectionId(id)) return false;
  // Fresh, and by key when `list` has not caught up with a connection added moments ago.
  const current = await findRecord(env, (await readFromKV(env, tenantId)).connections[kind], kind, id, tenantId);
  if (!current) return false;
  // A sign-in has no key to replace: a new token without its `oauth` part is Replace key, which
  // does not apply. Refresh and reconnect send both.
  if (current.oauth && patch.token && !patch.oauth) return false;
  if (current.fromEnv && !patch.token) {
    // The env key keeps its token in the environment, so rotating LINEAR_TOKEN still takes effect.
    // A rename stores the name alone, never a copy of the token; clearing it removes that record.
    if (patch.name === undefined) return false;
    const store = requireConfigStore(env, tenantId);
    if (patch.name) await store.put(connKey(kind, id), JSON.stringify({ name: patch.name }));
    else await store.delete(connKey(kind, id));
    invalidateConfigCache(tenantId);
    return true;
  }
  const { fromEnv: _f, ...base } = current;
  const next: Omit<ConnectionRecord, "fromEnv"> = { ...base };
  // A new key restarts the connection's date; a refreshed or reconnected sign-in is the same
  // connection, so it keeps its place in the list.
  if (patch.token) { next.token = patch.token; if (!patch.oauth) next.addedAt = Date.now(); }
  if (patch.oauth) next.oauth = patch.oauth;
  if (patch.name !== undefined) { if (patch.name) next.name = patch.name; else delete next.name; }
  if (patch.viewer !== undefined) { if (patch.viewer) next.viewer = patch.viewer; else delete next.viewer; }
  // Every write of an `oauth` part (a reconnect; a refresh writes through updateLinearSignIn, which
  // does the same) re-indexes, so an entry lost once comes back.
  if (patch.oauth) await indexOAuthConnection(env, tenantId, id);
  await writeConnection(env, kind, id, next, tenantId);
  return true;
}
/**
 * A refresh's write of a sign-in's new pair, or of its needsReconnect mark: the record re-read by
 * its key, never through readFromKV, whose two lists and a read per project and per connection
 * would make one in-process refresh cost dozens of KV operations. A refresh only writes a
 * connection it has just read as a stored sign-in, so the keyed read is the whole answer; false
 * when it is gone. Re-indexes, as updateConnection does for every `oauth` write.
 */
export async function updateLinearSignIn(env: Env, id: string, patch: { token?: string; oauth: LinearOAuth }, tenantId: TenantId): Promise<boolean> {
  if (!isConnectionId(id)) return false;
  const current = await readStoredRecord(env, "linear", id, tenantId);
  if (!current) return false;
  const next: Omit<ConnectionRecord, "fromEnv"> = { ...current, oauth: patch.oauth, ...(patch.token ? { token: patch.token } : {}) };
  await indexOAuthConnection(env, tenantId, id);
  await writeConnection(env, "linear", id, next, tenantId);
  return true;
}
// Idempotent. An env LINEAR_TOKEN is not stored, so it survives removing `default`.
export async function removeConnection(env: Env, kind: ConnectionKind, id: string, tenantId: TenantId): Promise<void> {
  if (!isConnectionId(id)) return;
  await requireConfigStore(env, tenantId).delete(connKey(kind, id));
  invalidateConfigCache(tenantId);
  // Every Linear removal, without first reading whether it held a sign-in: deleting an absent
  // index key is harmless, and a read could miss an `oauth` part written moments ago.
  if (kind === "linear") await unindexOAuthConnection(env, tenantId, id);
}

export async function importEnv(env: Env, tenantId: TenantId): Promise<{ projects: number; token: boolean }> {
  const store = requireConfigStore(env, tenantId);
  let projects = 0;
  for (const [id, p] of Object.entries(env.PROJECT_MAP ?? {})) { await store.put(`${PREFIX}${id}`, JSON.stringify(p)); projects++; }
  let token = false;
  if (env.LINEAR_TOKEN) { await store.put("integration:linear", JSON.stringify({ token: env.LINEAR_TOKEN, addedAt: Date.now() })); token = true; }
  invalidateConfigCache(tenantId);
  return { projects, token };
}
export function hasEnvConfig(env: Env): boolean {
  return Object.keys(env.PROJECT_MAP ?? {}).length > 0 || !!env.LINEAR_TOKEN;
}

/**
 * The keys a tenant's own records name, for removing the tenant's data from a host that serves
 * several.
 *
 * A caller removing a tenant finds keys with `list`, which can miss one written in the last
 * minute. `listed` is what that list returned. Its project and connection names are whole, because
 * the store adds the ones written recently, so the keys those records name can be built from them:
 * each project's site addresses, last-feedback and last-failure times, and each Linear sign-in's
 * pointer. Keys the relay does not write, such as a host's own, are the caller's to add; a key no
 * code names is the caller's to find by listing again.
 *
 * Read straight from the store, not the cache, and a record that cannot be read names nothing
 * rather than failing the deletion: deleting a key that does not exist is harmless.
 */
export async function keysNamedByTenant(env: Env, tenantId: TenantId, listed: readonly string[]): Promise<string[]> {
  const store = requireConfigStore(env, tenantId);
  const out = new Set<string>();
  const read = async (name: string): Promise<Record<string, unknown> | undefined> => {
    try {
      const v: unknown = JSON.parse((await store.get(name)) ?? "null");
      return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
    } catch { return undefined; }
  };
  await Promise.all(listed.map(async (name) => {
    if (name.startsWith(PREFIX)) {
      out.add(feedbackKey(name.slice(PREFIX.length)));
      out.add(failureKey(name.slice(PREFIX.length)));
      const origins = (await read(name))?.origins;
      if (Array.isArray(origins)) for (const o of origins) if (typeof o === "string") out.add(originKey(o));
    } else if (parseConnectionKey(name)?.kind === "linear") {
      const oauth = parseOAuth((await read(name))?.oauth);
      if (oauth) out.add(signInKey(oauth.orgId, oauth.userId));
    }
  }));
  return [...out];
}
