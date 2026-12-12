/**
 * A Linear sign-in: starting it and handing the callback to the panel, exchanging the code,
 * refreshing the short-lived access token one caller at a time, keeping idle sign-ins alive, and
 * revoking.
 *
 * Linear's access token lives 24 hours and its refresh token 30 days from issue, and every refresh
 * returns a NEW pair and retires the old refresh token. So two refreshes of one connection racing
 * each other is not merely wasteful: the loser presents a refresh token the winner just retired,
 * Linear answers invalid_grant, and the connection is marked for reconnecting for no reason. Every
 * refresh therefore goes through `refreshThroughLock`, and `refreshLinearConnection` re-reads the
 * record first so a caller that waited behind another refresh uses its result instead of calling.
 *
 * Nothing here logs a token, a refresh token, a code, a verifier or the client secret.
 */
import type { Env } from "./types";
import type { TenantId } from "./storage/types";
import { INTERACTIVE_TIMEOUT_MS } from "./timeouts";
import { readCookie, type HostCookieName } from "./cookies";
import {
  getLinearRecord, readLinearRecordFresh, updateLinearSignIn, listOAuthConnections, unindexOAuthConnection, isConnectionId,
  readKeepAliveCursor, writeKeepAliveCursor,
  type ConnectionRecord, type LinearOAuth, type KeepAliveCursor,
} from "./config-store";

const AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const SCOPE = "read,issues:create";
const TOKEN_URL = "https://api.linear.app/oauth/token";
const REVOKE_URL = "https://api.linear.app/oauth/revoke";
/** Refresh when the access token expires within this. */
const REFRESH_MARGIN_MS = 5 * 60_000;
/** The keep-alive refreshes a sign-in whose refresh token is older than this (it lasts 30 days). */
const KEEP_ALIVE_AGE_MS = 20 * 86_400_000;

export type TokenSet = { accessToken: string; refreshToken: string; expiresIn: number };
export type RefreshOutcome = { ok: true; authorization: string } | { ok: false; reason: "reconnect" | "unavailable" | "missing" };
/**
 * A connection's authorization for one piece of work. For a sign-in, `renew` is the one forced
 * refresh to make if Linear refuses it (see renewRefusedSignIn); a pasted key has none, so its
 * refusal is final.
 */
export type LinearCredential = { ok: true; authorization: string; renew?: () => Promise<RefreshOutcome> } | { ok: false; reason: "reconnect" | "unavailable" | "missing" };

const UNAVAILABLE = { ok: false, reason: "unavailable" } as const;

function postForm(url: string, fields: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS),
  });
}

async function readTokenSet(res: Response): Promise<TokenSet | undefined> {
  try {
    const b = (await res.json()) as Record<string, unknown>;
    if (typeof b.access_token !== "string" || !b.access_token) return undefined;
    if (typeof b.refresh_token !== "string" || !b.refresh_token) return undefined;
    if (typeof b.expires_in !== "number" || !(b.expires_in > 0)) return undefined;
    return { accessToken: b.access_token, refreshToken: b.refresh_token, expiresIn: b.expires_in };
  } catch { return undefined; }
}

/** The client credentials, or undefined when this relay has no Linear app configured. */
function client(env: Env): { client_id: string; client_secret: string } | undefined {
  return env.LINEAR_OAUTH_CLIENT_ID && env.LINEAR_OAUTH_CLIENT_SECRET
    ? { client_id: env.LINEAR_OAUTH_CLIENT_ID, client_secret: env.LINEAR_OAUTH_CLIENT_SECRET }
    : undefined;
}

export async function exchangeLinearCode(env: Env, code: string, verifier: string, redirectUri: string): Promise<{ ok: true; tokens: TokenSet } | { ok: false; reason: "denied" | "network" }> {
  const c = client(env);
  if (!c) return { ok: false, reason: "denied" };
  let res: Response;
  try {
    res = await postForm(TOKEN_URL, { grant_type: "authorization_code", code, redirect_uri: redirectUri, ...c, code_verifier: verifier });
  } catch { return { ok: false, reason: "network" }; }
  if (res.status >= 500) return { ok: false, reason: "network" };
  if (!res.ok) return { ok: false, reason: "denied" };
  const tokens = await readTokenSet(res);
  return tokens ? { ok: true, tokens } : { ok: false, reason: "network" };
}

/** Best effort: a token Linear keeps after this still expires on its own. Never throws. */
export async function revokeLinearToken(token: string): Promise<void> {
  try { await postForm(REVOKE_URL, { token }); } catch { /* best effort */ }
}

