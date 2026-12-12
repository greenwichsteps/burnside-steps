import type { DestinationConfig, Env, ProjectConfig, TagDef } from "./types";
import { readLastFeedback, readLastFailure, forgetLastFailure } from "./last-feedback";
import { bumpSessionGeneration, clearCookie, getCredentials, sessionCookie, setCredentials, signSession, verifyPassword, verifySession } from "./admin-auth";
import { writeProject, deleteProject, listProjects, importEnv, hasEnvConfig, listConnections, getConnection, getConnectionToken, findConnectionByToken, addConnection, updateConnection, removeConnection, isConnectionId, readLinearRecordFresh, type ConnectionKind, type ConnectionSummary, type LinearOAuth } from "./config-store";
import { storeLinearSignInOnce } from "./linear-signin";
import { getLinearCredential, linearOAuthConfig, beginLinearSignIn, readLinearState, clearLinearStateCookie, exchangeLinearCode, revokeLinearToken } from "./linear-oauth";
import { SELF_HOSTED, type ResolveEntitlements } from "./entitlements";
import { DEFAULT_TENANT, getBlobStore } from "./storage";
import { isAllowedGitlabHost } from "./destinations/gitlab";
import { readCappedBody } from "./ingress";
import { isImageType } from "./image-type";
import { fetchLinearTeams } from "./linear-teams";
import { fetchRepos } from "./repo-listing";
import { identify, fallbackName, type Identity } from "./connection-identity";
import { resolveDestination } from "./destinations/resolve";
import type { TenantId } from "./storage/types";

const j = (payload: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json", ...headers } });

function sameOrigin(request: Request): boolean {
  const o = request.headers.get("Origin");
  return o === new URL(request.url).origin;
}
/** Larger than any save the dashboard makes (50 site addresses and 50 tags come to about 20 KB)
 *  and small enough that one request can't fill an isolate shared with other tenants. */
const MAX_ADMIN_BODY = 64 * 1024;
async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const bytes = await readCappedBody(request, MAX_ADMIN_BODY);
    if (!bytes) return {};
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch { return {}; }
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0;
}

/**
 * The shortest ADMIN_SETUP_TOKEN that may claim a panel. 24 characters of the hex
 * `openssl rand -hex 32` produces is ~96 bits, which is not guessable through a 5-per-minute
 * limiter in any span that matters. The docs already tell operators to use a long random string;
 * this is the part that does not depend on them having read it.
 */
const MIN_SETUP_TOKEN = 24;

export async function handleAdmin(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;
  const mutating = method !== "GET" && method !== "HEAD";
  if (mutating && !sameOrigin(request)) return j({ error: "bad origin" }, 403);

  const cred = await getCredentials(env);

  if (pathname === "/admin/api/session" && method === "GET") {
    const authed = cred ? await verifySession(env, request.headers.get("Cookie") || "") : false;
    // `setupReady` is reported only while the panel is UNCLAIMED. The wizard needs it
    // then -- it is how an operator with no token is shown the "set the secret" step rather than a
    // form they cannot fill in -- and that window is the one where the answer is not worth much:
    // `setup: false` already says the panel is claimable. Once claimed, reporting it would announce
    // to anyone that the claim credential is still configured, which is exactly what an attacker
    // wants to know before spending guesses on it.
    // `runtime` rides the same window: the wizard tells a Node operator to edit .env, not
    // to run Wrangler. Absent on Cloudflare, whose instructions are the default.
    return j({ setup: !!cred, authed, ...(cred ? {} : { setupReady: !!env.ADMIN_SETUP_TOKEN, ...(env.RELAY_RUNTIME ? { runtime: env.RELAY_RUNTIME } : {}) }) });
  }
  if (pathname === "/admin/api/setup" && method === "POST") {
    // Throttle setup-token guessing during the one-time provisioning window (same limiter as
    // login) so a low-entropy ADMIN_SETUP_TOKEN can't be brute-forced before setup closes.
    if (env.LOGIN_LIMITER) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "anon";
      if (!(await env.LOGIN_LIMITER.limit({ key: `setup:${ip}` })).success) return j({ error: "rate limited" }, 429);
      // And a bucket across all addresses. Per-IP bounds one attacker and does nothing
      // about a botnet, which is the shape that matters for a credential worth this much. The cost
      // is that a flood can keep a legitimate operator from claiming their own panel for a minute
      // at a time -- acceptable for a one-time window whose honest traffic is a handful of
      // requests, ever, and much cheaper than the panel being claimed by someone else.
      if (!(await env.LOGIN_LIMITER.limit({ key: "setup:global" })).success) return j({ error: "rate limited" }, 429);
    }
    if (cred) return j({ error: "already set up" }, 409);
    const b = await body(request);
    const setupToken = String(b.setupToken ?? "");
    if (!env.ADMIN_SETUP_TOKEN) return j({ error: "setup is disabled: set the ADMIN_SETUP_TOKEN secret" }, 403);
    // A floor on the CONFIGURED token, checked before the comparison so a short one can never
    // claim the panel however it is presented. The password chosen below has a floor; the
    // credential that lets someone set that password needs one too.
    //
    // The error names the requirement rather than hiding behind "invalid setup token". It is the
    // operator's own misconfiguration and they cannot fix what they are not told, and it tells an
    // attacker that this endpoint is shut rather than open.
    if (env.ADMIN_SETUP_TOKEN.length < MIN_SETUP_TOKEN) {
      // A fixed token, so the dashboard can say it; the length travels beside it.
      return j({ error: "setup token too short", min: MIN_SETUP_TOKEN }, 403);
    }
    if (!timingSafeEqual(setupToken, env.ADMIN_SETUP_TOKEN)) return j({ error: "invalid setup token" }, 403);
    const pw = String(b.password ?? "");
    if (pw.length < 8) return j({ error: "password must be ≥8 chars" }, 400);
    await setCredentials(env, pw);
    return j({ ok: true }, 200, { "Set-Cookie": sessionCookie(await signSession(env)) });
  }
  if (pathname === "/admin/api/login" && method === "POST") {
    if (env.LOGIN_LIMITER) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "anon";
      if (!(await env.LOGIN_LIMITER.limit({ key: `login:${ip}` })).success) return j({ error: "rate limited" }, 429);
    }
    const pw = String((await body(request)).password ?? "");
    if (!cred || !(await verifyPassword(pw, cred))) return j({ error: "invalid" }, 401);
    return j({ ok: true }, 200, { "Set-Cookie": sessionCookie(await signSession(env)) });
  }
  if (pathname === "/admin/api/logout" && method === "POST") {
    // Clearing the cookie stops the BROWSER reusing it; bumping the generation stops
    // anyone holding a COPY. Both are needed, and only the second is revocation.
    //
    // This ends every session, not just this one. That is deliberate for a panel behind a single
    // shared credential: "log out" is the only revocation gesture an operator has, and the case
    // that matters is the one where they believe a token has escaped.
    //
    // This route sits above the session gate so a visitor holding a broken cookie can still
    // clear it -- which alone would make ending EVERY session free: a bare POST with the right
    // Origin would sign the operator out, and repeating it would keep them out. So the two halves
    // are split.
    // Expiring the caller's own cookie needs nothing; ending everyone else's needs a live session.
    if (cred && await verifySession(env, request.headers.get("Cookie") || "")) await bumpSessionGeneration(env);
    return j({ ok: true }, 200, { "Set-Cookie": clearCookie() });
  }

  // ----- everything below requires a session -----
  if (!cred || !(await verifySession(env, request.headers.get("Cookie") || ""))) return j({ error: "unauthorized" }, 401);

  // The reachable way to change the password. /admin/api/setup 409s once credentials exist, and
  // re-arming ADMIN_SETUP_TOKEN to reset it would turn a bootstrap secret into a standing
  // panel-takeover credential. Changing the password here rotates the signing key, which ends every
  // outstanding session; the operator doing it gets a fresh cookie so the panel does not appear
  // to break.
  if (pathname === "/admin/api/password" && method === "POST") {
    const pw = String((await body(request)).password ?? "");
    if (pw.length < 8) return j({ error: "password must be ≥8 chars" }, 400);
    await setCredentials(env, pw);
    return j({ ok: true }, 200, { "Set-Cookie": sessionCookie(await signSession(env)) });
  }

  // This panel is the self-hosted relay's own, so its plan is every feature with no cap.
  return handleAdminAuthed(request, env, pathname, method, DEFAULT_TENANT, () => Promise.resolve(SELF_HOSTED));
}

