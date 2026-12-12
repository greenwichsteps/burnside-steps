import type { Env } from "./types";
import { recordLastFeedback, recordLastFailure } from "./last-feedback";
import { parseMeta } from "./validate";
import { getDestination } from "./destinations";
import { getProjectConfig } from "./config-store";
import { getBlobStore, parseShotPath, DEFAULT_TENANT } from "./storage";
import { sniffImageType, SNIFF_BYTES } from "./image-type";
import { MaybeFiledError, isPermanent } from "./destinations/outcome";
import { issueNonce, verifyNonce } from "./submit-nonce";
import { recallSubmission, markPending, recordSubmission, forgetSubmission } from "./idempotency";
import type { ResolveEntitlements } from "./entitlements";
import { verifyShot } from "./shot-sign";
import type { TenantId } from "./storage/types";

const MAX_BODY = 8 * 1024 * 1024;
const MAX_SHOT = 5 * 1024 * 1024;

export function corsHeaders(origin: string | null, allowed: boolean): Record<string, string> {
  if (!origin || !allowed) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

export function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors } });
}

/**
 * The per-project "forbidden", readable by the page that asked, whatever its origin.
 *
 * With CORS headers only for an origin registered to SOME project, the commonest install mistake
 * -- the embed on www.acme.com, the project listing acme.com -- would produce a 403 the browser
 * hides. The widget would see a failed fetch, read it as a lost connection, and tell the visitor
 * "It may already have been filed" with Submit again, when nothing was or ever would be.
 *
 * Echoing on every one of these is no leak: the body is the same constant for an unknown project, a
 * disallowed origin and an unregistered one, and a browser only ever sends its own origin, so a page
 * learns nothing it did not know. (The preflight and the 405/413/429 paths fire before this check,
 * and stay closed to unregistered origins.)
 */
export function forbidden(origin: string | null): Response {
  return json({ ok: false, error: "forbidden" }, 403, origin ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {});
}

