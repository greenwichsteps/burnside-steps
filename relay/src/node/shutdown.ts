// `server.close()` waits for in-flight requests with no bound and no forced exit, so a submit
// blocked on a hung upstream would keep the container alive until the orchestrator SIGKILLs it --
// precisely in the window where the screenshot is already on disk and the issue may or may not
// have been created. A SIGKILL there is the worst available outcome, so exit on our own terms first.
//
// Kept out of main.ts, which is pure side effect on import: a test exercising it there would have
// to spawn a process and send it a real signal. The seams (`on`, `onExit`) exist so
// the behavior can be asserted without either.

import process from "node:process";

/** The part of http.Server this needs. Narrow on purpose, so a test double is three lines. */
export interface ClosableServer {
  close(done: () => void): void;
}

export interface ShutdownOptions {
  server: ClosableServer;
  /** Stops the retention sweeper, so a sweep cannot start while the server is draining. */
  stopSweeper?: () => void;
  /** Stops the daily Linear keep-alive timer. */
  stopKeepAlive?: () => void;
  /** How long a drain may take before the process leaves anyway. */
  deadlineMs?: number;
  on?: (signal: string, handler: () => void) => void;
  onExit?: (code: number) => void;
}

export const SIGNALS = ["SIGTERM", "SIGINT"];
export const DRAIN_DEADLINE_MS = 15_000;

export function installShutdown(opts: ShutdownOptions): void {
  const {
    server,
    stopSweeper,
    stopKeepAlive,
    deadlineMs = DRAIN_DEADLINE_MS,
    on = (signal, handler) => void process.on(signal, handler),
    onExit = (code) => process.exit(code),
  } = opts;

  let shuttingDown = false;

  const shutdown = () => {
    // A second SIGTERM while draining must not start a second drain, or the deadline restarts and
    // an operator pressing Ctrl-C twice waits longer rather than less.
    if (shuttingDown) return;
    shuttingDown = true;

    stopSweeper?.();
    stopKeepAlive?.();

    const deadline = setTimeout(() => {
      console.error(`[relay] drain deadline of ${deadlineMs}ms reached with requests still in flight; exiting`);
      onExit(1);
    }, deadlineMs);

    // unref so a CLEAN drain is not held open by the deadline that exists to bound a dirty one.
    // Same shape as startFsSweeper's timer, because the Workers type pin means the global setTimeout
    // is not typed as Node's. See src/node/node-builtins.d.ts.
    const maybeUnrefable = deadline as unknown as { unref?: () => void };
    if (typeof maybeUnrefable.unref === "function") maybeUnrefable.unref();

    server.close(() => {
      clearTimeout(deadline);
      onExit(0);
    });
  };

  for (const signal of SIGNALS) on(signal, shutdown);
}