const MODES = new Set(["on", "query", "manual", "key"]);
// The relay validates independently of the widget: it must not trust the widget's own hex
// check across the trust boundary. Strict six-digit hex only, no shorthand/named/rgb()/var().
const ACCENT = /^#[0-9a-fA-F]{6}$/;

function slugify(s: string): string {
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}
// Caps on an operator-authored vocabulary: the name becomes the literal destination label
// and is sent to every visitor, so bound its length; and bound the vocabulary size so the
// picker and widget-config payload stay small. Authenticated endpoint, so this is insurance.
const MAX_TAGS = 50;
const MAX_TAG_NAME = 50;
function parseTags(raw: unknown): TagDef[] {
  if (!Array.isArray(raw)) return [];
  const out: TagDef[] = [];
  const seen = new Set<string>();
  for (const t of raw) {
    if (out.length >= MAX_TAGS) break;
    if (!t || typeof t !== "object") continue;
    const o = t as Record<string, unknown>;
    const name = (typeof o.name === "string" ? o.name.trim() : "").slice(0, MAX_TAG_NAME);
    if (!name) continue;
    const id = slugify(typeof o.id === "string" && o.id ? o.id : name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    // A color is a six-digit hex or nothing: it is served to every visitor of the site, so any
    // other string is dropped rather than stored and sent.
    out.push({ id, name, ...(typeof o.color === "string" && /^#[0-9a-fA-F]{6}$/.test(o.color) ? { color: o.color } : {}) });
  }
  return out;
}

/**
 * A save may name only a connection that exists, or the one the project already had (which may
 * since have been removed: re-saving must not be blocked by that). Found by key as well as by
 * list, so a connection added a moment ago under a lagging KV list counts. Without this, a stale
 * panel naming a removed connection would drop the project's own token and leave it filing nowhere.
 */
async function namesMissingConnection(env: Env, next: ProjectConfig, prev: ProjectConfig | undefined, tenantId: TenantId): Promise<boolean> {
  const nd = next.destination, pd = prev?.destination;
  if (!nd?.connection) return false;
  if (pd && pd.kind === nd.kind && pd.connection === nd.connection) return false;
  return !(await getConnection(env, nd.kind, nd.connection, tenantId));
}

// A GitHub or GitLab project's own token becomes a connection the first time the project is
// saved, so a key lives in one place and several projects can share it.
// A Linear project has no own token, so for it this only carries the connection over (below).
//
// A destination that names a connection holds no token of its own: any token (sent, or stored on
// the previous version) is dropped. Otherwise the token is the one sent, or, when the save leaves it
// blank, the one stored on `prev` -- only when `prev` has the same destination kind, since a token
// for another tracker is no use here. It is reused when a connection already holds it, else added
// under `<name from the lookup> (<project name or id>)`. The connection is written BEFORE the
// project: a failure leaves the project as it was, still filing with its stored token (delivery
// prefers it), and at worst an unused connection behind. A GitLab key is looked up only on an
// allow-listed host the destination names, exactly as `lookup` decides for the connection routes.
async function convertOwnToken(env: Env, next: ProjectConfig, prev: ProjectConfig | undefined, tenantId: TenantId, projectId: string): Promise<void> {
  const nd = next.destination;
  if (!nd) return;
  const pd = prev?.destination;
  if (nd.kind === "linear") {
    // Linear has no own token to convert, but the same carry-over: a save that names no connection
    // keeps the one the project is on (the panel relies on it when it could not list connections).
    if (!nd.connection && pd?.kind === "linear" && pd.connection) nd.connection = pd.connection;
    return;
  }
  if (nd.connection) { delete nd.token; return; }
  const stored = pd && pd.kind === nd.kind && (pd.kind === "github" || pd.kind === "gitlab") ? pd.token : undefined;
  const token = nd.token || stored;
  if (!token) {
    // Nothing to convert and no connection named: the editor does not send back the one the project
    // is on, so keep it, as a blank save keeps the token. Choosing `default` means sending it. A
    // change of tracker carries nothing.
    if (pd && pd.kind === nd.kind && (pd.kind === "github" || pd.kind === "gitlab") && pd.connection) nd.connection = pd.connection;
    return;
  }
  let id = await findConnectionByToken(env, nd.kind, token, tenantId);
  if (id === undefined) {
    const v = await lookup(nd.kind, token, nd.kind === "gitlab" ? nd.host : undefined, env.GITLAB_ALLOWED_HOSTS);
    const base = (v.ok && v.name) || fallbackName(nd.kind, token);
    id = (await addConnection(env, nd.kind, { token, notDefault: true, name: `${base} (${next.name || projectId})`, ...(v.ok && v.viewer ? { viewer: v.viewer } : {}) }, tenantId)).id;
  }
  nd.connection = id;
  delete nd.token;
}

// An origin is exactly scheme://host[:port] — http(s), no path/query/trailing slash. The gate
// compares a browser Origin header for equality, so anything else could never match anyway.
function isValidOrigin(o: string): boolean {
  try { const u = new URL(o); return (u.protocol === "http:" || u.protocol === "https:") && u.origin === o; }
  catch { return false; }
}

/** The whole rule for a stored origin: a valid origin of at most 253 characters. */
export function isAcceptableOrigin(o: string): boolean {
  return o.length <= 253 && isValidOrigin(o);
}

/** A project id: 1 to 40 of a-z, 0-9 and hyphen. The project routes below test it too. */
export const PROJECT_ID_RE = /^[a-z0-9-]{1,40}$/;

// `allowedGitlabHosts` is threaded in rather than read from a module global: this is policy the
// deployment owns, and a validator that reaches for ambient configuration is a
// validator nobody can test against a different policy.
function parseProject(raw: Record<string, unknown>, allowedGitlabHosts: string | undefined): { ok: true; cfg: ProjectConfig; extra: { name?: string; mode: string } } | { ok: false; error: string } {
  const destResult = raw.destination !== undefined ? parseDestination(raw.destination, allowedGitlabHosts) : null;
  if (destResult && !destResult.ok) return { ok: false, error: destResult.error };
  const teamId = raw.teamId;
  if (!destResult && (typeof teamId !== "string" || !teamId)) return { ok: false, error: "teamId required" };
  if (!Array.isArray(raw.origins) || !raw.origins.every((o) => typeof o === "string")) return { ok: false, error: "origins must be a string[]" };
  // Cap count + element length and require each to be a real origin: the stored list is
  // scanned O(projects x origins) on every public request, and unvalidated entries never match.
  if (raw.origins.length > 50) return { ok: false, error: "at most 50 origins" };
  if (!(raw.origins as string[]).every(isAcceptableOrigin)) return { ok: false, error: "each origin must be a valid scheme://host[:port]" };
  const mode = typeof raw.mode === "string" ? raw.mode : "on";
  if (!MODES.has(mode)) return { ok: false, error: "invalid mode" };
  const tags = parseTags(raw.tags);
  if (raw.accessKey !== undefined && raw.accessKey !== "") {
    if (typeof raw.accessKey !== "string" || raw.accessKey.length < 16) return { ok: false, error: "access key must be at least 16 characters" };
  }
  // Key mode with no key would show the widget to nobody: gate.ts refuses every visitor of a
  // project without one.
  if (mode === "key" && (typeof raw.accessKey !== "string" || raw.accessKey === "")) return { ok: false, error: "access key required" };
  if (raw.keyParam !== undefined && raw.keyParam !== "") {
    if (typeof raw.keyParam !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(raw.keyParam)) return { ok: false, error: "invalid key param" };
  }
  let theme: { accent: string } | undefined;
  if (raw.theme !== undefined) {
    const t = raw.theme && typeof raw.theme === "object" ? (raw.theme as Record<string, unknown>) : {};
    const accent = t.accent;
    if (typeof accent !== "string" || !ACCENT.test(accent)) return { ok: false, error: "theme.accent must be a six-digit hex color, e.g. #0a2540" };
    theme = { accent };
  }
  // Two fields the dashboard's form does not edit. Validated when a save sends them; a save that
  // leaves them out keeps what is stored (see the PUT route), or the first dashboard save would
  // silently drop the operator's own redaction list.
  const names: { redactParams?: string[]; labelIds?: string[] } = {};
  for (const key of ["redactParams", "labelIds"] as const) {
    if (raw[key] === undefined) continue;
    const v = raw[key];
    if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === "string" && /^[^\s]{1,64}$/.test(x))) {
      return { ok: false, error: `invalid ${key}` };
    }
    names[key] = v as string[];
  }
  // Every free-text field has a ceiling: the record is cached per isolate and parts of it are
  // served to the site's visitors.
  if (raw.name !== undefined && (typeof raw.name !== "string" || raw.name.length > 100)) return { ok: false, error: "name must be text of at most 100 characters" };
  if (typeof raw.accessKey === "string" && raw.accessKey.length > 256) return { ok: false, error: "access key must be at most 256 characters" };
  for (const v of [teamId, raw.linearProjectId]) if (typeof v === "string" && v.length > 200) return { ok: false, error: "invalid destination" };
  const cfg: ProjectConfig = {
    teamId: typeof teamId === "string" ? teamId : "", origins: raw.origins as string[],
    ...(typeof raw.linearProjectId === "string" ? { linearProjectId: raw.linearProjectId } : {}),
    ...(tags.length ? { tags } : {}),
    ...(typeof raw.accessKey === "string" && raw.accessKey ? { accessKey: raw.accessKey } : {}),
    ...(typeof raw.keyParam === "string" && raw.keyParam ? { keyParam: raw.keyParam } : {}),
    ...(destResult ? { destination: destResult.value } : {}),
    ...(theme ? { theme } : {}),
    ...(raw.requireConsent === true ? { requireConsent: true } : {}),
    ...(raw.hideBadge === true ? { hideBadge: true } : {}),
    ...(names.redactParams?.length ? { redactParams: names.redactParams } : {}),
    ...(names.labelIds?.length ? { labelIds: names.labelIds } : {}),
  };
  return { ok: true, cfg, extra: { name: typeof raw.name === "string" ? raw.name : undefined, mode } };
}

function parseDestination(raw: unknown, allowedGitlabHosts: string | undefined): { ok: true; value: DestinationConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "invalid destination" };
  const d = raw as Record<string, unknown>;
  // Bounded: an id, a project path or a label is never near 200 characters, and no tracker
  // takes fifty labels or assignees on one issue.
  const str = (v: unknown) => (typeof v === "string" && v && v.length <= 200 ? v : undefined);
  const strArr = (v: unknown) => (Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === "string" && x.length <= 100) ? (v as string[]) : undefined);
  for (const k of ["teamId", "projectId", "owner", "repo", "host", "token"]) if (typeof d[k] === "string" && (d[k] as string).length > (k === "token" ? 1024 : 200)) return { ok: false, error: "invalid destination" };
  for (const k of ["labels", "assignees", "labelIds"]) if (d[k] !== undefined && !strArr(d[k])) return { ok: false, error: "invalid destination" };
  // Which connection files for this project; absent means `default`. Checked here, at the
  // point of storage, because delivery builds a storage key from it.
  if (d.connection !== undefined && d.connection !== null && !isConnectionId(d.connection)) return { ok: false, error: "invalid connection" };
  const conn = isConnectionId(d.connection) ? { connection: d.connection } : {};
  if (d.kind === "linear") {
    const teamId = str(d.teamId); if (!teamId) return { ok: false, error: "linear teamId required" };
    return { ok: true, value: { kind: "linear", teamId, ...(str(d.projectId) ? { projectId: str(d.projectId)! } : {}), ...(strArr(d.labelIds) ? { labelIds: strArr(d.labelIds)! } : {}), ...conn } };
  }
  if (d.kind === "github") {
    const owner = str(d.owner)?.trim(), repo = str(d.repo)?.trim();
    if (!owner || !repo) return { ok: false, error: "github owner and repo required" };
    // These are interpolated into the api.github.com path the relay calls WITH the stored
    // PAT, so a stored `x/../../user/repos` re-points which API that token is presented to. Both
    // must start alphanumeric, which is what rejects `.` and `..` outright rather than relying on
    // the encoder alone -- GitHub's own account and repo names are a subset of this.
    const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
    if (!NAME.test(owner) || !NAME.test(repo)) return { ok: false, error: "github owner and repo must be plain names" };
    return { ok: true, value: { kind: "github", owner, repo, ...(strArr(d.labels) ? { labels: strArr(d.labels)! } : {}), ...(strArr(d.assignees) ? { assignees: strArr(d.assignees)! } : {}), ...(str(d.token) ? { token: str(d.token)! } : {}), ...conn } };
  }
  if (d.kind === "gitlab") {
    const projectId = str(d.projectId); if (!projectId) return { ok: false, error: "gitlab projectId required" };
    const host = str(d.host);
    // The same allowlist the destination enforces, applied at the point of storage so an
    // operator finds out while saving rather than when a submission silently fails.
    if (host && !isAllowedGitlabHost(host, allowedGitlabHosts)) {
      return { ok: false, error: "gitlab host is not allow-listed; add it to GITLAB_ALLOWED_HOSTS (gitlab.com needs no configuration)" };
    }
    return { ok: true, value: { kind: "gitlab", projectId, ...(host ? { host } : {}), ...(strArr(d.labels) ? { labels: strArr(d.labels)! } : {}), ...(strArr(d.assignees) ? { assignees: strArr(d.assignees)! } : {}), ...(str(d.token) ? { token: str(d.token)! } : {}), ...conn } };
  }
  return { ok: false, error: "unknown destination kind" };
}

