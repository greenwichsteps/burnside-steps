// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleSubmit, handleWidgetConfig, handleTicket } from "../src/ingress";
import { everything } from "./helpers/entitlements";
import { invalidateConfigCache } from "../src/config-store";
import { issueNonce } from "../src/submit-nonce";
import { __resetIdempotencyMemory } from "../src/idempotency";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";

// The seam. submit-nonce.ts can be correct in every particular and the endpoints still not use it.
// These go through the real handlers.

const ORIGIN = "https://x.com";
const KEY = "a".repeat(64);
const PROJECT = { teamId: "", origins: [ORIGIN], destination: { kind: "github" as const, owner: "a", repo: "b" } };

const env = (over: Partial<Env> = {}): Env => ({
  PROJECT_MAP: {}, LINEAR_TOKEN: "",
  CONFIG: (() => {
    const m = new Map<string, string>([["project:demo", JSON.stringify(PROJECT)],
                                       ["integration:github", JSON.stringify({ token: "ghp" })]]);
    return {
      async get(k: string) { return m.get(k) ?? null; },
      async put(k: string, v: string) { m.set(k, v); },
      async delete(k: string) { m.delete(k); },
      // Honors `prefix` as KV does. Ignoring it would read `integration:github` as a project,
      // which matters once a test here reaches a 403 and scans the projects for the CORS decision.
      async list(opts?: { prefix?: string }) { return { keys: [...m.keys()].filter((k) => k.startsWith(opts?.prefix ?? "")).map((name) => ({ name })), list_complete: true, cursor: "" }; },
    };
  })(),
  ...over,
} as unknown as Env);

const post = (e: Env, nonce?: string) => {
  const fd = new FormData();
  fd.set("meta", JSON.stringify({
    projectId: "demo", title: "the header does not stay pinned", url: ORIGIN,
    viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0",
    submissionId: crypto.randomUUID(), ...(nonce ? { nonce } : {}),
  }));
  return handleSubmit(new Request("https://r.example.com/api/submit", { method: "POST", body: fd }),
    e, ORIGIN, {}, DEFAULT_TENANT);
};
const config = (e: Env, query = "") =>
  handleWidgetConfig(new Request(`https://r.example.com/api/widget-config?project=demo${query}`,
    { headers: { Origin: ORIGIN } }), e, DEFAULT_TENANT, everything);
const ticket = (e: Env, origin = ORIGIN, project = "demo") =>
  handleTicket(new Request(`https://r.example.com/api/ticket?project=${project}`,
    { headers: { Origin: origin } }), e, DEFAULT_TENANT);

