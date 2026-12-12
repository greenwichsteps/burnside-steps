/**
 * Storing a finished Linear sign-in, one at a time per person.
 *
 * finishLinearSignIn finds this person's existing connection (the pointer, then the scan) and
 * replaces its tokens, or adds a new one. Two finishes for one person reading before either writes
 * both add. Cloudflare KV makes that likelier than it looks: it caches a missing key's answer at the
 * edge, so the pointer a first sign-in read as missing just before writing it can still read as
 * missing on a second sign-in seconds later. So the find-or-add runs one at a time per person, and
 * remembers where it stored the sign-in somewhere that does not depend on KV:
 *
 * - With the LINEAR_REFRESH binding (optional on a Cloudflare deployment): in that
 *   namespace's object named `signin:<tenantId>:<orgId>:<userId>`, which keeps the pointer in its
 *   own storage, strongly consistent. Two finishes, even at the same instant, give one connection.
 * - Without it: one at a time in this process, and a short-lived in-memory pointer set by the add.
 *   Exact on the Node self-host, whose store is consistent. On a Cloudflare self-host without the
 *   binding it covers one isolate only; two isolates can still each add (docs/trackers/linear.mdx).
 */
import type { Env } from "./types";
import type { TenantId } from "./storage/types";
import {
  addConnection, findLinearSignIn, getConnection, readLinearRecordFresh, rememberLinearSignIn, updateConnection,
  isConnectionId, invalidateConfigCache, type ConnectionSummary, type LinearOAuth,
} from "./config-store";

/** A sign-in just issued, ready to store. `reconnect` is the connection a Reconnect started from. */
export interface FinishedSignIn { accessToken: string; oauth: LinearOAuth; name: string; viewer?: string; reconnect?: string }
export type StoredSignIn = { ok: true; connection: ConnectionSummary } | { ok: false; error: "different workspace" };
/** Where this person's sign-in was stored last, kept outside KV. */
export interface SignInPointer { read(): Promise<string | undefined>; write(id: string): Promise<void> }

/**
 * Store `s` in `tenantId`: over the Reconnect's connection, over this person's existing sign-in, or
 * as a new connection. Not serialized by itself: call it through storeLinearSignInOnce, or inside
 * the Durable Object (which does).
 */
export async function storeLinearSignIn(env: Env, tenantId: TenantId, s: FinishedSignIn, pointer: SignInPointer): Promise<StoredSignIn> {
  const { oauth } = s;
  /**
   * Store the new sign-in over connection `id`, keeping the operator's name for it; a fresh `oauth`
   * part clears needsReconnect. Then point this person at it, so the next sign-in finds it by key.
   * Undefined when `id` is gone.
   */
  const replaceIn = async (id: string, patch: { viewer?: string }) => {
    if (!(await updateConnection(env, "linear", id, { token: s.accessToken, oauth, ...patch }, tenantId))) return undefined;
    await rememberLinearSignIn(env, tenantId, oauth, id);
    await pointer.write(id);
    return getConnection(env, "linear", id, tenantId);
  };
  /**
   * A Reconnect started from connection X mends X, whoever signs in: the panel asked for that
   * connection, and the projects filing through it. Only within X's workspace, because its projects
   * name that workspace's teams; a sign-in to another one is refused, with nothing stored. The new
   * person's viewer replaces the old one's, so a sign-in that names nobody clears it. X gone, or a
   * pasted key: a sign-in as if no Reconnect had asked.
   */
  if (s.reconnect) {
    const target = await readLinearRecordFresh(env, s.reconnect, tenantId);
    if (target?.oauth) {
      // Not revoked: nothing is stored and the access token lapses within a day,
      // while a revoke may end this person's whole grant in that workspace, cutting off another
      // sign-in of theirs that works.
      if (target.oauth.orgId !== oauth.orgId) return { ok: false, error: "different workspace" };
      const mended = await replaceIn(s.reconnect, { viewer: s.viewer ?? "" });
      if (mended) return { ok: true, connection: mended };
    }
  }
  let hint: string | undefined;
  try { hint = await pointer.read(); } catch { /* the KV pointer and the scan still decide */ }
  const existing = await findLinearSignIn(env, tenantId, oauth.orgId, oauth.userId, hint);
  const viewer = s.viewer ? { viewer: s.viewer } : {};
  const replaced = existing ? await replaceIn(existing, viewer) : undefined;
  if (replaced) return { ok: true, connection: replaced };
  const added = await addConnection(env, "linear", { token: s.accessToken, name: s.name, ...viewer, oauth }, tenantId);
  await pointer.write(added.id);
  return { ok: true, connection: added };
}

