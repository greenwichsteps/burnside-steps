// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { readJsonc } from "./helpers/worker-runtime";
import { readFileSync } from "node:fs";

// The Linear refresh token lasts 30 days, and an operator who does not use Linear for a
// month would find the sign-in dead. Something has to refresh it on a schedule, on each runtime.

const keepAlive = vi.hoisted(() => vi.fn(async () => ({ refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: false, lapMs: 0 })));
vi.mock("../src/linear-oauth", async (orig) => ({ ...(await orig<typeof import("../src/linear-oauth")>()), keepAliveLinear: keepAlive }));

import worker from "../src/index";
import { startLinearKeepAlive } from "../src/node/keep-alive";
import { installShutdown } from "../src/node/shutdown";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); keepAlive.mockClear(); });

describe("the Worker's scheduled handler", () => {
  const env = { CONFIG: fakeKV() } as never;

  it("runs the keep-alive with the env", async () => {
    expect(typeof (worker as { scheduled?: unknown }).scheduled).toBe("function");
    await (worker as unknown as { scheduled: (e: unknown, env: unknown, ctx: unknown) => Promise<void> })
      .scheduled({ cron: "0 4 * * *" }, env, {});
    expect(keepAlive).toHaveBeenCalledTimes(1);
    expect(keepAlive).toHaveBeenCalledWith(env);
  });

  it("never throws out of the runtime, and logs a fixed string with nothing from the failure", async () => {
    keepAlive.mockRejectedValueOnce(new Error("Bearer lin_oauth_SECRET"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      (worker as unknown as { scheduled: (e: unknown, env: unknown, ctx: unknown) => Promise<void> }).scheduled({}, env, {}),
    ).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls.flat().map(String).join(" ")).not.toContain("SECRET");
  });
});

// A lap round every sign-in that has run more than seven and a half days is an error, as a fixed
// string: the signal that sign-ins may expire between visits.
const SLOW_LAP = "linear keep-alive: a lap round every sign-in has run more than 7.5 days, so idle sign-ins may expire before it reaches them";
const DAY_MS = 86_400_000;
describe("a lap that has run too long", () => {
  const run = (lapMs: number) => ({ refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: true, lapMs });
  const scheduled = () => (worker as unknown as { scheduled: (e: unknown, env: unknown, ctx: unknown) => Promise<void> }).scheduled({}, { CONFIG: fakeKV() }, {});

  it("the Worker's cron logs the error at eight days, and nothing at seven", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    keepAlive.mockResolvedValueOnce(run(7 * DAY_MS));
    await scheduled();
    expect(err).not.toHaveBeenCalled();
    keepAlive.mockResolvedValueOnce(run(8 * DAY_MS));
    await scheduled();
    expect(err.mock.calls).toEqual([[SLOW_LAP]]);
  });

  it("the Node timer logs the error at eight days, and nothing at seven", async () => {
    vi.useFakeTimers();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    keepAlive.mockResolvedValueOnce(run(7 * DAY_MS)).mockResolvedValueOnce(run(8 * DAY_MS));
    const stop = startLinearKeepAlive({} as never, 1000, 10_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(err).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(err.mock.calls).toEqual([[SLOW_LAP]]);
    stop();
  });
});

describe("the wrangler config", () => {
  const u = new URL("../wrangler.jsonc", import.meta.url);
  it("declares the daily 04:00 UTC cron", () => {
    expect((readJsonc(u).triggers as { crons?: string[] } | undefined)?.crons).toEqual(["0 4 * * *"]);
  });
  // The docs offer an optional LINEAR_REFRESH binding to class LinearRefresh; wrangler refuses to
  // deploy a binding whose class the Worker's main module does not export.
  it("the Worker's main module exports LinearRefresh, for the optional binding", async () => {
    const mod = (await import("../src/index")) as Record<string, unknown>;
    const { LinearRefresh } = await import("../src/linear-refresh-do");
    expect(mod.LinearRefresh).toBe(LinearRefresh);
  });
  it("doesn't bind the optional LINEAR_REFRESH Durable Object", () => {
    expect(readFileSync(u, "utf8")).not.toContain("LINEAR_REFRESH");
  });
});

