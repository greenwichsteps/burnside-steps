import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Server } from "node:http";
import { createRelayServer, failRequest } from "../../src/node/server";
import { JsonConfigBackend, JsonConfigStore } from "../../src/node/config-store";
import { FsBlobStore } from "../../src/node/blob-store";
import { invalidateConfigCache } from "../../src/config-store";
import type { Env } from "../../src/types";
import { mintTenantId } from "../../src/storage";
import type { TenantId } from "../../src/storage";

let dir: string;
let pub: string;
let server: Server;
let base: string;

function makeEnv(): Env {
  const backend = new JsonConfigBackend(join(dir, "config.json"));
  const blobRoot = join(dir, "shots");
  return {
    LINEAR_TOKEN: "lin_test",
    PROJECT_MAP: { demo: { teamId: "t1", origins: ["https://ok.com"] } },
    ADMIN_SETUP_TOKEN: "setuptok-of-adequate-length",
    makeConfigStore: (t: TenantId) => new JsonConfigStore(backend, t),
    makeBlobStore: (t: TenantId) => new FsBlobStore(blobRoot, t),
  } as unknown as Env;
}

beforeEach(async () => {
  invalidateConfigCache();
  dir = mkdtempSync(join(tmpdir(), "bs-srv-"));
  pub = mkdtempSync(join(tmpdir(), "bs-srvpub-"));
  writeFileSync(join(pub, "index.html"), "<h1>relay</h1>");
  server = createRelayServer(makeEnv(), { publicBaseUrl: "http://127.0.0.1", publicDir: pub });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
  rmSync(pub, { recursive: true, force: true });
});

