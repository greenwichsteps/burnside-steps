import type { Env } from "./types";
import { DEFAULT_TENANT } from "./storage";
import { handleAdmin } from "./admin-api";
import { handleLinearCallback, keepAliveLinear, keepAliveLapTooLong, KEEP_ALIVE_SLOW_LAP } from "./linear-oauth";
import { handleGate } from "./gate";
import { originInAnyProject } from "./config-store";
import { corsHeaders, json, handleWidgetConfig, handleTicket, handleSubmit, handleShot } from "./ingress";
import { handleHealth, isHealthCheck, forMethod } from "./health";
import { SELF_HOSTED } from "./entitlements";

/**
 * The optional LINEAR_REFRESH Durable Object's class. wrangler refuses a binding whose class the
 * main module does not export, so this is what lets an operator add it (docs/trackers/linear.mdx).
 * relay/wrangler.jsonc does not bind it.
 */
export { LinearRefresh } from "./linear-refresh-do";

/**
 * The deployment's security headers, on everything this worker builds.
 *
 * relay/public/_headers (written by scripts/copy-assets.mjs) carries these for the assets, and
 * Workers Assets applies that file to ASSET responses only. wrangler.jsonc puts /api/*,
 * /admin/api/* and /admin/oauth/* in run_worker_first, so every response constructed here
 * bypasses it. Without this, /widget.js comes back with the full policy and /api/widget-config
 * with none of it.
 *
 * This covers the NODE self-host as well, which routes API paths through this same fetch and only
 * its assets through serveStatic. One change rather than two that drift apart.
 *
 * Exported so relay/test/worker-headers.spec.ts can assert this policy and the one in
 * copy-assets.mjs are the same string. Two statements of a policy on one origin is two policies,
 * eventually.
 *
 * Additive: a route's own Content-Type, CORS and Cache-Control all survive. Dropping
 * Access-Control-Allow-Origin here would silently stop every embedded widget submitting, with
 * nothing failing on the relay's side -- and the 500 path below sets CORS deliberately, for
 * reasons written out there at length.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

/** Only a 101 is exempt: immutable headers, and it is switching protocols rather than serving. */
function secured(res: Response): Response {
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

export default {
  // Daily cron (wrangler triggers). Keeps Linear sign-ins past the 30-day refresh-token
  // lifetime. Must never throw out of the runtime, and the log line is fixed: an error from the
  // refresh path can carry a token.
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    try {
      // A lap past seven and a half days is the one signal that sign-ins may expire unseen.
      if (keepAliveLapTooLong(await keepAliveLinear(env))) console.error(KEEP_ALIVE_SLOW_LAP);
    } catch { console.error("linear keep-alive failed"); }
  },

  // Invocation logs are deliberately off (they retain request metadata we do not want to hold),
  // so without this an unhandled throw produces Cloudflare's generic error page and leaves no
  // record anywhere of which path failed -- the only evidence of a KV outage being that nobody
  // can use the product.
  //
  // Path and method only. No IP, no headers, no body: the point is to know WHERE it broke, and a
  // log line is not the place to start collecting things about whoever happened to hit it.
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return secured(await route(request, env, ctx));
    } catch (err) {
      const { pathname } = new URL(request.url);
      console.error("unhandled", { path: pathname, method: request.method, err });
      // CORS on the 500, because the widget is cross-origin: without it the browser reports an
      // opaque network error and the reporter is told nothing at all -- not even "try again",
      // since the widget never sees the response.
      //
      // Echoed for whatever Origin asked, UNCONDITIONALLY, which is the opposite of every other
      // response here. Those consult originInAnyProject so an unregistered origin cannot learn
      // whether it is allow-listed. That check reads KV, which on this path is very likely the
      // thing that just failed -- and answering uniformly leaks nothing anyway: a body of
      // {"error":"internal error"} says the same to every caller, so echoing for all of them
      // distinguishes none of them.
      const origin = request.headers.get("Origin");
      return secured(json({ ok: false, error: "internal error" }, 500, corsHeaders(origin, !!origin)));
    }
  },
};

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  // Above everything else and gated by nothing: an uptime check must not need a
  // project, an origin or a credential to ask whether the deployment can reach its own storage.
  if (isHealthCheck(request.method, url.pathname)) return forMethod(request.method, await handleHealth(env));
  if (request.method === "GET" && url.pathname.startsWith("/api/shot/")) {
    // Single-tenant: there is nobody else in the bucket, so an unset SHOT_SIGNING_KEY
    // is a compatibility choice rather than a cross-tenant hole, and requiring it would stop
    // every relay running without one from serving its screenshots. Caching is still bounded and
    // private -- a capability URL has no business in a shared cache, whatever the deployment.
    return handleShot(request, env, { requireSignature: false, cacheControl: "private, max-age=300" });
  }
  // A self-hosted relay's plan is every feature.
  if (request.method === "GET" && url.pathname === "/api/widget-config") return handleWidgetConfig(request, env, DEFAULT_TENANT, () => Promise.resolve(SELF_HOSTED));
  // The submit ticket, fetched when a reporter presses Submit. See handleTicket.
  if (request.method === "GET" && url.pathname === "/api/ticket") return handleTicket(request, env, DEFAULT_TENANT);
  // Where Linear sends the browser back after a sign-in. No session: it only hands the
  // code to the panel in the URL fragment, and the panel finishes through /admin/api/.
  if (request.method === "GET" && url.pathname === "/admin/oauth/linear/callback") return handleLinearCallback(request, "/admin/");
  if (url.pathname.startsWith("/admin/api/")) return handleAdmin(request, env);
  const isGate = url.pathname === "/api/gate";
  if (url.pathname !== "/api/submit" && !isGate) return new Response("Not found", { status: 404 });

  const origin = request.headers.get("Origin");
  // CORS for errors that fire before (or independent of) the per-project origin check:
  // only echo Access-Control-Allow-Origin when the origin is known to SOME project — never for a
  // wholly unregistered origin. Intentionally looser than the per-project check (which decides
  // the 403), so it can't confirm whether an origin is allow-listed for a specific project.
  const cors = corsHeaders(origin, !!origin && (await originInAnyProject(env, origin, DEFAULT_TENANT)));

  if (request.method === "OPTIONS") {
    const allowed = !!origin && (await originInAnyProject(env, origin, DEFAULT_TENANT));
    return new Response(null, { status: allowed ? 204 : 403, headers: corsHeaders(origin, allowed) });
  }
  if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405, cors);

  if (isGate) {
    const gateLen = Number(request.headers.get("Content-Length") ?? "0");
    if (gateLen > 4096) return json({ ok: false }, 413, cors);
    return handleGate(request, env, origin, cors, DEFAULT_TENANT);
  }
  return handleSubmit(request, env, origin, cors, DEFAULT_TENANT, false, true, ctx.waitUntil.bind(ctx));
}
