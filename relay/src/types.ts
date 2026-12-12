import type { ConfigStore, BlobStore } from "./storage/types";
import type { TenantId } from "./storage/types";

export type TagDef = { id: string; name: string; color?: string };

export type DestinationConfig =
  | { kind: "linear"; teamId: string; projectId?: string; labelIds?: readonly string[]; connection?: string }
  | { kind: "github"; owner: string; repo: string; labels?: readonly string[]; assignees?: readonly string[]; token?: string; connection?: string }
  | { kind: "gitlab"; host?: string; projectId: string; labels?: readonly string[]; assignees?: readonly string[]; token?: string; connection?: string };

export interface ProjectConfig {
  teamId: string;
  linearProjectId?: string;
  labelIds?: string[];
  tags?: TagDef[];
  origins: string[];
  name?: string;
  mode?: "on" | "query" | "manual" | "key";
  accessKey?: string;
  keyParam?: string;
  destination?: DestinationConfig;
  /**
   * Whether the panel emits `data-consent="deferred"` in this project's embed
   * snippet. Read only when BUILDING that snippet: the widget never fetches it, because a setting
   * it had to fetch could not gate the fetch.
   */
  requireConsent?: boolean;
  /**
   * The project asks to hide the "Powered by" badge. Honored only where the entitlements allow it
   * (`Entitlements.removeBranding`), as a self-hosted relay's always do. Stored only when true, so
   * a project that never asked has no key at all.
   */
  hideBadge?: boolean;
  /** Per-project widget accent, served where `Entitlements.theming` allows it. Six-digit hex. */
  theme?: { accent: string };
  /**
   * Extra query/fragment parameter names to redact out of the page URL, on top of the built-in
   * list in redact.ts. For the names only this operator's application uses -- a tenant slug, an
   * internal customer id -- which no shipped denylist could know about.
   */
  redactParams?: string[];
}
export interface ConsoleEntry { level: string; ts: number; text: string }
export interface Pin { xPct: number; yPct: number }
export interface Meta {
  projectId: string;
  title: string;
  description?: string;
  reporterName?: string;
  tags?: string[];
  url: string;
  pin?: Pin;
  viewport: { w: number; h: number; dpr: number };
  consoleLog: ConsoleEntry[];
  /**
   * Generated once per popover by the widget and resent on every attempt, so a retry after a
   * successful-but-unreported file replays the first outcome instead of creating a second issue.
   * Optional: without it, every attempt is filed afresh.
   */
  submissionId?: string;
  /** Text the reporter selected on the page before pressing Comment, at most 2000 characters. */
  quote?: string;
  /** The short-lived ticket /api/ticket issued. */
  nonce?: string;
  /**
   * Font hosts whose faces the widget's capture could not embed, so the screenshot's text
   * re-wrapped away from what the reporter saw. Absent when the capture was faithful or
   * carried no image -- format.ts renders the caveat on presence alone.
   */
  fontHostsSkipped?: string[];
  /** Why the widget took no screenshot; the issue says so in place of "unavailable". */
  captureFailed?: "csp" | "timeout" | "error";
  sdk: string;
}
export interface RateLimiter { limit(o: { key: string }): Promise<{ success: boolean }> }
export interface Env {
  // Optional: on Workers this is a secret, so an operator who never sets one simply has no binding
  // and the type would otherwise be claiming a value that is not there. Every read already guards
  // (config-store.ts), and it is only a default-tenant bootstrap in any case, since
  // destinations are normally configured through the admin panel.
  LINEAR_TOKEN?: string;
  // Optional: no Workers config binds it. The Node self-host supplies it from process.env, see
  // src/node/env.ts.
  PROJECT_MAP?: Record<string, ProjectConfig>;
  SUBMIT_LIMITER?: RateLimiter;
  // The aggregate ceiling that survives an attacker changing IP. Consulted only when handleSubmit's
  // ipScopedLimit is set, as a multi-tenant host sets it: on a single-operator relay
  // SUBMIT_LIMITER is already the unqualified per-project bucket.
  SUBMIT_PROJECT_LIMITER?: RateLimiter;
  // Per-IP pre-parse submit throttle. Bound on both runtimes: node/env.ts injects a
  // MemoryRateLimiter, and wrangler.jsonc declares it under `ratelimits`. Optional only because
  // an embedder may omit it; leaving it unbound silently disables the throttle.
  SUBMIT_IP_LIMITER?: RateLimiter;
  CONFIG?: KVNamespace;
  LOGIN_LIMITER?: RateLimiter;
  ADMIN_SETUP_TOKEN?: string;
  /** Set by node/env.ts alone, so the setup wizard can say where a Node relay's secret goes. */
  RELAY_RUNTIME?: "node";
  GATE_LIMITER?: RateLimiter;
  SHOTS?: R2Bucket;
  // Node self-host injects these; Cloudflare leaves them undefined and uses CONFIG/SHOTS.
  makeConfigStore?: (tenantId: TenantId) => ConfigStore | null;
  makeBlobStore?: (tenantId: TenantId) => BlobStore | null;
  /**
   * Called when a destination refuses or fails to accept a report.
   *
   * Injected rather than imported, like the two factories above, because the relay is the public
   * AGPL core and has no business carrying an alerting stack. A host may supply one that raises an
   * alarm; a deployment that supplies nothing gets a console line.
   *
   * Never awaited in a way that can fail a submission: alerting must not become the reason a report
   * is lost. See the call site.
   */
  onDestinationFailure?: (info: {
    projectId: string;
    tenantId: TenantId;
    /** True when retrying cannot help: a revoked token, a repo that is gone. See outcome.ts. */
    permanent: boolean;
    message: string;
  }) => void | Promise<void>;
  SHOT_SIGNING_KEY?: string;
  /**
   * Signs the short-lived ticket /api/ticket hands out and submit requires. Optional by
   * construction: with no key, /api/ticket issues none and submit requires nothing.
   */
  SUBMIT_NONCE_KEY?: string;
  /**
   * Comma-separated GitLab hosts an operator permits, on top of gitlab.com. The
   * host is fetched with a PRIVATE-TOKEN attached, so this is the list of places that
   * token may go. Absent means gitlab.com only.
   */
  GITLAB_ALLOWED_HOSTS?: string;
  // Per-IP cap on the public screenshot route. Optional like every other limiter:
  // unbound disables the throttle, not the route.
  SHOT_LIMITER?: RateLimiter;
  // Optional per-tenant Durable Object that serializes project-count reservations, so a project
  // cap can't be raced past. A multi-tenant host binds it; a single-operator relay leaves it unset
  // and uses a best-effort count. It answers POSTs to https://gate/reserve ({ id, max, seed },
  // answering { ok }) and https://gate/release ({ id }): see gateReserve in admin-api.ts.
  PROJECT_GATE?: DurableObjectNamespace;
  /**
   * A Linear app, for Connect Linear (a sign-in instead of a pasted key). Offered only when the
   * required ones are set. The redirect URI is the one registered with Linear, never built from a
   * request's Host.
   */
  LINEAR_OAUTH_CLIENT_ID?: string;
  LINEAR_OAUTH_CLIENT_SECRET?: string;
  LINEAR_OAUTH_REDIRECT_URI?: string;
  // Optional per-connection Durable Object that makes a Linear token refresh one at a
  // time across isolates, like PROJECT_GATE above. Unbound, refreshes single-flight in process.
  LINEAR_REFRESH?: DurableObjectNamespace;
}
export interface AdminCredentials { passwordHash: string; salt: string; iterations: number; createdAt: number }