// GET /projects must never echo destination.token (a repo-write PAT the UI treats as write-only):
// replace it with a { hasToken, tokenLast4 } marker so the editor can still show "configured" and
// token preservation stays observable. accessKey is intentionally kept — it is an operator-facing
// gate value the panel renders for embedding and is already public on the operator's page.
function redactProject(p: ProjectConfig): ProjectConfig | Record<string, unknown> {
  const d = p.destination;
  if (d && (d.kind === "github" || d.kind === "gitlab") && d.token) {
    const { token, ...rest } = d;
    return { ...p, destination: { ...rest, hasToken: true, tokenLast4: token.slice(-4) } };
  }
  return p;
}

// Atomically reserve a project-count slot for a NEW project id. Where env.PROJECT_GATE is bound
// (a multi-tenant host), it is a per-tenant Durable Object (single-threaded) that serializes
// concurrent creates, so a project cap can't be raced past the way an eventually-consistent KV
// read-then-write can. Without it (a single-operator relay) fall back to a best-effort count of
// the current list. `seed` is the caller's current project ids. Returns true iff the slot is
// granted.
async function gateReserve(env: Env, tenantId: TenantId, id: string, max: number, seed: string[]): Promise<boolean> {
  if (!env.PROJECT_GATE) return seed.length < max;
  const stub = env.PROJECT_GATE.get(env.PROJECT_GATE.idFromName(tenantId));
  const res = await stub.fetch("https://gate/reserve", { method: "POST", body: JSON.stringify({ id, max, seed }) });
  return ((await res.json()) as { ok: boolean }).ok;
}
async function gateRelease(env: Env, tenantId: TenantId, id: string): Promise<void> {
  if (!env.PROJECT_GATE) return;
  const stub = env.PROJECT_GATE.get(env.PROJECT_GATE.idFromName(tenantId));
  await stub.fetch("https://gate/release", { method: "POST", body: JSON.stringify({ id }) });
}

