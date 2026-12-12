// The guard in test/helpers/offline.ts, which every spec in this package runs under.
//
// Without a test of its own it is a guard nothing checks: it would still be installed, still let
// every suite pass, and quietly stop blocking the day its rule changed.

import { describe, it, expect, vi, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { assertNothingBlocked, installOfflineGuard, isLoopback, network, takeBlocked } from "./helpers/offline";

// This file blocks on purpose. Its own afterEach runs before the setup file's, which fails any test
// that reached out, so the record is cleared here.
afterEach(() => { vi.unstubAllGlobals(); takeBlocked(); });

// At module scope, before any hook has run. The setup file installs the guard when IT loads, which
// is before any spec module is imported, so a fetch during module evaluation is caught too.
let atModuleScope: unknown;
try { void fetch("https://api.linear.app/graphql"); } catch (e) { atModuleScope = e; }

describe("the offline guard", () => {
  it("is installed before a spec module is evaluated", () => {
    expect(String(atModuleScope), "a fetch at module scope escaped the guard").toMatch(/real network request/);
    takeBlocked();
  });

  // What the setup file wires up. A test cannot assert that its own afterEach threw, so this drives
  // the registration with its own hooks: that both are registered is the part nothing else can see.
  it("registers a reinstall before each test and the check after it", () => {
    const registered: { before: (() => void)[]; after: (() => void)[] } = { before: [], after: [] };
    installOfflineGuard({ beforeEach: (fn) => registered.before.push(fn), afterEach: (fn) => registered.after.push(fn) });
    expect(registered.before, "nothing reinstalls the guard between tests").toHaveLength(1);
    expect(registered.after, "nothing fails a test that reached out").toHaveLength(1);

    const stub = vi.fn();
    globalThis.fetch = stub as unknown as typeof fetch;
    registered.before[0]!();
    expect(globalThis.fetch, "the registered hook did not reinstall the guard").not.toBe(stub);

    try { void fetch("https://example.com/"); } catch { /* swallowed, as a provider call does */ }
    expect(() => registered.after[0]!()).toThrow(/reached for https:\/\/example\.com\//);
  });

  // The other half: blocking is invisible to a caller that catches fetch errors, which is every
  // provider call in this repo. A test cannot assert its own afterEach threw, so this calls what
  // the afterEach calls.
  it("fails a test that reached out, even when the code under test swallowed the error", () => {
    try { void fetch("https://api.github.com/user"); } catch { /* swallowed, as a provider call does */ }
    expect(() => assertNothingBlocked()).toThrow(/reached for https:\/\/api\.github\.com\/user/);
  });

  it("refuses a request to the internet, and says which", () => {
    expect(() => fetch("https://api.linear.app/graphql")).toThrow(/real network request to https:\/\/api\.linear\.app\/graphql/);
    expect(() => fetch(new Request("https://api.github.com/user"))).toThrow(/real network request/);
    expect(takeBlocked(), "a blocked call must be recorded, or the test that made it still passes")
      .toEqual(["https://api.linear.app/graphql", "https://api.github.com/user"]);
  });

  it("lets loopback through, so a spec can talk to a server it started", async () => {
    // Only what this package's hand-written node:http declarations cover (node-builtins.d.ts):
    // createServer, statusCode, end(), listen(port, callback), address() and close().
    const server: Server = createServer((_req, res) => { res.statusCode = 200; res.end("ok"); });
    await new Promise<void>((done) => server.listen(0, done));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  // A root-relative URL is allowed: it can name no other host. This package runs in node, where
  // such a URL has nothing to resolve against, so the rule is about what the guard permits rather
  // than something a spec here can send.
  it("classifies the hosts a spec may reach", () => {
    for (const url of ["http://127.0.0.1:8787/x", "http://localhost:3000/", "http://[::1]:80/", "/admin/api/entitlements"]) {
      expect(isLoopback(url), `${url} should be allowed`).toBe(true);
    }
    for (const url of ["https://api.linear.app/graphql", "https://github.com/login/oauth/access_token", "http://example.com/", "//evil.com/path"]) {
      expect(isLoopback(url), `${url} should be refused`).toBe(false);
    }
  });

  it("passes an allowed request on whole, rather than just its URL", async () => {
    const seen: [RequestInfo | URL, RequestInit | undefined][] = [];
    const original = network.fetch;
    network.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push([input, init]); return new Response("ok"); }) as typeof fetch;
    try {
      await fetch("http://127.0.0.1:8787/x", { method: "POST", body: "payload" });
    } finally {
      network.fetch = original;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[1]?.method, "the guard dropped the request's init").toBe("POST");
    expect(seen[0]?.[1]?.body, "the guard dropped the request's body").toBe("payload");
  });

  it("steps aside for a stub, and comes back when it is removed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("stubbed")));
    expect(await (await fetch("https://api.linear.app/graphql")).text()).toBe("stubbed");
    vi.unstubAllGlobals();
    expect(() => fetch("https://api.linear.app/graphql"), "the guard did not come back after unstubbing").toThrow(/real network request/);
  });
});
