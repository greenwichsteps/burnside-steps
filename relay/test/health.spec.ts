import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { fakeR2 } from "./helpers/fakeR2";
import { handleHealth, resetHealthCache, PROBE_TIMEOUT_MS } from "../src/health";
import worker from "../src/index";
import type { Env } from "../src/types";

// relay/static/index.html is a static asset, served by Workers Assets without the Worker executing
// at all -- so an uptime check pointed at it would stay green through a total outage of every
// binding behind it. These assert a state the checker can actually observe.

const ctx = {} as ExecutionContext;
const body = (r: Response) => r.json() as Promise<{ ok: boolean; checked: string[]; failing: string[] }>;

const envWith = (over: Partial<Record<string, unknown>> = {}) =>
  ({ PROJECT_MAP: {}, LINEAR_TOKEN: "", CONFIG: fakeKV(), ...over }) as unknown as Env;

beforeEach(() => resetHealthCache());
afterEach(() => vi.useRealTimers());

describe("GET /api/health", () => {
  it("reports ok and names what it actually checked", async () => {
    const r = await handleHealth(envWith());
    expect(r.status).toBe(200);
    expect(await body(r)).toEqual({ ok: true, checked: ["config"], failing: [] });
  });

  it("adds the blob store to the checks only when one is bound", async () => {
    expect((await body(await handleHealth(envWith({ SHOTS: fakeR2() })))).checked).toEqual(["config", "blobs"]);
    resetHealthCache();
    expect((await body(await handleHealth(envWith()))).checked).toEqual(["config"]);
  });

  it("answers 503 and names the failing binding, not the working one", async () => {
    const broken = { ...fakeKV(), get: async () => { throw new Error("KV get failed for namespace abc123"); } };
    const r = await handleHealth(envWith({ CONFIG: broken, SHOTS: fakeR2() }));
    expect(r.status).toBe(503);
    const b = await body(r);
    expect(b.ok).toBe(false);
    expect(b.failing).toEqual(["config"]);   // and NOT "blobs", which was fine
    expect(b.checked).toEqual(["config", "blobs"]);
  });

  it("does not put the upstream error text in a public response", async () => {
    const broken = { ...fakeKV(), get: async () => { throw new Error("KV get failed for namespace abc123"); } };
    const text = await (await handleHealth(envWith({ CONFIG: broken }))).text();
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("namespace");
  });

  it("fails a probe that never settles rather than hanging with it", async () => {
    vi.useFakeTimers();
    const stuck = { ...fakeKV(), get: () => new Promise<string | null>(() => {}) };
    const pending = handleHealth(envWith({ CONFIG: stuck }));
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
    const r = await pending;
    expect(r.status).toBe(503);
    expect((await body(r)).failing).toEqual(["config"]);
  });

  // An uptime monitor polling every few seconds must not be answered from a cache, and the result
  // must not be one either -- the endpoint exists to observe the present.
  it("is never cached by anything in front of it", async () => {
    expect((await handleHealth(envWith())).headers.get("Cache-Control")).toBe("no-store");
  });

  // Unauthenticated and free to call, so a flood would otherwise bill the operator one KV read and
  // one R2 read per request. Collapsed to one probe per isolate per window.
  it("collapses repeated calls within the throttle window onto one probe", async () => {
    const kv = fakeKV();
    const get = vi.spyOn(kv, "get");
    const env = envWith({ CONFIG: kv });
    await handleHealth(env);
    await handleHealth(env);
    await handleHealth(env);
    expect(get).toHaveBeenCalledTimes(1);
    // ...and the cached answer is the real one, not a placeholder that happens to be ok.
    expect(await body(await handleHealth(env))).toEqual({ ok: true, checked: ["config"], failing: [] });
  });

  it("probes again once the throttle window has passed", async () => {
    const kv = fakeKV();
    const get = vi.spyOn(kv, "get");
    const env = envWith({ CONFIG: kv });
    await handleHealth(env, [], 1_000);
    await handleHealth(env, [], 1_000);
    expect(get).toHaveBeenCalledTimes(1);
    await handleHealth(env, [], 60_000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("runs the extra probes a deployment passes in", async () => {
    const r = await handleHealth(envWith(), [{ name: "db", run: async () => { throw new Error("no"); } }]);
    expect(r.status).toBe(503);
    expect((await body(r)).failing).toEqual(["db"]);
  });

  it("is reachable on the router without a session or an origin", async () => {
    const r = await worker.fetch(new Request("https://relay.dev/api/health"), envWith(), ctx);
    expect(r.status).toBe(200);
    expect((await body(r)).ok).toBe(true);
  });

  // Uptime monitors often send HEAD. A 404 to it would make a monitor left on its default alert
  // about a healthy relay on every check. HEAD gets GET's status, with no body.
  it("answers HEAD with the same status as GET, and no body", async () => {
    const head = (e: Env) => worker.fetch(new Request("https://relay.dev/api/health", { method: "HEAD" }), e, ctx);
    const ok = await head(envWith());
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(await ok.text()).toBe("");
    resetHealthCache();
    const broken = { ...fakeKV(), get: async () => { throw new Error("down"); } };
    expect((await head(envWith({ CONFIG: broken }))).status).toBe(503);
  });
});

describe("the relay's static root", () => {
  // The page is served by Workers Assets without the Worker executing, so any claim it
  // makes about runtime state is true during a total outage. It may describe the deployment; it
  // may not report on it.
  it("makes no claim about whether the relay is running", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const html = readFileSync(fileURLToPath(new URL("../static/index.html", import.meta.url)), "utf8");
    const rendered = html.replace(/<!--[\s\S]*?-->/g, "");
    expect(rendered).not.toMatch(/\bRunning\b/);
    expect(rendered).toContain("/api/health");
  });
});
