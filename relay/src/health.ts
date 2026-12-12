import type { Env } from "./types";
import { getConfigStore, getBlobStore, DEFAULT_TENANT } from "./storage";

/**
 * A readiness answer the caller could not have got from a static file.
 *
 * `run_worker_first` covers only `/api/*`, `/admin/api/*` and `/admin/oauth/*`, so Workers Assets
 * serves the root page without the Worker executing at all, and an uptime check pointed at the
 * root stays green during a total outage of KV, R2 and the Worker itself. This endpoint reports
 * only what it just observed, and names what it observed.
 */
export interface Probe { name: string; run: () => Promise<unknown> }
export interface HealthResult { ok: boolean; checked: string[]; failing: string[] }

// A key nothing writes. A read that returns null still crossed the binding and the network, which
// is the whole question; a key with contents would make the probe depend on someone's data.
const HEALTH_KEY = "__health";

/** A probe that has not answered by now is a failure. Unbounded, the health check is the outage. */
export const PROBE_TIMEOUT_MS = 3_000;

/**
 * The endpoint is unauthenticated and free to call, so without this a flood bills the operator one
 * KV read and one R2 read per request. One probe per isolate per window, whatever the request rate.
 * The cost is up to this much staleness in both directions -- including after recovery.
 */
const THROTTLE_MS = 5_000;

let cached: { at: number; result: HealthResult } | null = null;

/** Test seam: the cache is module state, so a suite that shares an isolate must clear it. */
export function resetHealthCache(): void { cached = null; }

async function failed(run: () => Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("probe timeout")), PROBE_TIMEOUT_MS); }),
    ]);
    return false;
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}

function storeProbes(env: Env): Probe[] {
  const probes: Probe[] = [];
  // Through the storage abstraction rather than env.CONFIG/env.SHOTS directly, so the answer is
  // true for the Node self-host (filesystem-backed stores) and not only for Workers.
  const config = getConfigStore(env, DEFAULT_TENANT);
  if (config) probes.push({ name: "config", run: () => config.get(HEALTH_KEY) });
  const blobs = getBlobStore(env, DEFAULT_TENANT);
  if (blobs) probes.push({ name: "blobs", run: () => blobs.get(HEALTH_KEY) });
  return probes;
}

/** GET or HEAD: uptime monitors often send HEAD, and a 404 or 401 to it reads as an outage. */
export const isHealthCheck = (method: string, path: string): boolean =>
  (method === "GET" || method === "HEAD") && path === "/api/health";

/** HEAD gets GET's status and headers, without the body. */
export const forMethod = (method: string, res: Response): Response =>
  method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;

export async function handleHealth(env: Env, extra: Probe[] = [], now = Date.now()): Promise<Response> {
  if (!cached || now - cached.at >= THROTTLE_MS) {
    const probes = [...storeProbes(env), ...extra];
    const outcomes = await Promise.all(probes.map(async (p) => ({ name: p.name, failed: await failed(p.run) })));
    const failing = outcomes.filter((o) => o.failed).map((o) => o.name);
    // `checked` is the honest half: a deployment with no store bound reports ok having verified
    // nothing, and says so, rather than implying a green backend.
    cached = { at: now, result: { ok: failing.length === 0, checked: probes.map((p) => p.name), failing } };
  }
  // Names only. The upstream error text is an internal detail on an unauthenticated endpoint --
  // Cloudflare's KV errors carry namespace ids, which is nobody else's business.
  return new Response(JSON.stringify(cached.result), {
    status: cached.result.ok ? 200 : 503,
    // Nothing may answer this from a cache: the endpoint exists to observe the present.
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