/**
 * Whether a refresh would change nothing: the access token has more than five minutes left AND the
 * refresh token is young enough that the keep-alive would leave it. One test for both callers, so a
 * caller that waited behind the other's refresh finds the record fresh and makes no call.
 */
function isFresh(o: LinearOAuth, now: number): boolean {
  return o.accessExpiresAt - now > REFRESH_MARGIN_MS && now - o.refreshIssuedAt < KEEP_ALIVE_AGE_MS;
}

function outcomeOf(rec: ConnectionRecord | undefined): RefreshOutcome | undefined {
  if (!rec) return { ok: false, reason: "missing" };
  if (!rec.oauth) return { ok: true, authorization: rec.token };
  if (rec.oauth.needsReconnect) return { ok: false, reason: "reconnect" };
  return undefined;
}

/**
 * Refresh one connection now, unless the record (re-read by key, never from the cache) shows
 * another writer already did. Linear answering `invalid_grant` (a revoked or expired grant) marks
 * the connection `needsReconnect`; anything else that goes wrong is `unavailable` and
 * leaves the record exactly as it was, so a later try can still succeed.
 *
 * Not serialized by itself: call it through `refreshThroughLock`, or inside `singleFlight` (the
 * Durable Object does), because the outbound fetch below lets another caller in.
 *
 * `force` skips the freshness check: Linear refused the stored token although it has time left,
 * which is what revoking the app in Linear does.
 */
export async function refreshLinearConnection(env: Env, tenantId: TenantId, id: string, now = Date.now(), force = false): Promise<RefreshOutcome> {
  try {
    const rec = await readLinearRecordFresh(env, id, tenantId);
    const settled = outcomeOf(rec);
    if (settled) return settled;
    const oauth = rec!.oauth!;
    if (!force && isFresh(oauth, now)) return { ok: true, authorization: `Bearer ${rec!.token}` };
    const c = client(env);
    // No Linear app configured any more: nothing to refresh with, and nothing to mark. Restoring
    // the settings makes the next try work.
    if (!c) return UNAVAILABLE;
    let res: Response;
    try {
      res = await postForm(TOKEN_URL, { grant_type: "refresh_token", refresh_token: oauth.refreshToken, ...c });
    } catch {
      console.error("linear refresh failed: no answer");
      return UNAVAILABLE;
    }
    // Only a revoked or expired grant asks the operator to reconnect. Any other refusal, such as
    // `invalid_client` from a wrong or rotated client secret, is the relay's configuration, not the
    // connection's: marking would make every customer reconnect for a setting the operator can fix.
    if ((res.status === 400 || res.status === 401) && (await errorCode(res)) === "invalid_grant") {
      console.error("linear refresh refused: invalid_grant");
      // A reconnect (a new sign-in, not a refresh, so not behind this lock) may have replaced the
      // pair while Linear answered, and marking would overwrite it.
      const newer = await newerSignIn(env, tenantId, id, oauth);
      if (newer) return newer;
      await updateLinearSignIn(env, id, { oauth: { ...oauth, needsReconnect: true } }, tenantId);
      return { ok: false, reason: "reconnect" };
    }
    if (!res.ok) {
      console.error("linear refresh failed", res.status);
      return UNAVAILABLE;
    }
    const tokens = await readTokenSet(res);
    if (!tokens) {
      console.error("linear refresh failed: unreadable answer");
      return UNAVAILABLE;
    }
    // The same check before writing: storing this pair over a newer sign-in would discard it. The
    // pair just issued is then unused, so give its access token back.
    const newer = await newerSignIn(env, tenantId, id, oauth);
    if (newer) {
      await revokeLinearToken(tokens.accessToken);
      return newer;
    }
    const next: LinearOAuth = { refreshToken: tokens.refreshToken, accessExpiresAt: now + tokens.expiresIn * 1000, refreshIssuedAt: now, userId: oauth.userId, orgId: oauth.orgId };
    // Removed while Linear was answering: the new pair has nowhere to go.
    if (!(await updateLinearSignIn(env, id, { token: tokens.accessToken, oauth: next }, tenantId))) return { ok: false, reason: "missing" };
    return { ok: true, authorization: `Bearer ${tokens.accessToken}` };
  } catch {
    // A storage read or write failed. Retryable: the caller tries again later.
    console.error("linear refresh failed: storage");
    return UNAVAILABLE;
  }
}