const KINDS: readonly ConnectionKind[] = ["linear", "github", "gitlab"];
const NAME_MAX = 100;
/** A connection name from a request: trimmed text, `""` to clear it, `null` when it is not one. */
function parseName(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > NAME_MAX ? null : t;
}
/**
 * GitLab keys are looked up only on a host the request names and the allow-list admits,
 * gitlab.com included only when it is named. A key sent with no host may belong to a self-managed
 * GitLab, and presenting it to gitlab.com would hand it to a third party, so it gets no lookup and
 * the connection takes the fallback name.
 */
function lookup(kind: ConnectionKind, token: string, host: unknown, allowed: string | undefined): Promise<Identity> {
  if (kind !== "gitlab") return identify(kind, token);
  if (typeof host !== "string" || !host || !isAllowedGitlabHost(host, allowed)) return Promise.resolve({ ok: false, reason: "network" });
  return identify(kind, token, host);
}

/**
 * Where a Linear sign-in may return to: the Integrations page, a new project, or a
 * project whose id passes the rule every project id does. Nothing else, so the value can never
 * steer the panel off its own screens.
 */
function isReturnScreen(v: unknown): v is string {
  if (v === "integrations" || v === "projects/new") return true;
  return typeof v === "string" && v.startsWith("projects/") && PROJECT_ID_RE.test(v.slice("projects/".length));
}

