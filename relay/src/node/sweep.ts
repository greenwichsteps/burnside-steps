import type { Env } from "../types";
import { getBlobStore, DEFAULT_TENANT } from "../storage";

const DAY_MS = 86_400_000;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

// Self-host TTL for the single default-tenant filesystem store. Deletes blobs
// older than `days` and returns the count.
export async function sweepFsOnce(env: Env, days: number, nowMs: number): Promise<number> {
  const store = getBlobStore(env, DEFAULT_TENANT);
  if (!store) return 0;
  return (await store.deleteOlderThan(nowMs - days * DAY_MS)).deleted;
}

// Started only when SHOT_RETENTION_DAYS > 0. Sweeps once now and every 6h. The
// interval is unref'd so it never keeps the process alive on its own. Returns a
// stop function (used by tests / graceful shutdown).
export function startFsSweeper(env: Env, days: number): () => void {
  const run = () => {
    sweepFsOnce(env, days, Date.now())
      .then((n) => { if (n > 0) console.log(`[retention] deleted ${n} screenshot(s) older than ${days} days`); })
      .catch((err) => console.error("[retention] sweep failed:", err));
  };
  run();
  const timer = setInterval(run, SIX_HOURS_MS);
  const maybeUnrefable = timer as unknown as { unref?: () => void };
  if (typeof maybeUnrefable.unref === "function") maybeUnrefable.unref();
  return () => clearInterval(timer);
}
