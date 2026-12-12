import axe from "axe-core";

/**
 * axe.run, one at a time.
 *
 * axe allows a single run per page. A test that times out abandons its run without stopping it, so
 * the next test's axe.run would throw "Axe is already running" and fail on that rather than on its
 * own markup: one slow check on a busy machine reads as many failures. Each run here waits for the
 * one before it to settle, whether that one passed, failed or was abandoned.
 */
let last: Promise<unknown> = Promise.resolve();

export function runAxe(context: axe.ElementContext, options: axe.RunOptions): Promise<axe.AxeResults> {
  const run = last.catch(() => {}).then(() => axe.run(context, options));
  last = run;
  return run;
}

/** Axe sweeps render and audit a whole screen: slow by nature, far past 5s on a loaded machine. */
export const AXE_TIMEOUT = 30_000;