/**
 * Finish a Linear sign-in: the state cookie must match the state sent, then the code is
 * exchanged with the cookie's verifier, the person and workspace are looked up with the new token,
 * and the connection is added, or, when this person in this workspace already has one, its tokens
 * are replaced in place (that is Reconnect). The tenant is the session's, never the request's.
 *
 * A reconnect is a new sign-in, not a refresh, so it writes directly rather than through the
 * refresh lock; a refresh that started from the old pair sees the new one and stands down.
 */
async function finishLinearSignIn(request: Request, env: Env, tenantId: TenantId): Promise<Response> {
  const cfg = linearOAuthConfig(env);
  if (!cfg) return j({ error: "not configured" }, 404);
  const raw = await body(request);
  const started = readLinearState(request.headers.get("Cookie"), raw.state);
  // A different state leaves the cookie alone: it may belong to a sign-in still going in another tab.
  if (!started) return j({ error: "invalid state" }, 400);
  const spent = { "Set-Cookie": clearLinearStateCookie() };
  const code = typeof raw.code === "string" ? raw.code : "";
  if (!code) return j({ error: "invalid code" }, 400, spent);
  const ret = isReturnScreen(started.ret) ? started.ret : "integrations";
  const ex = await exchangeLinearCode(env, code, started.verifier, cfg.redirectUri);
  if (!ex.ok) return j({ error: "could not connect" }, 502, spent);
  const { accessToken, refreshToken, expiresIn } = ex.tokens;
  const who = await identify("linear", `Bearer ${accessToken}`);
  if (!who.ok || !who.userId || !who.orgId) {
    // Without the ids there is nothing to match a reconnect on, so nothing is stored, and the
    // token just issued is given back.
    await revokeLinearToken(accessToken);
    return j({ error: "could not connect" }, 502, spent);
  }
  const now = Date.now();
  const oauth: LinearOAuth = { refreshToken, accessExpiresAt: now + expiresIn * 1000, refreshIssuedAt: now, userId: who.userId, orgId: who.orgId };
  // A new one with no workspace name is not named from its token's last four, as a pasted key is: a
  // sign-in's token changes every day, and those four belong to a live one. Stored one at a time
  // per person (linear-signin.ts), over the Reconnect's connection, over this person's existing
  // sign-in, or as a new connection.
  let stored: Awaited<ReturnType<typeof storeLinearSignInOnce>>;
  try {
    stored = await storeLinearSignInOnce(env, tenantId, {
      accessToken, oauth, name: who.name || "Linear sign-in",
      ...(who.viewer ? { viewer: who.viewer } : {}), ...(started.reconnect ? { reconnect: started.reconnect } : {}),
    });
  } catch {
    // The sign-in object unreachable, refusing, or a store inside it failing:
    // said as any other failed finish, so the panel offers trying again or pasting a key, and the
    // state is spent. Not revoked, as on the 409 path: the token lapses within a day.
    return j({ error: "could not connect" }, 502, spent);
  }
  if (!stored.ok) return j({ error: stored.error }, 409, spent);
  return j({ connection: stored.connection, return: ret }, 200, spent);
}

/**
 * `call` with a Linear connection's authorization. A sign-in whose answer `refused` says Linear
 * refused the token itself (filing's rule, refusesToken: a 401 or an AUTHENTICATION_ERROR, never a
 * 403) is renewed once (a forced refresh, as filing does) and `call` made once more with the new
 * token; a renewal that fails answers its reason, as a sign-in already in that state does. A pasted
 * key's refusal is its answer.
 */
async function withLinearAuth<T>(env: Env, cid: string, tenantId: TenantId, call: (authorization: string) => Promise<T>, refused: (r: T) => boolean): Promise<{ ok: true; value: T } | { ok: false; reason: "reconnect" | "unavailable" | "missing" }> {
  const cred = await getLinearCredential(env, cid, tenantId);
  if (!cred.ok) return cred;
  const first = await call(cred.authorization);
  if (!cred.renew || !refused(first)) return { ok: true, value: first };
  const out = await cred.renew();
  return out.ok ? { ok: true, value: await call(out.authorization) } : out;
}

/**
 * `entitlements` resolves the tenant's plan: the project cap, and what /admin/api/entitlements
 * reports to the panel. Required, so a host serving tenants on plans cannot leave it out and grant
 * every one of them everything; handleAdmin passes SELF_HOSTED.
 */
