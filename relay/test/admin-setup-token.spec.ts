import { describe, it, expect, beforeEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";

// ADMIN_SETUP_TOKEN claims the admin panel, so it has a length requirement, as the password set in
// the same request does; throttling per-IP alone would leave a botnet's guessing unbounded in
// aggregate; and the session endpoint must not tell an unauthenticated caller whether a token is
// still configured once setup has closed.

const LONG = "z".repeat(24);
const env = (over: Partial<Env> = {}) => ({ CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "", ...over } as unknown as Env);
const setup = (e: Env, token: string) =>
  handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: token, password: "password1" }) }), e);
const session = (e: Env) => handleAdmin(req("/admin/api/session"), e);

beforeEach(() => invalidateConfigCache());

describe("the configured setup token", () => {
  it("claims the panel when it is long enough", async () => {
    const e = env({ ADMIN_SETUP_TOKEN: LONG } as Partial<Env>);
    expect((await setup(e, LONG)).status).toBe(200);
  });

  // The password has a floor, and so must the credential that lets someone SET the password: a
  // 6-character token behind a 5-per-minute limiter is guessable.
  it("refuses to claim the panel when it is too short, whatever is presented", async () => {
    const short = "z".repeat(23);
    const e = env({ ADMIN_SETUP_TOKEN: short } as Partial<Env>);
    const res = await setup(e, short); // the CORRECT token
    expect(res.status).toBe(403);
    // A fixed token the dashboard maps to a sentence, with the length beside it.
    expect(await res.json()).toEqual({ error: "setup token too short", min: 24 });
  });

  // Attributable to the length, not to the comparison: a wrong token must not be accepted either,
  // and the error must not say which of the two things was wrong.
  it("still refuses a wrong token when the configured one is long enough", async () => {
    const e = env({ ADMIN_SETUP_TOKEN: LONG } as Partial<Env>);
    const res = await setup(e, "z".repeat(23));
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toMatch(/24/);
  });
});

describe("guessing the setup token", () => {
  const limiter = () => ({ limit: vi.fn(async (_o: { key: string }) => ({ success: true })) });

  it("is bounded per address and in aggregate", async () => {
    const l = limiter();
    const e = env({ ADMIN_SETUP_TOKEN: LONG, LOGIN_LIMITER: l } as Partial<Env>);
    await setup(e, "wrong");
    const keys = l.limit.mock.calls.map(([o]) => o.key);
    // Per-IP alone bounds one attacker, not a botnet: the whole point of a one-time claim window
    // is that legitimate traffic to it is a handful of requests, ever.
    expect(keys.some((k) => k.startsWith("setup:") && k !== "setup:global")).toBe(true);
    expect(keys, "nothing bounds guessing across addresses").toContain("setup:global");
  });
});

describe("what an unauthenticated caller learns", () => {
  it("is told setup is available while the panel is unclaimed, because the wizard needs it", async () => {
    const e = env({ ADMIN_SETUP_TOKEN: LONG } as Partial<Env>);
    expect(await (await session(e)).json()).toMatchObject({ setup: false, setupReady: true });
  });

  it("is not told whether a token still exists once the panel is claimed", async () => {
    const e = env({ ADMIN_SETUP_TOKEN: LONG } as Partial<Env>);
    await setup(e, LONG);
    const body = await (await session(e)).json() as Record<string, unknown>;
    expect(body.setup).toBe(true);
    expect(body, "a claimed panel advertises that its claim credential is still live").not.toHaveProperty("setupReady");
  });
  // The wizard tells a Node operator to edit .env rather than run Wrangler. Said only in
  // the same unclaimed window as setupReady, and only by a Node relay.
  it("is told a Node relay runs on Node while unclaimed, and nothing about it after", async () => {
    const e = env({ ADMIN_SETUP_TOKEN: LONG, RELAY_RUNTIME: "node" } as Partial<Env>);
    expect(await (await session(e)).json()).toMatchObject({ setup: false, runtime: "node" });
    await setup(e, LONG);
    expect(await (await session(e)).json()).not.toHaveProperty("runtime");
    expect(await (await session(env({ ADMIN_SETUP_TOKEN: LONG } as Partial<Env>))).json(), "a Worker names a runtime").not.toHaveProperty("runtime");
  });
});
