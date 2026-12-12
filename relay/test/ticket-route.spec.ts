// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../src/index";
import { fakeKV } from "./helpers/fakeKV";
import { writeProject, invalidateConfigCache } from "../src/config-store";
import { DEFAULT_TENANT } from "../src/storage";
import type { Env } from "../src/types";

// The router half. submit-nonce-ingress.spec.ts proves handleTicket is right; nothing there
// proves the relay's router reaches it, and a missing route would be a 404 every widget reads as "no
// ticket" -- which on a deployment that requires one is every report refused. This goes through the
// real worker.fetch, which is also the path the Node self-host takes for every /api/ request.

const SITE = "https://acme.com";
const RELAY = "https://relay.example";
const ctx = {} as ExecutionContext;
let env: Env;

beforeEach(async () => {
  env = { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "t", SUBMIT_NONCE_KEY: "k".repeat(64) } as unknown as Env;
  invalidateConfigCache();
  await writeProject(env, "demo", { teamId: "T", origins: [SITE] }, DEFAULT_TENANT);
  invalidateConfigCache();
});

const get = (path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(`${RELAY}${path}`, { headers: { Origin: SITE }, ...init }), env, ctx);

describe("the relay routes /api/ticket", () => {
  it("answers a GET with a ticket, uncached", async () => {
    const res = await get("/api/ticket?project=demo");
    expect(res.status, "the route is missing, so every widget gets no ticket").toBe(200);
    const body = await res.json() as Record<string, unknown>;
    // Exactly a ticket, so a route pointed at any other handler fails here.
    expect(Object.keys(body), "this is another handler's answer, not the ticket endpoint's").toEqual(["nonce"]);
    expect(body.nonce).toBeTruthy();
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  // GET only: it is a read, and a simple GET needs no CORS preflight from the customer's page.
  it("does not issue one to a POST", async () => {
    const res = await get("/api/ticket?project=demo", { method: "POST" });
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain("nonce");
  });

  // And widget-config, through the same router, is cacheable on a deployment that signs tickets.
  it("serves widget-config cacheable, with no ticket, on a deployment that signs tickets", async () => {
    const res = await get("/api/widget-config?project=demo");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(await res.json()).not.toHaveProperty("nonce");
  });
});