export async function handleAdminAuthed(request: Request, env: Env, pathname: string, method: string, tenantId: TenantId, entitlements: ResolveEntitlements): Promise<Response> {
  /**
   * Screenshots, so a data-subject request can actually be answered.
   *
   * A person whose page appears in a screenshot may ask for access to it, or for its deletion, and
   * the operator is the controller for this data -- it is their users' content. These are the
   * operator's tools for finding one person's screenshot and removing it, which is why the
   * endpoints are here rather than in a support inbox.
   *
   * Filtered rather than paged, deliberately: a request is "this project" or "this report", and an
   * unbounded listing over a tenant is a fan-out the request path must not carry.
   * `truncated` says when the cap bit, so a partial answer is never silently complete.
   */
  if (pathname === "/admin/api/shots" && method === "GET") {
    const store = getBlobStore(env, tenantId);
    if (!store) return j({ error: "no screenshot storage configured" }, 404);
    const q = new URL(request.url).searchParams;
    const { shots, truncated } = await store.listShots({
      ...(q.get("project") ? { projectId: q.get("project")! } : {}),
      ...(q.get("submission") ? { submissionId: q.get("submission")! } : {}),
      ...(q.get("limit") ? { limit: Number(q.get("limit")) || undefined } : {}),
    });
    return j({ shots, truncated });
  }

  const shotDelete = /^\/admin\/api\/shots\/([A-Za-z0-9_-]{1,64})$/.exec(pathname);
  /**
   * One screenshot, for the Screenshots list's preview, so the operator sees what they are
   * about to delete. This is served on the panel's own origin, beside the session cookie: an SVG or
   * HTML blob opened here directly would run as a page. So only the types ingress stores a sniffed
   * screenshot as (image-type.ts) are served, and anything else is refused, not relabeled. Private
   * and unstored, since the image is someone's page.
   */
  if (shotDelete && method === "GET") {
    const store = getBlobStore(env, tenantId);
    if (!store) return j({ error: "no screenshot storage configured" }, 404);
    const obj = await store.get(shotDelete[1]!);
    if (!obj) return j({ error: "not found" }, 404);
    if (!isImageType(obj.contentType)) {
      await obj.body.cancel();
      return j({ error: "unsupported screenshot type" }, 415);
    }
    return new Response(obj.body, { headers: { "Content-Type": obj.contentType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  }
  if (shotDelete && method === "DELETE") {
    const store = getBlobStore(env, tenantId);
    if (!store) return j({ error: "no screenshot storage configured" }, 404);
    // Idempotent: a handle that is already gone is a success, because the caller's goal is that it
    // no longer exists. A 404 here would make a retried erasure look like a failure.
    await store.delete(shotDelete[1]!);
    return j({ ok: true });
  }

  // Projects
  if (pathname === "/admin/api/projects") {
    if (method === "GET") {
      const all = [...(await listProjects(env, tenantId)).entries()];
      const ids = all.map(([id]) => id);
      const [last, failed] = await Promise.all([readLastFeedback(env, tenantId, ids), readLastFailure(env, tenantId, ids)]);
      // A refusal only while it is newer than the last report that got through.
      const failing = (id: string) => failed.has(id) && failed.get(id)! > (last.get(id) ?? 0);
      const projects = all.map(([id, p]) => ({ id, ...redactProject(p), ...(last.has(id) ? { lastFeedbackAt: last.get(id) } : {}), ...(failing(id) ? { lastFailureAt: failed.get(id) } : {}) }));
      return j({ projects });
    }
    if (method === "POST") {
      const raw = await body(request);
      const id = String(raw.id ?? "");
      if (!PROJECT_ID_RE.test(id)) return j({ error: "id must be [a-z0-9-]{1,40}" }, 400);
      const parsed = parseProject(raw, env.GITLAB_ALLOWED_HOSTS);
      if (!parsed.ok) return j({ error: parsed.error }, 400);
      const ent = await entitlements();
      const existing = await listProjects(env, tenantId);
      // POST creates; it never overwrites. As an upsert, a new project whose id (filled in from its
      // name) matched an existing one would replace that project's settings while the dashboard
      // said "Project created." Updating is PUT /projects/:id.
      if (existing.has(id)) return j({ error: "project id taken" }, 409);
      if (await namesMissingConnection(env, storeShape(parsed), undefined, tenantId)) return j({ error: "connection not found" }, 400);
      if (!(await gateReserve(env, tenantId, id, ent.maxProjects, [...existing.keys()]))) {
        return j({ error: "project limit reached", max: ent.maxProjects }, 403);
      }
      const next = storeShape(parsed);
      await convertOwnToken(env, next, undefined, tenantId, id);
      await writeProject(env, id, next, tenantId);
      return j({ ok: true, id });
    }
  }
  // The segment is captured loosely and judged by PROJECT_ID_RE, the same rule POST applies, so
  // the two can never disagree. A segment it rejects falls through to the routes below.
  const pm = /^\/admin\/api\/projects\/([^/]+)$/.exec(pathname);
  const id = pm?.[1];
  if (id !== undefined && PROJECT_ID_RE.test(id)) {
    if (method === "PUT") {
      const raw = await body(request);
      const parsed = parseProject(raw, env.GITLAB_ALLOWED_HOSTS);
      if (!parsed.ok) return j({ error: parsed.error }, 400);
      const ent = await entitlements();
      const existing = await listProjects(env, tenantId);
      if (await namesMissingConnection(env, storeShape(parsed), existing.get(id), tenantId)) return j({ error: "connection not found" }, 400);
      if (!existing.has(id) && !(await gateReserve(env, tenantId, id, ent.maxProjects, [...existing.keys()]))) {
        return j({ error: "project limit reached", max: ent.maxProjects }, 403);
      }
      const next = storeShape(parsed);
      // Keep what this save did not mention: the dashboard never sends these two.
      const prior = existing.get(id);
      for (const key of ["redactParams", "labelIds"] as const) {
        if (raw[key] === undefined && prior?.[key]?.length) next[key] = prior[key];
      }
      await convertOwnToken(env, next, existing.get(id), tenantId, id);
      await writeProject(env, id, next, tenantId);
      // A new destination or connection starts with a clean slate: a refusal recorded for
      // the old one isn't news about the new one.
      const where = (p: ProjectConfig | undefined) => JSON.stringify({ d: p?.destination && { ...p.destination, token: undefined }, t: p?.teamId });
      if (where(prior) !== where(next)) await forgetLastFailure(env, tenantId, id);
      return j({ ok: true });
    }
    if (method === "DELETE") { await deleteProject(env, id, tenantId); await gateRelease(env, tenantId, id); return j({ ok: true }); }
  }
  // Integrations: the connections (keys) each tracker holds.
  if (pathname === "/admin/api/integrations" && method === "GET") {
    const projects = await listProjects(env, tenantId);
    const out = {} as Record<ConnectionKind, { connections: (ConnectionSummary & { projects: string[] })[] }>;
    for (const kind of KINDS) {
      // A project that stores its own token uses no connection, so it is listed under none.
      const users = (cid: string) => [...projects].filter(([, p]) => {
        const d = resolveDestination(p);
        return d.kind === kind && (d.connection ?? "default") === cid && !("token" in d && d.token);
      }).map(([pid]) => pid);
      out[kind] = { connections: (await listConnections(env, kind, tenantId)).map((c) => ({ ...c, projects: users(c.id) })) };
    }
    // Whether to offer Connect Linear. Never the client id or secret.
    return j({ ...out, ...(linearOAuthConfig(env) ? { linearOAuth: true as const } : {}) });
  }
  if (pathname === "/admin/api/integrations/linear/oauth/start" && method === "POST") {
    const cfg = linearOAuthConfig(env);
    if (!cfg) return j({ error: "not configured" }, 404);
    const raw = await body(request);
    const ret = raw.return;
    if (!isReturnScreen(ret)) return j({ error: "invalid return" }, 400);
    // `return` is answered as well as kept in the cookie: the panel holds it across the trip to
    // Linear, because the callback (reached from linear.app) is not sent the Strict cookie.
    // `reconnect`, the connection a Reconnect mends, rides in the cookie to finish;
    // anything that is not a connection id is ignored, and the sign-in starts as an ordinary one.
    const { url, cookie } = await beginLinearSignIn(cfg, ret, Date.now(), isConnectionId(raw.reconnect) ? raw.reconnect : undefined);
    return j({ url, return: ret }, 200, { "Set-Cookie": cookie });
  }
  if (pathname === "/admin/api/integrations/linear/oauth/finish" && method === "POST") return finishLinearSignIn(request, env, tenantId);
  const addTo = /^\/admin\/api\/integrations\/(linear|github|gitlab)$/.exec(pathname);
  if (addTo && method === "POST") {
    const kind = addTo[1] as ConnectionKind;
    const raw = await body(request);
    const token = typeof raw.token === "string" ? raw.token : "";
    if (!token) return j({ error: "token required" }, 400);
    const name = parseName(raw.name);
    if (name === null) return j({ error: "name must be text of at most 100 characters" }, 400);
    const v = await lookup(kind, token, raw.host, env.GITLAB_ALLOWED_HOSTS);
    // A key the tracker refuses is refused here, for every tracker, rather than saved and shown as
    // Connected. A key that couldn't be checked (the tracker didn't answer, or a GitLab key with no
    // allow-listed host, which is never sent to gitlab.com on a guess) is saved and said to be
    // unchecked.
    if (!v.ok && v.reason === "auth") return j({ error: "auth failed" }, 400);
    const connection = await addConnection(env, kind, {
      token,
      name: name || (v.ok && v.name) || fallbackName(kind, token),
      ...(v.ok && v.viewer ? { viewer: v.viewer } : {}),
    }, tenantId);
    return j({ connection, ...(!v.ok ? { verified: false as const } : {}) });
  }
  // The id is captured loosely and judged by isConnectionId BEFORE anything is read or written
  // with it, so a segment like `..%2Fx` never reaches a storage key.
  const one = /^\/admin\/api\/integrations\/(linear|github|gitlab)\/([^/]+)(?:\/(test|teams|repos))?$/.exec(pathname);
  if (one) {
    const kind = one[1] as ConnectionKind;
    const cid = one[2]!;
    const sub = one[3];
    const known = (!sub && (method === "PUT" || method === "DELETE")) || ((kind === "github" || kind === "gitlab") && sub === "repos" && method === "GET") || (sub === "test" && method === "POST") || (kind === "linear" && sub === "teams" && method === "GET");
    if (known && !isConnectionId(cid)) return j({ error: "invalid connection" }, 400);
    if (!sub && method === "PUT") {
      const raw = await body(request);
      const token = typeof raw.token === "string" && raw.token ? raw.token : undefined;
      const name = raw.name === undefined ? undefined : parseName(raw.name);
      if (name === null) return j({ error: "name must be text of at most 100 characters" }, 400);
      if (token === undefined && name === undefined) return j({ error: "token or name required" }, 400);
      // A sign-in's token is Linear's to issue. Refused before the lookup, so a key pasted here is
      // never sent to Linear on its behalf.
      if (token && kind === "linear" && (await readLinearRecordFresh(env, cid, tenantId))?.oauth) return j({ error: "a sign-in has no key to replace" }, 400);
      let viewer: string | undefined;
      let unverified = false;
      if (token) {
        const v = await lookup(kind, token, raw.host, env.GITLAB_ALLOWED_HOSTS);
        // As on add: a refused key is refused for every tracker, an unchecked one says so.
        if (!v.ok && v.reason === "auth") return j({ error: "auth failed" }, 400);
        // The old viewer belonged to the old key; a lookup that names nobody clears it.
        viewer = v.ok ? v.viewer ?? "" : "";
        unverified = !v.ok;
      }
      const ok = await updateConnection(env, kind, cid, { ...(token ? { token } : {}), ...(name !== undefined ? { name } : {}), ...(viewer !== undefined ? { viewer } : {}) }, tenantId);
      const connection = ok ? await getConnection(env, kind, cid, tenantId) : undefined;
      if (!connection) return j({ error: "connection not found" }, 404);
      return j({ connection, ...(unverified ? { verified: false as const } : {}) });
    }
    if (!sub && method === "DELETE") {
      // Disconnecting a sign-in gives its token back to Linear first, best effort: a revoke
      // that fails (or a record that cannot be read) still removes the connection.
      if (kind === "linear") {
        try {
          const rec = await readLinearRecordFresh(env, cid, tenantId);
          if (rec?.oauth) await revokeLinearToken(rec.token);
        } catch { /* best effort */ }
      }
      await removeConnection(env, kind, cid, tenantId);
      return j({ ok: true });
    }
    if (kind === "linear" && sub === "test" && method === "POST") {
      // A token in the body is checked directly (without persisting), so the wizard can test
      // before it saves. With no body token, test this connection's stored key.
      const bodyToken = String((await body(request)).token ?? "");
      const run = bodyToken
        ? { ok: true as const, value: await identify("linear", bodyToken) }
        : await withLinearAuth(env, cid, tenantId, (a) => identify("linear", a), (r) => !r.ok && r.reason === "auth" && r.tokenRefused === true);
      if (!run.ok && run.reason === "unavailable") return j({ ok: false, error: "network error" }, 200);
      // A sign-in Linear revoked has no key to copy again: its own message says Reconnect.
      if (!run.ok && run.reason === "reconnect") return j({ ok: false, error: "reconnect required" }, 200);
      if (!run.ok) return j({ ok: false, error: "no token configured" }, 200);
      const v = run.value;
      if (!v.ok) return j({ ok: false, error: v.reason === "auth" ? "auth failed" : "network error" }, 200);
      // Refreshes the viewer only; the connection's name is the operator's.
      if (!bodyToken && v.viewer) await updateConnection(env, "linear", cid, { viewer: v.viewer }, tenantId);
      return j({ ok: true, ...(v.viewer ? { viewer: v.viewer } : {}) });
    }
    if ((kind === "github" || kind === "gitlab") && sub === "test" && method === "POST") {
      // Check again for a GitHub or GitLab key: the stored key, looked up as Connect looks it up.
      // A GitLab key goes only to the host the request names, judged against the allow-list before
      // the key is read; with none it is never sent to gitlab.com on a guess.
      const raw = await body(request);
      if (kind === "gitlab" && (typeof raw.host !== "string" || !raw.host || !isAllowedGitlabHost(raw.host, env.GITLAB_ALLOWED_HOSTS))) return j({ ok: false, error: "gitlab host required" }, 200);
      const token = await getConnectionToken(env, kind, cid, tenantId);
      if (!token) return j({ ok: false, error: "no token configured" }, 200);
      const v = await lookup(kind, token, raw.host, env.GITLAB_ALLOWED_HOSTS);
      if (!v.ok) return j({ ok: false, error: v.reason === "auth" ? "auth failed" : "network error" }, 200);
      return j({ ok: true });
    }
    if (kind === "linear" && sub === "teams" && method === "GET") {
      const run = await withLinearAuth(env, cid, tenantId, fetchLinearTeams, (r) => !r.ok && r.reason === "auth" && r.tokenRefused === true);
      if (!run.ok && run.reason === "unavailable") return j({ error: "network error" }, 502);
      if (!run.ok && run.reason === "reconnect") return j({ error: "reconnect required" }, 502);
      if (!run.ok) return j({ error: "no token configured" }, 400);
      const r = run.value;
      if (r.ok) return j({ teams: r.teams, truncated: r.truncated });
      if (r.reason === "auth") return j({ error: "auth failed" }, 502);
      if (r.reason === "network") return j({ error: "network error" }, 502);
      return j({ error: "linear teams unavailable" }, 502);
    }
    if ((kind === "github" || kind === "gitlab") && sub === "repos" && method === "GET") {
      // `q` and `host` are judged here, before the key is read or sent anywhere: the key goes to
      // `host`, so an unlisted one must never reach fetchRepos.
      const params = new URL(request.url).searchParams;
      const rawQ = params.get("q");
      const q = rawQ === null ? undefined : rawQ.trim();
      if (q !== undefined && (q.length < 2 || q.length > 100)) return j({ error: "invalid search" }, 400);
      const host = kind === "gitlab" ? (params.get("host") ?? "").trim() : "";
      if (host && !isAllowedGitlabHost(host, env.GITLAB_ALLOWED_HOSTS)) return j({ error: "GitLab host is not allow-listed" }, 400);
      const token = await getConnectionToken(env, kind, cid, tenantId);
      if (!token) return j({ error: "no token configured" }, 400);
      const r = await fetchRepos(kind, token, { ...(host ? { host } : {}), ...(q ? { q } : {}) });
      if (r.ok) return j({ repos: r.repos, truncated: r.truncated });
      if (r.reason === "auth") return j({ error: "auth failed" }, 502);
      if (r.reason === "network") return j({ error: "network error" }, 502);
      if (r.reason === "rate") return j({ error: "rate limited" }, 502);
      return j({ error: `${kind} repos unavailable` }, 502);
    }
  }
  if (pathname === "/admin/api/import-env" && method === "POST") {
    const r = await importEnv(env, tenantId);
    return j({ ok: true, ...r });
  }
  if (pathname === "/admin/api/onboarding" && method === "GET") {
    const linear = await listConnections(env, "linear", tenantId);
    const projects = await listProjects(env, tenantId);
    return j({ linearConfigured: linear.length > 0, projectCount: projects.size, importAvailable: hasEnvConfig(env) });
  }
  if (pathname === "/admin/api/entitlements" && method === "GET") {
    return j(await entitlements());
  }
  return j({ error: "not found" }, 404);
}

// `name`/`mode` are widget/UI settings stored alongside the relay ProjectConfig shape.
function storeShape(parsed: { cfg: ProjectConfig; extra: { name?: string; mode: string } }): ProjectConfig {
  return { ...parsed.cfg, ...parsed.extra, mode: parsed.extra.mode as ProjectConfig["mode"] };
}