/** Linear's OAuth error code from a refusal's JSON body, if it has one. */
async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const b = (await res.json()) as Record<string, unknown>;
    return typeof b.error === "string" ? b.error : undefined;
  } catch { return undefined; }
}

/**
 * The record's outcome when its refresh token is no longer the one this refresh started from,
 * meaning a reconnect stored a newer pair meanwhile; undefined when it is still the same sign-in.
 */
async function newerSignIn(env: Env, tenantId: TenantId, id: string, started: LinearOAuth): Promise<RefreshOutcome | undefined> {
  const latest = await readLinearRecordFresh(env, id, tenantId);
  if (!latest?.oauth || latest.oauth.refreshToken === started.refreshToken) return undefined;
  return outcomeOf(latest) ?? { ok: true, authorization: `Bearer ${latest.token}` };
}

const inFlight = new Map<string, Promise<unknown>>();
/**
 * One pending `fn` per key in this isolate: a caller arriving while it runs gets the same promise.
 * The key is forgotten once it settles, success or failure, so the next caller runs `fn` again.
 */
export function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;
  const p = (async () => fn())().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

function isOutcome(v: unknown): v is RefreshOutcome {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (o.ok === true) return typeof o.authorization === "string" && o.authorization.length > 0;
  return o.ok === false && (o.reason === "reconnect" || o.reason === "unavailable" || o.reason === "missing");
}

/**
 * Refresh through the per-connection lock: the LINEAR_REFRESH Durable Object when bound (one
 * object per tenant + connection, so it holds across isolates), otherwise in-process
 * single-flight (exact on the Node self-host, best effort across Cloudflare isolates).
 *
 * `force` (see refreshLinearConnection) reaches the object as `?force=1`. A forced and an ordinary
 * refresh share one key, so even then one connection has one refresh in flight.
 */
export async function refreshThroughLock(env: Env, tenantId: TenantId, id: string, opts: { force?: boolean } = {}): Promise<RefreshOutcome> {
  const force = opts.force === true;
  if (env.LINEAR_REFRESH) {
    try {
      const ns = env.LINEAR_REFRESH;
      const res = await ns.get(ns.idFromName(`${tenantId}:${id}`)).fetch(`https://refresh/${encodeURIComponent(tenantId)}/${encodeURIComponent(id)}${force ? "?force=1" : ""}`, { method: "POST" });
      if (!res.ok) return UNAVAILABLE;
      const body: unknown = await res.json();
      return isOutcome(body) ? body : UNAVAILABLE;
    } catch { return UNAVAILABLE; }
  }
  return singleFlight(`${tenantId}:${id}`, () => refreshLinearConnection(env, tenantId, id, Date.now(), force));
}

/**
 * The value for Linear's Authorization header: a pasted key goes raw, a sign-in as a bearer token,
 * refreshed first when it expires within five minutes.
 */
export async function getLinearAuthorization(env: Env, id: string | undefined, tenantId: TenantId, now = Date.now()): Promise<RefreshOutcome> {
  return (await authorize(env, id ?? "default", tenantId, now)).auth;
}

async function authorize(env: Env, cid: string, tenantId: TenantId, now: number): Promise<{ auth: RefreshOutcome; signIn: boolean }> {
  const rec = await getLinearRecord(env, cid, tenantId);
  const settled = outcomeOf(rec);
  if (settled) return { auth: settled, signIn: !!rec?.oauth };
  if (rec!.oauth!.accessExpiresAt - now > REFRESH_MARGIN_MS) return { auth: { ok: true, authorization: `Bearer ${rec!.token}` }, signIn: true };
  return { auth: await refreshThroughLock(env, tenantId, cid), signIn: true };
}

/**
 * getLinearAuthorization, plus, for a sign-in, the renewal to make if Linear refuses it: filing and
 * the teams and test routes call `renew` once on a 401 or a GraphQL AUTHENTICATION_ERROR, then try
 * the request once more with what it answers.
 */
export async function getLinearCredential(env: Env, id: string | undefined, tenantId: TenantId, now = Date.now()): Promise<LinearCredential> {
  const cid = id ?? "default";
  const { auth, signIn } = await authorize(env, cid, tenantId, now);
  if (!auth.ok || !signIn) return auth;
  const refused = auth.authorization;
  return { ...auth, renew: () => renewRefusedSignIn(env, tenantId, cid, refused) };
}