const queues = new Map<string, Promise<unknown>>();
/**
 * `fn` after every earlier `fn` for `key` in this isolate has settled. Unlike singleFlight, a caller
 * that arrives while one runs does not share its answer: each sign-in has its own tokens to store.
 */
export function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

/** Longer than Cloudflare KV caches a missing key's answer by default (60 seconds). */
const RECENT_TTL_MS = 120_000;
/** A bound on the map: only signed-in operators reach it, but it lives as long as the isolate. */
const RECENT_MAX = 1000;
const recent = new Map<string, { id: string; at: number }>();
/** Tests only: forget every in-memory pointer, as a fresh isolate would have none. */
export function __resetSignInPointers(): void { recent.clear(); }
/** The in-memory pointer, for a relay with no LINEAR_REFRESH binding. */
function isolatePointer(key: string): SignInPointer {
  return {
    async read() {
      const hit = recent.get(key);
      if (!hit) return undefined;
      if (Date.now() - hit.at > RECENT_TTL_MS) { recent.delete(key); return undefined; }
      return hit.id;
    },
    async write(id) {
      recent.delete(key);
      recent.set(key, { id, at: Date.now() });
      while (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value!);
    },
  };
}

/** The Durable Object's name for one person's sign-ins in one tenant. */
export const signInObjectName = (tenantId: TenantId, oauth: Pick<LinearOAuth, "orgId" | "userId">) => `signin:${tenantId}:${oauth.orgId}:${oauth.userId}`;
/** The request path the LinearRefresh object serves storeLinearSignIn on. */
export const SIGNIN_PATH = "/signin";

function isStored(v: unknown): v is StoredSignIn {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (o.ok === false) return o.error === "different workspace";
  return o.ok === true && !!o.connection && typeof o.connection === "object" && typeof (o.connection as Record<string, unknown>).id === "string";
}

/**
 * Store `s` one at a time per person: through the person's LinearRefresh object when the binding
 * exists, otherwise in this process. Throws when the object cannot be reached or answers nonsense;
 * finishLinearSignIn answers that as `could not connect`.
 */
export async function storeLinearSignInOnce(env: Env, tenantId: TenantId, s: FinishedSignIn): Promise<StoredSignIn> {
  const name = signInObjectName(tenantId, s.oauth);
  if (env.LINEAR_REFRESH) {
    const ns = env.LINEAR_REFRESH;
    try {
      const res = await ns.get(ns.idFromName(name)).fetch(`https://refresh${SIGNIN_PATH}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tenantId, signIn: s }),
      });
      const body: unknown = res.ok ? await res.json() : undefined;
      if (!isStored(body)) throw new Error("linear sign-in not stored");
      return body;
    } finally {
      // The object wrote in its own isolate, clearing only its own config cache.
      // This one may still hold the record as it was (a Reconnect's X marked needsReconnect) for
      // up to a minute, so it is cleared here, whatever the object answered.
      invalidateConfigCache(tenantId);
    }
  }
  return oneAtATime(name, () => storeLinearSignIn(env, tenantId, s, isolatePointer(name)));
}

/** The request body the object receives, checked, or undefined. Nothing here is logged. */
export function readSignInRequest(v: unknown): { tenantId: string; signIn: FinishedSignIn } | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { tenantId, signIn } = v as Record<string, unknown>;
  if (typeof tenantId !== "string" || !tenantId || !signIn || typeof signIn !== "object") return undefined;
  const s = signIn as Record<string, unknown>;
  const o = s.oauth as Record<string, unknown> | undefined;
  if (typeof s.accessToken !== "string" || !s.accessToken || typeof s.name !== "string") return undefined;
  if (s.viewer !== undefined && typeof s.viewer !== "string") return undefined;
  if (s.reconnect !== undefined && !isConnectionId(s.reconnect)) return undefined;
  if (!o || typeof o.refreshToken !== "string" || !o.refreshToken || typeof o.accessExpiresAt !== "number" || typeof o.refreshIssuedAt !== "number") return undefined;
  if (typeof o.userId !== "string" || !o.userId || typeof o.orgId !== "string" || !o.orgId) return undefined;
  const oauth: LinearOAuth = { refreshToken: o.refreshToken, accessExpiresAt: o.accessExpiresAt, refreshIssuedAt: o.refreshIssuedAt, userId: o.userId, orgId: o.orgId };
  return {
    tenantId,
    signIn: { accessToken: s.accessToken, oauth, name: s.name, ...(s.viewer !== undefined ? { viewer: s.viewer } : {}), ...(s.reconnect !== undefined ? { reconnect: s.reconnect } : {}) },
  };
}
