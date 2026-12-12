// No test in this package may reach the internet.
//
// A unit suite that talks to a real API depends on someone else's uptime and rate limit, and pays a
// network round trip for it. That latency is what turns up as a flake in a full parallel run.
//
// Blocking alone is not enough: every provider call in this repo catches fetch errors, so a blocked
// call becomes a 502 the test may never notice, and the whole suite stays green while the guard
// silently blocks the call. So the block is RECORDED, and offline-setup.ts fails the test that
// reached out.
//
// Loopback is allowed: the Node-server specs start a real server on 127.0.0.1 and talk to it, which
// is the test rather than a dependency on the outside world. A root-relative URL is allowed too, since
// it can name no other host; a protocol-relative "//host/path" can, and is not.

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Where an allowed request actually goes. Replaceable so a spec can check what the guard passes on. */
export const network = { fetch: globalThis.fetch };

const blocked: string[] = [];

/** The URLs blocked since this was last called. Reading clears the record. */
export function takeBlocked(): string[] {
  return blocked.splice(0);
}

/**
 * What offline-setup.ts runs after every test. Exported so a spec can call it directly: a test
 * cannot assert that its own afterEach threw, and this is the half that turns a silent block into
 * a failure.
 */
export function assertNothingBlocked(): void {
  const reached = takeBlocked();
  if (reached.length) {
    throw new Error(
      `this test reached for ${[...new Set(reached)].join(", ")}. The guard blocked it, but the code under test swallowed the error, so nothing else would have failed. Stub fetch.`,
    );
  }
}

export function isLoopback(url: string): boolean {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return url.startsWith("/") && !url.startsWith("//"); // root-relative, not protocol-relative
  }
}

/** Installed by test/helpers/offline-setup.ts, which vitest.config.ts runs before every spec. */
export const offlineFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (isLoopback(url)) return network.fetch(input as RequestInfo, init);
  blocked.push(url);
  throw new Error(
    `this test made a real network request to ${url}. Stub it: vi.stubGlobal("fetch", vi.fn(async () => new Response(...)))`,
  );
}) as typeof fetch;

type Hook = (fn: () => void) => void;

/**
 * Registers both halves of the guard. offline-setup.ts passes vitest's hooks; the guard's own spec
 * passes its own, which is what pins that BOTH are registered. Installing here as well as in the
 * beforeEach matters: setup files run before any spec module is imported, so this covers a fetch
 * during module evaluation and a module that captures globalThis.fetch at import time.
 */
export function installOfflineGuard({ beforeEach, afterEach }: { beforeEach: Hook; afterEach: Hook }): void {
  globalThis.fetch = offlineFetch;
  beforeEach(() => { globalThis.fetch = offlineFetch; });
  afterEach(assertNothingBlocked);
}