/**
 * Linear refused a sign-in's `refused` authorization although the record gives it time left: the
 * person revoked the app in Linear, or Linear retired the token early. One refresh, forced past the
 * freshness check and through the same lock as every refresh; an `invalid_grant` from it marks the
 * connection for reconnecting, as any refresh's does. When the stored token is already a different
 * one (another caller refreshed after the same refusal), that is the answer, with no call.
 */
async function renewRefusedSignIn(env: Env, tenantId: TenantId, id: string, refused: string): Promise<RefreshOutcome> {
  try {
    const latest = await readLinearRecordFresh(env, id, tenantId);
    if (latest?.oauth && !latest.oauth.needsReconnect && `Bearer ${latest.token}` !== refused) return { ok: true, authorization: `Bearer ${latest.token}` };
  } catch { /* the forced refresh reads it again, and answers unavailable if it cannot */ }
  return refreshThroughLock(env, tenantId, id, { force: true });
}

/** The operations one keep-alive run may spend; see keepAliveLinear. */
const KEEP_ALIVE_BUDGET = 800;
/**
 * What one refresh costs the keep-alive's budget when it runs in this invocation (no
 * LINEAR_REFRESH binding), counted from refreshLinearConnection at its most expensive, a success or
 * an invalid_grant: the record's keyed read (1), the call to Linear's token endpoint (1),
 * newerSignIn's keyed read (1), and updateLinearSignIn's keyed read, index write and record write
 * (3), whose record write also reads and writes the store's record of recent writes (2). Eight.
 * Through the binding it is one call to the object, whose own work is not this invocation's, so it
 * costs one.
 */
export const IN_PROCESS_REFRESH_COST = 8;
/**
 * How long one lap round every sign-in may run before it is an error: of the ten days between the
 * keep-alive's threshold (20) and a refresh token's end (30), under three are left. Seven and a
 * half, not seven: a lap is measured between run start times, which a daily cron puts whole days
 * apart give or take seconds, so a line on a whole day would alert or not on that jitter for a lap
 * whose last run is seven runs after its first. Half a day off it, an 8-run lap never alerts and a
 * 9-run lap always does.
 */
const KEEP_ALIVE_LAP_ALERT_MS = 7.5 * 86_400_000;
export type KeepAliveCounts = { refreshed: number; reconnect: number; failed: number; stoppedEarly: boolean; lapMs: number };
/**
 * Whether the lap this run worked on has run more than seven and a half days. Past the budget the
 * keep-alive stops every day, which is routine; a lap this long means it cannot get round every
 * sign-in before the idle ones expire.
 */
export const keepAliveLapTooLong = (r: KeepAliveCounts): boolean => r.lapMs > KEEP_ALIVE_LAP_ALERT_MS;
/** What the relay's cron and the Node timer log then: a fixed string, as every keep-alive line is. */
export const KEEP_ALIVE_SLOW_LAP = "linear keep-alive: a lap round every sign-in has run more than 7.5 days, so idle sign-ins may expire before it reaches them";

/**
 * The daily keep-alive: refresh every indexed sign-in whose refresh token is older than 20 days,
 * through the same lock as any refresh, one after another. An index entry whose connection is gone
 * is dropped. A sign-in already marked for reconnecting is left alone: Linear has refused its
 * refresh token once, and only the operator can mend it.
 *
 * Bounded: at around 1,000 sign-ins, one run's record reads and refresh calls (a Durable Object
 * call each through the binding) exhaust a Worker invocation's subrequest and KV-operation budget.
 * Each record read and each index drop costs one of `budget`; a refresh costs one through the
 * LINEAR_REFRESH binding and IN_PROCESS_REFRESH_COST without it, because then its KV reads and
 * writes and its call to Linear are this invocation's own. A run stops before an entry whose next
 * operation it cannot afford, so that entry is read again next time. Entries go in sorted
 * index-key order, starting after the cursor (the last entry the previous run processed, when it
 * stopped early) and wrapping round to the start; a run that gets round them all clears it. The
 * threshold is 20 days and a refresh token lasts 30, so ten days of slack absorb several partial
 * runs. The default budget is calibrated for a deployment with the binding, where a refresh is
 * one object call. The relay's cron passes it unchanged, so without the binding (a Cloudflare
 * self-host) it refreshes about a sixth as many sign-ins a run. The Node timer passes
 * `refreshCost: 1`: Node has no per-invocation limit, and its store is local, so weighting would
 * only slow it.
 *
 * `lapMs` is how long the lap this run worked on has run: since the run that started it, which
 * saves its time with the cursor. A run that gets round clears both, so the next run starts a new
 * lap. See keepAliveLapTooLong.
 */