let filed = 0;
beforeEach(() => {
  invalidateConfigCache();
  __resetIdempotencyMemory();
  filed = 0;
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => {
    if (String(u).includes("api.github.com")) { filed++; return new Response(JSON.stringify({ html_url: "https://t/1" }), { status: 201, headers: { "content-type": "application/json" } }); }
    return new Response("{}", { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("with no key configured, nothing changes", () => {
  // A deployment that signs no tickets requires none. It is also the state the rest of this suite
  // runs in.
  it("requires none", async () => {
    const res = await post(env());
    expect(res.status).toBe(200);
    expect(filed, "the submission was refused for want of a ticket nobody issues").toBe(1);
  });
});

describe("with a key configured, the ticket is required", () => {
  const e = () => env({ SUBMIT_NONCE_KEY: KEY } as Partial<Env>);

  it("accepts a submission carrying a real one", async () => {
    const nonce = (await (await ticket(e())).json() as { nonce: string }).nonce;
    expect((await post(e(), nonce)).status).toBe(200);
    expect(filed).toBe(1);
  });

  it("refuses one with no ticket, and files nothing", async () => {
    const res = await post(e());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ticket: "missing" });
    expect(filed, "a ticketless submission still reached the tracker").toBe(0);
  });

  it("refuses a forged ticket", async () => {
    const stolen = await issueNonce("b".repeat(64), DEFAULT_TENANT, "demo");
    const res = await post(e(), stolen);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ticket: "bad-signature" });
    expect(filed).toBe(0);
  });

  it("refuses a ticket issued for another project", async () => {
    const other = await issueNonce(KEY, DEFAULT_TENANT, "some-other-project");
    expect((await post(e(), other)).status).toBe(403);
    expect(filed, "a ticket from one project submitted into another").toBe(0);
  });

  // Rejected BEFORE the destination is touched. Everything past that line costs money; the check is
  // a string comparison.
  it("rejects before doing any work", async () => {
    await post(e(), "garbage.garbage");
    expect(filed, "the tracker was called before the ticket was checked").toBe(0);
  });

  // The verdict is what lets the widget recover from expiry alone. Without it every rejection looks
  // the same and the reporter loses their write-up.
  it("names which of the four failures it was", async () => {
    const expired = await issueNonce(KEY, DEFAULT_TENANT, "demo", Date.now() - 60 * 60 * 1000);
    const forged = await issueNonce("b".repeat(64), DEFAULT_TENANT, "demo");
    const cases = [[undefined, "missing"], ["garbage", "malformed"], [expired, "expired"], [forged, "bad-signature"]] as const;
    for (const [nonce, verdict] of cases) {
      expect(await (await post(e(), nonce)).json(), verdict).toMatchObject({ ticket: verdict });
    }
  });
});

// The ticket has its own endpoint so widget-config can be cached on EVERY deployment, including
// one that sets the key and would otherwise serve widget-config `no-store` on every page view.
// No request to widget-config gets a ticket, whatever it asks for.
//
// Asserts CACHEABILITY, not a duration: pinning one here would couple a test about the ticket to
// a number that belongs to how long the badge can lag. The window is pinned once, in
// widget-config.spec.ts, where the reasoning for it lives.
describe("widget-config carries no ticket and stays cacheable, whether or not a key is set", () => {
  it.each([
    ["no key", {}, ""],
    ["a key", { SUBMIT_NONCE_KEY: KEY }, ""],
    ["a key, and a `ticket=1` parameter it ignores", { SUBMIT_NONCE_KEY: KEY }, "&ticket=1"],
  ])("with %s", async (_what, over, query) => {
    const res = await config(env(over as Partial<Env>), query);
    expect(res.status, "control: this is the success path, the only one that is cached").toBe(200);
    expect(await res.json(), "a ticket in a cacheable response is shared by every visitor behind it").not.toHaveProperty("nonce");
    const cc = res.headers.get("Cache-Control") ?? "";
    expect(cc, "the cache's saving does not reach this deployment").toContain("public");
    expect(cc).not.toContain("no-store");
  });
});

describe("/api/ticket", () => {
  const e = () => env({ SUBMIT_NONCE_KEY: KEY } as Partial<Env>);

  it("issues a ticket that submit accepts", async () => {
    const res = await ticket(e());
    expect(res.status).toBe(200);
    const { nonce } = await res.json() as { nonce: string };
    expect(nonce, "no ticket, so a relay that requires one refuses every report").toBeTruthy();
    expect((await post(e(), nonce)).status).toBe(200);
    expect(filed).toBe(1);
  });

  // The whole reason it is a separate endpoint. Pinned exactly: `private` alone would still let the
  // browser reuse one ticket across reports, and anything shared hands it to every visitor.
  it.each([["a key", { SUBMIT_NONCE_KEY: KEY }], ["no key", {}]])("is never cached, with %s", async (_what, over) => {
    expect((await ticket(env(over as Partial<Env>))).headers.get("Cache-Control")).toBe("private, no-store");
  });

  // So the widget can ask unconditionally: a deployment that signs none says so without failing.
  it("answers with no ticket, not an error, when no key is set", async () => {
    const res = await ticket(env());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
  });

  // Gated like widget-config: the same origin and project check.
  it("refuses an origin the project does not list, and issues nothing", async () => {
    const res = await ticket(e(), "https://evil.example");
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty("nonce");
  });

  it("refuses a project that does not exist, and issues nothing", async () => {
    const res = await ticket(e(), ORIGIN, "no-such-project");
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty("nonce");
  });

  // The widget is cross-origin; without the header the browser hides a good ticket from it.
  it("lets the listed origin read the answer", async () => {
    expect((await ticket(e())).headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  });
});
