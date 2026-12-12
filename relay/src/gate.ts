import type { Env, ProjectConfig } from "./types";
import { getProjectConfig } from "./config-store";
import { effectiveOrigin, limiterKey, readCappedBody } from "./ingress";
import type { TenantId } from "./storage/types";

// Gate posts are tiny ({ projectId, key }); cap independent of Content-Length.
const MAX_GATE_BODY = 4096;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function handleGate(request: Request, env: Env, origin: string | null, cors: Record<string, string>, tenantId: TenantId): Promise<Response> {
  const j = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors } });

  const raw = await readCappedBody(request, MAX_GATE_BODY);
  if (raw === null) return j({ ok: false, error: "payload too large" }, 413);
  let body: { projectId?: unknown; key?: unknown };
  try { body = JSON.parse(new TextDecoder().decode(raw)) as { projectId?: unknown; key?: unknown }; }
  catch { return j({ ok: false, error: "expected JSON" }, 400); }

  const projectId = typeof body.projectId === "string" ? body.projectId : "";
  if (!projectId) return j({ ok: false, error: "projectId required" }, 400);

  const failClosed = (e: unknown) => { console.error("gate check failed", e); return j({ ok: false }, 200); };

  let project: ProjectConfig | undefined;
  try { project = await getProjectConfig(env, projectId, tenantId); } catch (e) { return failClosed(e); }

  // Same 403 for unknown project and disallowed origin — do not leak project existence.
  // A browser sends no Origin on a same-origin request, so fall back to the relay's own
  // origin. Allowed only when the operator listed it, which keeps this an opt-in. See ingress.ts.
  if (!project || !project.origins.includes(origin ?? effectiveOrigin(request))) return j({ ok: false, error: "forbidden" }, 403);

  if (env.GATE_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") ?? "anon";
    let allowed: boolean;
    try { allowed = (await env.GATE_LIMITER.limit({ key: `${limiterKey("gate", tenantId, projectId)}:${ip}` })).success; } catch (e) { return failClosed(e); }
    if (!allowed) return j({ ok: false }, 429);
  }

  if (!project.accessKey) return j({ ok: false }, 200);

  // `key` is the one value checked: the widget extracts its parameter from the page's query string
  // and sends only that, so the host page's other parameters -- every reset token, magic link and
  // session id on the customer's page -- never leave it. Any other field in the body is ignored.
  const value = typeof body.key === "string" ? body.key : "";
  return j({ ok: value.length > 0 && timingSafeEqual(value, project.accessKey) }, 200);
}