export async function keepAliveLinear(env: Env, now = Date.now(), opts: { budget?: number; refreshCost?: number } = {}): Promise<KeepAliveCounts> {
  const budget = opts.budget ?? KEEP_ALIVE_BUDGET;
  const counts = { refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: false, lapMs: 0 };
  let entries: { tenantId: TenantId; id: string; key: string }[];
  try {
    entries = (await listOAuthConnections(env)).map((x) => ({ ...x, key: `${x.tenantId}:${x.id}` }));
  } catch { console.error("linear keep-alive: index unreadable"); return counts; }
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  let cursor: KeepAliveCursor | null = null;
  // An unreadable cursor costs only the order: this run starts at the first entry. It saves no
  // cursor either, so the stored one, and the lap clock it carries, is read
  // again next run rather than replaced by a new lap's.
  let cursorUnread = false;
  try { cursor = await readKeepAliveCursor(env); } catch {
    cursorUnread = true;
    console.error("linear keep-alive: cursor unreadable; this run started at the first entry and saved no cursor");
  }
  const resumeAfter = cursor?.after ?? null;
  const after = resumeAfter === null ? 0 : entries.findIndex((x) => x.key > resumeAfter);
  const from = after < 0 ? 0 : after;
  const order = [...entries.slice(from), ...entries.slice(0, from)];
  // The lap clock. A lap ends when the run passes the last entry in sorted order. A cursor past
  // every entry (the last run ended on the last one), or none, or one without a lap time: a new
  // lap starts with this run.
  let lapStartedAt = cursor?.lapStartedAt !== undefined && after >= 0 ? cursor.lapStartedAt : now;
  counts.lapMs = Math.max(0, now - lapStartedAt);
  /** Where `order` wraps round to the first entry, when it does. */
  const wrapAt = from > 0 ? entries.length - from : -1;

  let spent = 0;
  const spend = (cost = 1) => (spent + cost <= budget ? ((spent += cost), true) : false);
  const refreshCost = opts.refreshCost ?? (env.LINEAR_REFRESH ? 1 : IN_PROCESS_REFRESH_COST);
  let last: string | undefined;
  for (const [i, { tenantId, id, key }] of order.entries()) {
    if (!spend()) { counts.stoppedEarly = true; break; }
    // Round to the first entry: the lap `lapMs` measures ends here, and the next starts now.
    if (i === wrapAt) lapStartedAt = now;
    let rec: ConnectionRecord | undefined;
    try { rec = await readLinearRecordFresh(env, id, tenantId); } catch { counts.failed++; last = key; continue; }
    if (!rec?.oauth) {
      if (!spend()) { counts.stoppedEarly = true; break; }
      try { await unindexOAuthConnection(env, tenantId, id); } catch { counts.failed++; }
      last = key;
      continue;
    }
    if (rec.oauth.needsReconnect || now - rec.oauth.refreshIssuedAt < KEEP_ALIVE_AGE_MS) { last = key; continue; }
    if (!spend(refreshCost)) { counts.stoppedEarly = true; break; }
    try {
      const out = await refreshThroughLock(env, tenantId, id);
      if (out.ok) counts.refreshed++;
      else if (out.reason === "reconnect") counts.reconnect++;
      // Gone while it was refreshed: dropped now when the budget allows, else on the next lap.
      else if (out.reason === "missing") { if (spend()) await unindexOAuthConnection(env, tenantId, id); }
      else counts.failed++;
    } catch { counts.failed++; }
    last = key;
  }
  if (cursorUnread) return counts;
  try {
    if (counts.stoppedEarly) await writeKeepAliveCursor(env, { after: last ?? resumeAfter, lapStartedAt });
    else if (cursor !== null) await writeKeepAliveCursor(env, null);
  } catch { console.error("linear keep-alive: cursor not saved"); }
  return counts;
}

/**
 * The Linear app this relay signs in with, or null when it has none. All three settings or
 * nothing: the redirect URI must match the one registered with Linear exactly, so it is read
 * from a setting and never built from the request's Host (proxies and Docker change it). A host
 * that serves the callback at another path passes that URI in the env it hands over. The client
 * secret is not returned: it is read only where the code is exchanged.
 */