// The property is that a failure LEAVES A RECORD. Asserting only the 500 would pass against a bare
// `catch {}`, where the status is always right and the diagnosis always absent.
// Once the first chunk of a streamed body flushes, the status line is already on the wire:
// `res.statusCode = 500` is a silent no-op and `res.end(...)` appends to the partial body. Against
// real node/http the client receives HTTP 200 with truncated content and "internal error" glued to
// the end, which is worse than an error because it reads as success.
//
// Driven through failRequest with a response double rather than by racing a real file read, because
// the property under test is the BRANCH, and a test that has to win a race to observe it is a test
// that will one day lose the race in CI.
describe("failRequest", () => {
  const fakeRes = (headersSent: boolean) => {
    const calls = { ended: [] as (string | undefined)[], destroyed: [] as (Error | undefined)[], status: 0 };
    return {
      res: {
        headersSent,
        get statusCode() { return calls.status; },
        set statusCode(v: number) { calls.status = v; },
        end(body?: string) { calls.ended.push(body); },
        destroy(e?: Error) { calls.destroyed.push(e); },
      },
      calls,
    };
  };

  it("answers 500 when nothing has been written yet", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { res, calls } = fakeRes(false);
      failRequest(res as never, new Error("disk read failed"), { method: "GET", url: "/x" });
      expect(calls.status).toBe(500);
      expect(calls.ended).toEqual(["internal error"]);
      expect(calls.destroyed, "a fresh response must not be destroyed").toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("destroys the connection once the headers are already gone", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const err = new Error("disk read failed");
      const { res, calls } = fakeRes(true);
      failRequest(res as never, err, { method: "GET", url: "/widget.js" });

      expect(calls.destroyed, "the socket must be aborted, with the cause").toEqual([err]);
      // Either of these would send a well-formed 200 carrying corrupt bytes.
      expect(calls.status, "setting the status after headersSent is a no-op that hides the failure").toBe(0);
      expect(calls.ended, "appending to a partial body corrupts it").toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("logs either way, and never the client address", () => {
    const calls: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void calls.push(a));
    try {
      for (const sent of [false, true]) {
        const { res } = fakeRes(sent);
        failRequest(res as never, new Error("boom"), { method: "GET", url: "/x" });
      }
      expect(calls.length, "a destroyed connection still has to leave a record").toBe(2);
      for (const c of calls) {
        expect(String(c[0])).toContain("unhandled request error");
        expect(JSON.stringify(c[1])).not.toContain("127.0.0.1");
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe("unhandled request errors", () => {
  it("logs the method and path, and still answers 500", async () => {
    const calls: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void calls.push(args));

    // An unparseable base URL makes `new URL(req.url, base)` throw on every request -- the shape a
    // misconfigured PUBLIC_BASE_URL actually takes, and one that throws before anything is written.
    const broken = createRelayServer(makeEnv(), { publicBaseUrl: "not-a-url", publicDir: pub });
    await new Promise<void>((r) => broken.listen(0, r));
    const addr = broken.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      expect(res.status).toBe(500);
      expect(await res.text()).toBe("internal error");

      expect(calls.length, "the failure was swallowed: nothing was logged").toBeGreaterThan(0);
      const [message, meta] = calls[0]!;
      expect(String(message)).toContain("unhandled request error");
      expect(meta).toEqual({ method: "GET", path: "/index.html" });

      // The error itself has to travel too, or the log names the request and not the cause.
      expect(calls[0]!.length, "the caught error was not passed to the log").toBeGreaterThan(2);

      // And what must NOT travel: no header bag, no client address.
      expect(JSON.stringify(meta)).not.toContain("127.0.0.1");
      expect(JSON.stringify(meta)).not.toContain("headers");
    } finally {
      spy.mockRestore();
      await new Promise<void>((r) => broken.close(() => r()));
    }
  });
});

// Linear sends the browser to /admin/oauth/linear/callback?code=...&state=..., so a
// request that throws while being served must not log its query, nor anything the error carries
// about it (Node's invalid-URL error keeps the input it was given).
describe("a thrown request's log", () => {
  it("names the path and never the query", async () => {
    const calls: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void calls.push(args));
    const broken = createRelayServer(makeEnv(), { publicBaseUrl: "not-a-url", publicDir: pub });
    await new Promise<void>((r) => broken.listen(0, r));
    const addr = broken.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/admin/oauth/linear/callback?code=CODE_s3cret&state=STATE_s3cret`);
      expect(res.status).toBe(500);
      expect(calls.length, "nothing was logged").toBeGreaterThan(0);
      // As console.error would print it: an error's stack AND its own properties.
      const show = (x: unknown) => x instanceof Error
        ? [x.stack, ...Object.getOwnPropertyNames(x).map((k) => `${k}=${String((x as unknown as Record<string, unknown>)[k])}`)].join(" ")
        : typeof x === "string" ? x : JSON.stringify(x);
      const printed = calls.map((a) => a.map(show).join(" ")).join("\n");
      expect(printed).toContain("/admin/oauth/linear/callback");
      expect(printed).not.toContain("CODE_s3cret");
      expect(printed).not.toContain("STATE_s3cret");
    } finally {
      spy.mockRestore();
      await new Promise<void>((r) => broken.close(() => r()));
    }
  });
});

describe("createRelayServer - static", () => {
  it("serves the index for /", async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("relay");
  });
  it("404s an unknown static path", async () => {
    const r = await fetch(`${base}/nope`);
    expect(r.status).toBe(404);
  });
});

describe("createRelayServer - api routing", () => {
  it("serves widget-config for an allowed origin", async () => {
    const r = await fetch(`${base}/api/widget-config?project=demo`, { headers: { Origin: "https://ok.com" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ removeBranding: false, tags: [], keyParam: "burnside" });
  });
  it("OPTIONS preflight on /api/submit returns 204 for a known origin", async () => {
    const r = await fetch(`${base}/api/submit`, { method: "OPTIONS", headers: { Origin: "https://ok.com" } });
    expect(r.status).toBe(204);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://ok.com");
  });
});

describe("createRelayServer - admin write persists through JsonConfigStore", () => {
  it("setup writes admin:credentials to config.json and returns a session cookie", async () => {
    const r = await fetch(`${base}/admin/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
      body: JSON.stringify({ password: "password1", setupToken: "setuptok-of-adequate-length" }),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("Set-Cookie")).toContain("__Host-bs_admin=");
    const store = new JsonConfigStore(new JsonConfigBackend(join(dir, "config.json")), mintTenantId("default"));
    expect(await store.get("admin:credentials")).not.toBeNull();
  });
});

// Linear sends the browser back to /admin/oauth/linear/callback. Served as a file, it would
// be a 404 and no sign-in could finish on the Node self-host.
describe("createRelayServer - the Linear sign-in callback", () => {
  it("reaches the worker, which hands the code to the panel in the fragment", async () => {
    const r = await fetch(`${base}/admin/oauth/linear/callback?code=c&state=s`, { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("Location")).toBe("/admin/#linear=c&state=s");
  });
});

describe("createRelayServer - screenshot serve round-trip", () => {
  it("serves bytes stored via the injected blob store", async () => {
    const blob = new FsBlobStore(join(dir, "shots"), mintTenantId("default"));
    const handle = await blob.put(new Blob([new Uint8Array([7, 8, 9])], { type: "image/jpeg" }));
    const r = await fetch(`${base}/api/shot/${handle}`);
    expect(r.status).toBe(200);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(new Uint8Array([7, 8, 9]));
  });
});

// A self-hoster's own tab icon. The relay's status page and admin link /favicon.svg; the build puts
// our icon there, and on Node (npm, Docker, a clone) the operator can drop DATA_DIR/favicon.svg to
// replace it without rebuilding -- Docker already mounts ./data. Served from the relay's own origin,
// so it is locked down: an SVG opened directly is a document that could run script.
describe("the operator's icon override", () => {
  const OURS = "<svg><title>ours</title></svg>";
  const THEIRS = "<svg><title>theirs</title></svg>";
  let odir: string;
  let osrv: Server;
  let obase: string;
  const boot = async (withOverride: boolean) => {
    odir = mkdtempSync(join(tmpdir(), "bs-icon-"));
    writeFileSync(join(pub, "favicon.svg"), OURS);
    if (withOverride) writeFileSync(join(odir, "favicon.svg"), THEIRS);
    osrv = createRelayServer(makeEnv(), { publicBaseUrl: "http://127.0.0.1", publicDir: pub, iconOverride: join(odir, "favicon.svg") });
    await new Promise<void>((r) => osrv.listen(0, r));
    const a = osrv.address();
    obase = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
  };
  afterEach(async () => { await new Promise<void>((r) => osrv.close(() => r())); rmSync(odir, { recursive: true, force: true }); });

  it("serves the operator's file when there is one, locked down and not cached for long", async () => {
    await boot(true);
    const res = await fetch(`${obase}/favicon.svg`);
    expect(await res.text()).toBe(THEIRS);
    expect(res.headers.get("content-type")).toMatch(/^image\/svg\+xml/);
    expect(res.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control"), "a swapped icon should show without waiting out a long cache").toMatch(/no-cache/);
  });

  it("falls back to the icon the build shipped when there is none", async () => {
    await boot(false);
    const res = await fetch(`${obase}/favicon.svg`);
    expect(res.status).toBe(200);
    expect(await res.text(), "control: this is the build's copy, so the case above proved the override").toBe(OURS);
  });
});