describe("the Node timer", () => {
  it("runs the keep-alive once per interval and stops when told", async () => {
    vi.useFakeTimers();
    const env = {} as never;
    const stop = startLinearKeepAlive(env, 1000);
    expect(keepAlive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(keepAlive).toHaveBeenCalledTimes(3);
    // A refresh costs one here: Node has no per-invocation limit to protect.
    expect(keepAlive).toHaveBeenCalledWith(env, expect.any(Number), { refreshCost: 1 });
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(keepAlive).toHaveBeenCalledTimes(3);
  });

  // A process restarted more often than daily would otherwise never reach its first daily tick.
  it("also runs once five minutes after start, then daily from start", async () => {
    vi.useFakeTimers();
    const env = {} as never;
    const stop = startLinearKeepAlive(env);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(keepAlive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(keepAlive).toHaveBeenCalledTimes(1);
    expect(keepAlive).toHaveBeenCalledWith(env, expect.any(Number), { refreshCost: 1 });
    await vi.advanceTimersByTimeAsync(86_400_000 - 5 * 60_000);
    expect(keepAlive).toHaveBeenCalledTimes(2);
    // Once, not every five minutes.
    await vi.advanceTimersByTimeAsync(86_400_000 - 1);
    expect(keepAlive).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stopping before the first run cancels it too", async () => {
    vi.useFakeTimers();
    const stop = startLinearKeepAlive({} as never);
    stop();
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    expect(keepAlive).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds the process open with neither timer", () => {
    const unrefs: string[] = [];
    const timer = (name: string) => () => ({ unref: () => void unrefs.push(name) });
    vi.stubGlobal("setTimeout", vi.fn(timer("timeout")));
    vi.stubGlobal("setInterval", vi.fn(timer("interval")));
    vi.stubGlobal("clearTimeout", vi.fn());
    vi.stubGlobal("clearInterval", vi.fn());
    try {
      startLinearKeepAlive({} as never)();
      expect(unrefs.sort()).toEqual(["interval", "timeout"]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("survives a failing run and keeps ticking", async () => {
    vi.useFakeTimers();
    keepAlive.mockRejectedValueOnce(new Error("Bearer lin_oauth_SECRET"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const stop = startLinearKeepAlive({} as never, 1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(keepAlive).toHaveBeenCalledTimes(2);
    expect(err.mock.calls.flat().map(String).join(" ")).not.toContain("SECRET");
    stop();
  });

  it("is stopped by installShutdown", () => {
    const stopKeepAlive = vi.fn();
    const handlers: Record<string, () => void> = {};
    installShutdown({
      server: { close: (d) => d() }, stopKeepAlive, deadlineMs: 10,
      on: (s, h) => { handlers[s] = h; }, onExit: () => {},
    });
    handlers.SIGTERM!();
    expect(stopKeepAlive).toHaveBeenCalledTimes(1);
  });

  it("main.ts starts it and hands the stop function to installShutdown", () => {
    const src = readFileSync(new URL("../src/node/main.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    expect(src).toMatch(/startLinearKeepAlive\(env/);
    expect(src).toMatch(/installShutdown\(\{[^}]*stopKeepAlive/);
  });
});

describe("with no Linear sign-in", () => {
  it("the real keepAliveLinear makes no network call", async () => {
    const { keepAliveLinear } = await vi.importActual<typeof import("../src/linear-oauth")>("../src/linear-oauth");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
    const counts = await keepAliveLinear({ CONFIG: fakeKV() } as never);
    expect(counts).toEqual({ refreshed: 0, reconnect: 0, failed: 0, stoppedEarly: false, lapMs: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