export function linearOAuthConfig(env: Env): { clientId: string; redirectUri: string } | null {
  const { LINEAR_OAUTH_CLIENT_ID: clientId, LINEAR_OAUTH_CLIENT_SECRET: secret, LINEAR_OAUTH_REDIRECT_URI: redirectUri } = env;
  return clientId && secret && redirectUri ? { clientId, redirectUri } : null;
}

/**
 * The sign-in's state cookie: the state, the PKCE verifier, when it was issued and the screen to
 * return to, as base64url JSON `{ s, v, t, r }`, plus `c`, the connection a Reconnect started from,
 * when it did (a cookie without it still reads). No server-side store, so nothing
 * to lag or clean up. `__Host-` with Path=/ so only this host can set it and the admin API
 * receives it at whatever path a deployment serves it; SameSite=Strict, so a page on another site
 * cannot make the browser send it to `finish`.
 */
const LINEAR_STATE_COOKIE: HostCookieName = "__Host-bs_linear_oauth";
const STATE_TTL_MS = 10 * 60_000;
/** How far in the future an issue time may be and still count, for clocks that disagree a little. */
const CLOCK_SKEW_MS = 60_000;
const stateCookie = (value: string, maxAge: number) => `${LINEAR_STATE_COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
/** Expires the state cookie: a matched state is spent, whatever happens next. */
export const clearLinearStateCookie = () => stateCookie("", 0);

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Start a sign-in: Linear's authorize URL, and the state cookie to set beside it. `reconnect` is the
 * connection a Reconnect started from, already checked with isConnectionId by the caller.
 */
export async function beginLinearSignIn(cfg: { clientId: string; redirectUri: string }, ret: string, now = Date.now(), reconnect?: string): Promise<{ url: string; cookie: string }> {
  const state = random();
  const verifier = random();
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  // `actor` is not sent: it defaults to `user`, so an issue is filed as the person who connected.
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const value = b64url(new TextEncoder().encode(JSON.stringify({ s: state, v: verifier, t: now, r: ret, ...(reconnect ? { c: reconnect } : {}) })));
  return { url: `${AUTHORIZE_URL}?${params}`, cookie: stateCookie(value, STATE_TTL_MS / 1000) };
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * The verifier and return screen of the sign-in whose state is `sent`, or null when the request
 * carries no state cookie, a different state, or one issued more than ten minutes ago. `reconnect`
 * only when the cookie names a connection id; anything else there is ignored, not refused.
 */
export function readLinearState(cookieHeader: string | null, sent: unknown, now = Date.now()): { verifier: string; ret: string; reconnect?: string } | null {
  const raw = readCookie(cookieHeader, LINEAR_STATE_COOKIE);
  if (!raw || typeof sent !== "string" || !sent) return null;
  let c: Record<string, unknown>;
  try { c = JSON.parse(new TextDecoder().decode(fromB64url(raw))) as Record<string, unknown>; } catch { return null; }
  if (!c || typeof c !== "object") return null;
  const { s, v, t, r } = c;
  if (typeof s !== "string" || !s || typeof v !== "string" || !v || typeof t !== "number" || typeof r !== "string") return null;
  if (!sameString(s, sent)) return null;
  if (now - t > STATE_TTL_MS || t - now > CLOCK_SKEW_MS) return null;
  return { verifier: v, ret: r, ...(isConnectionId(c.c) ? { reconnect: c.c } : {}) };
}

/** Longer than any code or state Linear sends; anything past it is not one. */
const CALLBACK_VALUE_MAX = 2048;
/**
 * Where Linear sends the browser back. It has no session (the admin cookie is SameSite=Strict, so
 * this navigation from linear.app does not carry it, nor the state cookie) and so exchanges
 * nothing: it hands `code` and `state` to the panel at `panelBase` in the URL fragment, which no
 * server logs, and the panel finishes on its own origin. A declined consent screen is `denied`;
 * any other error Linear sends is `failed`, without its text. Never logs the query.
 */
export function handleLinearCallback(request: Request, panelBase: string): Response {
  const q = new URL(request.url).searchParams;
  const fit = (v: string | null) => (v && v.length <= CALLBACK_VALUE_MAX ? v : "");
  const code = fit(q.get("code"));
  const state = fit(q.get("state"));
  const parts = [code ? `linear=${encodeURIComponent(code)}` : `linear-error=${q.get("error") === "access_denied" ? "denied" : "failed"}`];
  if (state) parts.push(`state=${encodeURIComponent(state)}`);
  return new Response(null, { status: 302, headers: { Location: `${panelBase}#${parts.join("&")}`, "Cache-Control": "no-store" } });
}
