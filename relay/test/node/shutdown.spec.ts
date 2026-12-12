// @vitest-environment node

import { describe, it, expect, vi, afterEach } from "vitest";
import { installShutdown, SIGNALS, DRAIN_DEADLINE_MS } from "../../src/node/shutdown";

// The behavior under test is what happens when a drain does NOT finish, which is the case a real
// deployment hits: `server.close()` waits for in-flight requests with no bound, so a submit blocked
// on a hung upstream keeps the container alive until the orchestrator SIGKILLs it -- in the window
// where the screenshot is on disk and the issue may or may not exist.
//
// Driven through injected seams rather than real signals, so this asserts the logic without
// spawning a process or teaching the suite to kill one.

/** A server whose close() completes only when the test says so. */
function fakeServer() {
  let done: (() => void) | undefined;
  return {
    close(cb: () => void) { done = cb; },
    get closeRequested() { return done !== undefined; },
    finishDraining() { done?.(); },
  };
}

function harness(over: { deadlineMs?: number } = {}) {
  const handlers = new Map<string, () => void>();
  const exits: number[] = [];
  const server = fakeServer();
  const stopped = { count: 0 };

  installShutdown({
    server,
    stopSweeper: () => void stopped.count++,
    on: (signal, handler) => void handlers.set(signal, handler),
    onExit: (code) => void exits.push(code),
    ...over,
  });

  return { handlers, exits, server, stopped, signal: (s = "SIGTERM") => handlers.get(s)!() };
}

afterEach(() => vi.useRealTimers());

describe("installShutdown", () => {
  it("handles both termination signals", () => {
    const { handlers } = harness();
    expect([...handlers.keys()].sort()).toEqual([...SIGNALS].sort());
  });

  it("exits 0 once a drain completes, and does not also fire the deadline", () => {
    vi.useFakeTimers();
    const { signal, server, exits } = harness();

    signal();
    expect(server.closeRequested, "the server must actually be asked to close").toBe(true);
    expect(exits, "nothing exits until the drain finishes").toEqual([]);

    server.finishDraining();
    expect(exits).toEqual([0]);

    // The deadline must have been cleared. Without this the process would exit twice -- once
    // cleanly, then again with a failure code well after it had already stopped serving.
    vi.advanceTimersByTime(DRAIN_DEADLINE_MS * 2);
    expect(exits, "the deadline fired after a clean drain").toEqual([0]);
  });

  // The whole point: without the deadline, a drain that never finishes never exits.
  it("exits non-zero when the drain outlives the deadline", () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void errors.push(a));
    const { signal, exits } = harness({ deadlineMs: 5_000 });

    try {
      signal();
      vi.advanceTimersByTime(4_999);
      expect(exits, "it must wait for the whole deadline first").toEqual([]);

      vi.advanceTimersByTime(1);
      expect(exits, "a hung drain has to end in an exit, not in a SIGKILL").toEqual([1]);
      // Silent is not acceptable here: the operator needs to know the drain was cut short, or a
      // truncated write looks like a clean shutdown in the logs.
      expect(String(errors.flat().join(" "))).toContain("drain deadline");
    } finally {
      spy.mockRestore();
    }
  });

  it("stops the sweeper before draining, so no sweep starts mid-shutdown", () => {
    const { signal, stopped, server } = harness();
    signal();
    expect(stopped.count).toBe(1);
    expect(server.closeRequested).toBe(true);
  });

  it("tolerates no sweeper at all, which is the retention-disabled default", () => {
    const handlers = new Map<string, () => void>();
    const exits: number[] = [];
    const server = fakeServer();
    installShutdown({ server, on: (s, h) => void handlers.set(s, h), onExit: (c) => void exits.push(c) });

    expect(() => handlers.get("SIGTERM")!()).not.toThrow();
    server.finishDraining();
    expect(exits).toEqual([0]);
  });

  // An operator pressing Ctrl-C twice is asking to leave sooner. Restarting the drain would reset
  // the deadline and make them wait longer.
  it("ignores a second signal instead of restarting the drain", () => {
    vi.useFakeTimers();
    const { signal, stopped, exits } = harness({ deadlineMs: 5_000 });

    signal();
    signal("SIGINT");
    expect(stopped.count, "the second signal started a second shutdown").toBe(1);

    vi.advanceTimersByTime(5_000);
    expect(exits, "one deadline, not two").toEqual([1]);
  });
});
