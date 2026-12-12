import type { Env } from "../types";
import { keepAliveLinear, keepAliveLapTooLong, KEEP_ALIVE_SLOW_LAP } from "../linear-oauth";

export const DAY_MS = 86_400_000;
/** The one extra run after start. */
const FIRST_RUN_MS = 5 * 60_000;

/**
 * The self-host's half of the Linear keep-alive; the Worker gets the same call from a cron
 * trigger. A Linear refresh token lasts 30 days, so an operator who files nothing for a month would
 * otherwise return to a sign-in that no longer works. With no Linear sign-in stored this reads an
 * empty index and makes no network call.
 *
 * Also run once FIRST_RUN_MS after start, because a process restarted more often than daily would
 * never reach its first daily tick. Not at start itself: a crash loop must not hit Linear on every
 * boot, and five minutes is longer than one. A failure logs a fixed string and nothing from the
 * error, which can carry a token. Neither timer holds the process open. Returns a stop function for
 * installShutdown, which stops both.
 */
export function startLinearKeepAlive(env: Env, intervalMs = DAY_MS, firstRunMs = FIRST_RUN_MS): () => void {
  const run = () => {
    // A lap past seven and a half days is the one signal that sign-ins may expire unseen.
    // A refresh costs the budget one here, not IN_PROCESS_REFRESH_COST: the
    // weight protects a Worker invocation's limits, and Node has none.
    keepAliveLinear(env, Date.now(), { refreshCost: 1 }).then(
      (r) => { if (keepAliveLapTooLong(r)) console.error(KEEP_ALIVE_SLOW_LAP); },
      () => console.error("linear keep-alive failed"),
    );
  };
  const first = setTimeout(run, firstRunMs);
  const timer = setInterval(run, intervalMs);
  for (const t of [first, timer]) {
    const maybeUnrefable = t as unknown as { unref?: () => void };
    if (typeof maybeUnrefable.unref === "function") maybeUnrefable.unref();
  }
  return () => { clearTimeout(first); clearInterval(timer); };
}