// Read the request body with a hard byte cap that does NOT trust Content-Length. A chunked
// transfer-encoding request omits Content-Length, so Number(header ?? "0") === 0 would skip a
// header-based guard and let request.json()/formData() buffer the whole body into isolate
// memory. Returns the buffered bytes, or null once the stream exceeds `max`.
export async function readCappedBody(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const stream = request.body;
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

// Tenant-scoped rate-limit key, default-unprefixed (mirrors storage shotPath/physicalKey):
// self-host keeps `${prefix}:${projectId}`; a real tenant gets `${prefix}:${tenantId}:${projectId}`.
export function limiterKey(prefix: string, tenantId: TenantId, projectId: string): string {
  return tenantId === DEFAULT_TENANT ? `${prefix}:${projectId}` : `${prefix}:${tenantId}:${projectId}`;
}

/**
 * How a deployment serves screenshots. Required rather than defaulted, because the right answer
 * differs per deployment and neither answer is safe to inherit by accident:
 *
 * - `requireSignature`. With SHOT_SIGNING_KEY unset there is nothing to verify, and the
 *   caller-supplied tenant id comes straight out of the path as the R2 prefix. getBlobStore
 *   accepts any tenant id and scopes to that prefix in the same bucket, so on a MULTI-TENANT
 *   deployment an unset secret would serve `/api/shot/<someone-else>/<handle>` to whoever asks.
 *   On a single-tenant self-host there is nobody else in the bucket and the handle is
 *   unguessable, so leaving it optional there is a compatibility choice rather than a hole.
 *
 * - `cacheControl`. `public, max-age=31536000, immutable` on content a retention sweep deletes
 *   would instruct browsers, intermediaries and GitHub's Camo proxy to keep a copy that outlives
 *   the deletion, where nobody running the relay can delete it.
 */
export interface ShotPolicy {
  /** 404 rather than serve when SHOT_SIGNING_KEY is unset. */
  requireSignature: boolean;
  cacheControl: string;
}

export async function handleShot(request: Request, env: Env, policy: ShotPolicy): Promise<Response> {
  const url = new URL(request.url);
  const rest = url.pathname.slice("/api/shot/".length);

  if (env.SHOT_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") ?? "anon";
    if (!(await env.SHOT_LIMITER.limit({ key: `shot:${ip}` })).success) {
      return new Response("rate limited", { status: 429 });
    }
  }

  if (!env.SHOT_SIGNING_KEY) {
    // Same 404 as a missing object, deliberately: a distinct error would tell an unauthenticated
    // caller that this deployment holds screenshots it is refusing to serve.
    if (policy.requireSignature) return new Response("Not found", { status: 404 });
  } else {
    const sig = url.searchParams.get("sig") ?? "";
    if (!sig || !(await verifyShot(env.SHOT_SIGNING_KEY, rest, sig))) return new Response("Not found", { status: 404 });
  }

  const { tenantId, handle } = parseShotPath(rest);
  const store = handle ? getBlobStore(env, tenantId) : null;
  const obj = store ? await store.get(handle) : null;
  if (!obj) return new Response("Not found", { status: 404 });
  // nosniff so an attacker-supplied blob stored as image/jpeg can't be content-sniffed and
  // executed as active content on the trusted relay origin.
  return new Response(obj.body, { headers: { "Content-Type": obj.contentType, "Cache-Control": policy.cacheControl, "X-Content-Type-Options": "nosniff" } });
}

/**
 * The origin to check this request against.
 *
 * Browsers omit `Origin` entirely on a same-origin request, so a gate that required the header to
 * be present would refuse a widget served from the relay's own domain. That is the `pnpm dev` demo,
 * and any self-host serving its app through the relay's own static handler.
 *
 * The fallback is the request's OWN origin, not a blanket pass. A caller that sends no header is
 * therefore treated as coming from the relay, which only helps when the operator has listed the
 * relay's origin on that project. A project allow-listing `https://acme.com` still refuses a
 * header-less caller, so this stays an opt-in through existing configuration rather than a way for
 * any script to collect a submit ticket by sending nothing.
 *
 * The header wins whenever it is present: a cross-origin page cannot reach the relay's own entry.
 */
export function effectiveOrigin(request: Request): string {
  return request.headers.get("Origin") ?? new URL(request.url).origin;
}

/**
 * `entitlements` resolves the tenant's plan, which decides whether the badge may hide and whether
 * the accent is served. Required, like the tenant. It runs on every page view of every page
 * carrying the widget, after the origin check, so a host's resolver must answer from a cache
 * rather than from storage on each call: see `cachedTenantKey` in config-store.ts.
 */
export async function handleWidgetConfig(request: Request, env: Env, tenantId: TenantId, entitlements: ResolveEntitlements): Promise<Response> {
  const origin = effectiveOrigin(request);
  const projectId = new URL(request.url).searchParams.get("project") ?? "";
  const project = await getProjectConfig(env, projectId, tenantId);
  const allowed = !!project && project.origins.includes(origin);
  if (!allowed) return forbidden(origin);
  const ent = await entitlements();
  const theme = ent.theming && project.theme ? { theme: project.theme } : {};
  // Cached: uncached, this response costs a Worker invocation and a config read on every page
  // view of every customer site -- scaling with their traffic rather than their feedback volume.
  //
  // The window is set by `removeBranding` rather than by edits to tags or theme: it is an
  // entitlement that flips once, at a moment the operator is deliberately watching, on a site whose
  // answer their own browser cached moments before. No server-side purge can reach a browser
  // cache, so this directive is the only bound that exists.
  //
  // No stale-while-revalidate: it would serve the stale answer to the first visitor PAST the
  // window while refreshing behind them, so a quiet site's practical tail would be over an hour.
  // A minute costs 5x the invocations of five minutes and keeps almost all of the saving above,
  // and it is short enough to have usually expired before the operator finishes activating.
  //
  // Only the SUCCESS path is cached. A 403 is a statement about this origin and this project at
  // this moment, and caching it would outlive the operator adding the origin.
  //
  // No submit ticket rides here: a ticket in a shared cache would be handed to every visitor
  // behind it, so carrying one would cost `no-store` on every page view of a deployment that signs
  // them. The widget fetches its ticket from /api/ticket as the report goes out.
  //
  // The widget needs `keyParam` to extract the access key from the page's query string and send
  // the gate that one value, rather than the host page's entire query string. The EFFECTIVE name,
  // with the same fallback format.ts strips from a filed URL, so the two cannot disagree.
  //
  // Published here rather than baked into the embed snippet, so changing it never means
  // re-pasting the snippet on every page. The name is not the secret: the operator hands it out
  // in every keyed link they share, and this endpoint is origin-gated anyway.
  //
  // `ent.removeBranding` says the plan MAY hide the badge; the project decides whether it does.
  // Self-hosted is entitled to everything, so without the project half no self-hosted badge would show.
  return json({ removeBranding: ent.removeBranding && project.hideBadge === true, tags: project.tags ?? [], keyParam: project.keyParam || "burnside", ...theme }, 200, {
    ...corsHeaders(origin, true),
    "Cache-Control": "public, max-age=60",
  });
}

/**
 * The submit ticket, on its own uncached endpoint, fetched by the widget when a reporter presses
 * Submit rather than on every page view: one request per REPORT, and it leaves widget-config
 * cacheable on every deployment.
 *
 * Gated like widget-config: the same origin and project check, and a host that rate-limits
 * widget-config limits this route the same way.
 * Answers `{}` when this deployment signs no tickets, so the widget can ask unconditionally.
 */
export async function handleTicket(request: Request, env: Env, tenantId: TenantId): Promise<Response> {
  const origin = effectiveOrigin(request);
  const projectId = new URL(request.url).searchParams.get("project") ?? "";
  const project = await getProjectConfig(env, projectId, tenantId);
  const allowed = !!project && project.origins.includes(origin);
  if (!allowed) return forbidden(origin);
  const nonce = env.SUBMIT_NONCE_KEY ? await issueNonce(env.SUBMIT_NONCE_KEY, tenantId, projectId) : undefined;
  // Never cacheable, by anyone: a shared copy would hand one ticket to every visitor behind it.
  return json(nonce ? { nonce } : {}, 200, { ...corsHeaders(origin, true), "Cache-Control": "private, no-store" });
}

// ipScopedLimit: when true the submit rate-limit bucket is keyed per client IP as well as
// tenant/project (multi-tenant hosting — one visitor can't exhaust a project's bucket or DoS
// its widget). Default false keeps the single-operator relay's global per-project ceiling.
export async function handleSubmit(request: Request, env: Env, origin: string | null, cors: Record<string, string>, tenantId: TenantId, ipScopedLimit = false, acceptScreenshots = true, defer?: (p: Promise<unknown>) => void): Promise<Response> {
  // Cheap per-IP pre-parse throttle: reject a flood before reading/parsing the body. On self-host
  // this is the only per-IP submit limit (SUBMIT_LIMITER below is global-per-project, so one
  // abusive visitor could otherwise 429 everyone); on hosting it layers under ipScopedLimit.
  if (env.SUBMIT_IP_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") ?? "anon";
    if (!(await env.SUBMIT_IP_LIMITER.limit({ key: `submit-ip:${ip}` })).success) return json({ ok: false, error: "rate limited" }, 429, cors);
  }
  // Cheap fast-path: reject an honest oversized Content-Length before reading. The streaming cap
  // below is the real guard — a chunked request omits Content-Length and would skip this.
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY) return json({ ok: false, error: "payload too large" }, 413, cors);
  // Counted through a TransformStream rather than buffered by readCappedBody, so the cap does not
  // trust Content-Length (a chunked request omits it) and the bytes are never buffered by us at
  // all. formData still materializes the parts it parses. Buffering first, then copying into a
  // Response for formData, would hold the body THREE times over: at an 8MB cap that is up to 24MB
  // resident per request, and five or six concurrent large submissions in one colo can exhaust the
  // 128MB isolate -- taking co-resident requests with them.
  let overCap = false;
  let total = 0;
  const counted = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > MAX_BODY) {
        // Flagged as well as errored: the rejection surfaces out of formData() as an opaque parse
        // failure, and "too large" and "not multipart" are different answers to the caller.
        overCap = true;
        controller.error(new Error("body exceeds cap"));
        return;
      }
      controller.enqueue(chunk);
    },
  }));

  let fd: FormData;
  try {
    fd = counted
      ? await new Response(counted, { headers: { "Content-Type": request.headers.get("Content-Type") ?? "" } }).formData()
      : new FormData();
  } catch {
    return overCap
      ? json({ ok: false, error: "payload too large" }, 413, cors)
      : json({ ok: false, error: "expected multipart/form-data" }, 400, cors);
  }

  const rawMeta = fd.get("meta");
  if (typeof rawMeta !== "string") return json({ ok: false, error: "meta part required" }, 400, cors);
  let parsedJson: unknown;
  try { parsedJson = JSON.parse(rawMeta); }
  catch { return json({ ok: false, error: "meta is not valid JSON" }, 400, cors); }

  const result = parseMeta(parsedJson);
  if (!result.ok) return json({ ok: false, error: result.error }, 400, cors);
  const meta = result.value;

  const project = await getProjectConfig(env, meta.projectId, tenantId);
  // Same 403 for unknown project and disallowed origin — don't leak project existence. `cors`
  // was computed by the caller from "origin known to ANY project", not this project's allow-list.
  // Same fallback as widget-config, or the demo passes config and gate and 403s here.
  if (!project || !project.origins.includes(origin ?? effectiveOrigin(request))) {
    return forbidden(origin ?? effectiveOrigin(request));
  }

  // Reaching here, project.origins.includes(origin) is true and `project` is one of the resolved
  // configs, so the caller's `cors` already reflects an allowed origin for this request. Reusing it
  // below cannot leak the per-project allow-list decision, because the same-403 branch above already
  // returned for any disallowed origin.

  const projectKey = limiterKey("submit", tenantId, meta.projectId);
  if (env.SUBMIT_LIMITER) {
    const key = ipScopedLimit ? `${projectKey}:${request.headers.get("CF-Connecting-IP") ?? "anon"}` : projectKey;
    const { success } = await env.SUBMIT_LIMITER.limit({ key });
    if (!success) return json({ ok: false, error: "rate limited" }, 429, cors);
  }

  // `ipScopedLimit` REPLACES the per-project bucket with a per-IP one, so on its own the
  // multi-tenant host would have no aggregate ceiling at all: with public project and tenant ids, a
  // rotating-IP flood would file unbounded issues into the customer's tracker and write up to 5 MB
  // of R2 per submission. With it, every submit limiter keys on the client address, which is the
  // cheapest capability an attacker can buy.
  //
  // So the per-IP bucket is joined by an unqualified per-project one rather than replaced by it.
  // The two answer different questions: how fast may one source submit, and how much may this
  // project cost in total no matter how many sources there are.
  //
  // Only when ipScopedLimit: without it SUBMIT_LIMITER is already keyed on exactly `projectKey`,
  // and consulting the same key twice would just halve the budget.
  if (ipScopedLimit && env.SUBMIT_PROJECT_LIMITER) {
    const { success } = await env.SUBMIT_PROJECT_LIMITER.limit({ key: projectKey });
    if (!success) return json({ ok: false, error: "rate limited" }, 429, cors);
  }

  let screenshot: Blob | null = null;
  // An oversized screenshot does NOT fail the submission: the written report is the part that
  // matters and a 413 here would cost the reporter their whole write-up. But the drop is not
  // silent either -- it is logged for the operator and reported back so the widget can say the
  // screenshot did not attach, rather than showing an unqualified success.
  let shotTooLarge = false;
  // Same degradation when the caller declines screenshots. The relay's own public path always
  // accepts them; a deployment that layers its own storage policy on top passes false and the
  // reason for that decision stays with the caller, not here.
  let shotSkipped = false;
  // Why, when it is the site's storage, beside shotSkipped: the widget then tells the reporter so.
  let shotSkippedReason: "storage" | undefined;
  const shot = fd.get("screenshot");
  if (shot instanceof Blob && shot.size > 0) {
    // Only GitHub's screenshots are stored by the relay (Linear and GitLab keep their own), so a
    // caller's storage policy applies to GitHub projects alone.
    if (!acceptScreenshots && project.destination?.kind === "github") {
      shotSkipped = true;
      shotSkippedReason = "storage";
      console.warn("screenshot not accepted for this tenant; filing without it", { projectId: meta.projectId, tenantId });
    } else if (shot.size > MAX_SHOT) {
      shotTooLarge = true;
      console.warn("screenshot exceeds MAX_SHOT; filing without it", { projectId: meta.projectId, size: shot.size, max: MAX_SHOT });
    } else {
      // The part's own Content-Type is the caller's claim about itself; only the bytes
      // decide. Anything that is not a format we host is dropped down the same degrade-don't-refuse
      // path as a declined screenshot, rather than being stored and served back from the relay's
      // origin -- the origin that also serves /admin and its session cookie -- under a type we
      // invented for it. slice() re-tags the blob with the observed type for storeScreenshot.
      const observed = sniffImageType(new Uint8Array(await shot.slice(0, SNIFF_BYTES).arrayBuffer()));
      if (observed) screenshot = shot.slice(0, shot.size, observed);
      else {
        shotSkipped = true;
        console.warn("screenshot is not a JPEG or PNG; filing without it", { projectId: meta.projectId, declared: shot.type });
      }
    }
  }

  // The ticket /api/ticket issued. Checked here, after the origin gate and before any work:
  // everything below this line costs money, and everything above it is a string comparison.
  //
  // Fails CLOSED, because the two mistakes cost different amounts: a rejected legitimate submit
  // costs one retry, while an accepted flood costs the operator's tracker and R2 storage without
  // bound.
  //
  // Inert with no key configured: a deployment that signs no tickets requires none.
  if (env.SUBMIT_NONCE_KEY) {
    const verdict = await verifyNonce(env.SUBMIT_NONCE_KEY, tenantId, meta.projectId, meta.nonce);
    if (verdict !== "ok") {
      // The verdict is returned so the widget can tell "refetch and try again" from "this will
      // never work". `expired` and `missing` are recoverable, and the widget retries them once,
      // silently.
      //
      // The verdict is a fixed vocabulary, not free text, and carries nothing about the
      // caller. It says which of four things went wrong and no more.
      console.warn("submit rejected: ticket " + verdict, { projectId: meta.projectId });
      return json({ ok: false, error: "invalid submission ticket", ticket: verdict }, 403, cors);
    }
  }

  // A repeat of an attempt we already know the outcome of is answered from the record
  // rather than filed again. Checked here, after validation and the origin gate, so an unknown
  // caller cannot probe the store: reaching this line already required an allow-listed origin and
  // a real project.
  const sid = meta.submissionId;
  if (sid) {
    const seen = await recallSubmission(env, tenantId, sid);
    if (seen) {
      return seen.maybeFiled
        // The first attempt started and never recorded an outcome, or recorded that it could not
        // confirm. Either way filing again risks the duplicate this exists to prevent.
        ? json({ ok: false, error: "upstream failure", maybeFiled: true }, 502, cors)
        : json({ ok: true, issueUrl: seen.issueUrl, replayed: true }, 200, cors);
    }
    await markPending(env, tenantId, sid);
  }

  try {
    const issueUrl = await getDestination(project).submit({ env, project, meta, screenshot, ua: request.headers.get("User-Agent"), relayOrigin: new URL(request.url).origin, tenantId });
    if (sid) await recordSubmission(env, tenantId, sid, { issueUrl });
    // Only here: the replay branch above filed nothing and a failed submit throws past this
    // line. Never awaited when the host gave us a way to defer it, and never able to fail the report.
    const wrote = recordLastFeedback(env, tenantId, meta.projectId);
    if (defer) defer(wrote); else await wrote;
    return json({ ok: true, issueUrl, ...(shotTooLarge ? { shotTooLarge: true } : {}), ...(shotSkipped ? { shotSkipped: true } : {}), ...(shotSkippedReason ? { shotSkippedReason } : {}) }, 200, cors);
  } catch (e) {
    // Name and project, not the error object. The destination messages are status-only, but an
    // error carries a `cause` chain, and a fetch failure's cause names hosts and URLs.
    // The project id is what makes this actionable for the operator; the reporter is not in it.
    console.error("submit failed", { projectId: meta.projectId, error: e instanceof Error ? e.name : "unknown", message: e instanceof Error ? e.message : "" });
    // Same status either way -- the submission did not complete -- but the widget needs to
    // know whether pressing Submit again risks a second issue. See destinations/outcome.ts.
    const maybeFiled = e instanceof MaybeFiledError;
    // Orthogonal to maybeFiled, which is about duplicate risk. This is about whether trying again
    // can ever work.
    const permanent = isPermanent(e);
    // The operator is the only person who can fix a revoked token, and without this the only
    // people who would find out are reporters on somebody else's website. Wrapped so a broken alert
    // channel cannot turn a failed report into a crashed one, and awaited so a Worker does not bin
    // it at the end of the request.
    try {
      await env.onDestinationFailure?.({
        projectId: meta.projectId, tenantId, permanent,
        message: e instanceof Error ? e.message : "unknown",
      });
    } catch (alertErr) {
      console.error("onDestinationFailure threw", { projectId: meta.projectId, error: alertErr instanceof Error ? alertErr.name : "unknown" });
    }
    // A refusal retrying can't fix is the operator's to fix, so the dashboard shows it.
    if (permanent) {
      const wrote = recordLastFailure(env, tenantId, meta.projectId);
      if (defer) defer(wrote); else await wrote;
    }
    if (sid) {
      // A definite refusal created nothing, so the record is cleared and a retry can genuinely
      // succeed. Leaving it would turn a transient upstream 503 into a permanently un-submittable
      // report, which is a worse defect than the duplicate this is preventing.
      if (maybeFiled) await recordSubmission(env, tenantId, sid, { maybeFiled: true });
      else await forgetSubmission(env, tenantId, sid);
    }
    // `permanent` rides alongside `maybeFiled` rather than replacing it: they answer
    // different questions and a 4xx is both definitely-not-filed and definitely-not-retryable.
    return json({ ok: false, error: "upstream failure", ...(maybeFiled ? { maybeFiled: true } : {}), ...(permanent ? { permanent: true } : {}) }, 502, cors);
  }
}
