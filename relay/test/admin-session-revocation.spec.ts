import { describe, it, expect, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { req } from "./helpers/adminReq";

// Logout must revoke the token, not only clear the cookie. If verifySession checked nothing but the
// HMAC and exp, the token a browser had just "logged out" of would stay valid for its full 7-day
// TTL -- and anyone holding a copy would keep full admin access to the panel.
//
// Something else must be able to revoke it too: an operator who believes a session cookie has
// leaked changes the password (below), which rotates the signing key and ends every session.

const SETUP_TOKEN = "setup-token-with-enough-entropy";
const PASSWORD = "correct horse battery";

const env = (): Env =>
  ({ PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: SETUP_TOKEN, CONFIG: fakeKV() } as unknown as Env);

// Via the shared helper so the Origin header is present: state-changing admin routes are
// origin-checked, and a hand-built request without it is refused before it reaches the handler.
const post = (path: string, body: unknown, cookie?: string) =>
  req(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body ?? {}),
  });
const cookieOf = (res: Response) => (res.headers.get("Set-Cookie") ?? "").split(";")[0]!;

/** Sets up an admin and returns a live session cookie. */
async function signedIn(e: Env): Promise<string> {
  const res = await handleAdmin(post("/admin/api/setup", { setupToken: SETUP_TOKEN, password: PASSWORD }), e);
  expect(res.status, "setup did not succeed, so nothing below means anything").toBe(200);
  return cookieOf(res);
}
/** Any route behind the session gate. 401 means the session is dead. */
const authed = (e: Env, cookie: string) =>
  handleAdmin(req("/admin/api/projects", { headers: { Cookie: cookie } }), e);

const soon = () => Math.floor(Date.now() / 1000) + 3600;

/** Mints a cookie value with arbitrary claims, signed with the deployment's real key -- which is
 *  what makes a token with no `gen` claim a fair fixture rather than just malformed. */
async function forge(e: Env, claims: Record<string, unknown>): Promise<string> {
  const raw = await (e as unknown as { CONFIG: { get: (k: string) => Promise<string | null> } }).CONFIG.get("admin:signing-key");
  const keyB64 = (JSON.parse(raw!) as { key: string }).key;
  const key = await crypto.subtle.importKey(
    "raw", Uint8Array.from(atob(keyB64), (c) => c.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const b64u = (b: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const enc = new TextEncoder();
  const payload = b64u(enc.encode(JSON.stringify(claims)).buffer as ArrayBuffer);
  const sig = b64u(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
  return `${payload}.${sig}`;
}

beforeEach(() => invalidateConfigCache());

describe("logging out actually ends the session", () => {
  it("accepts the session before logout", async () => {
    const e = env();
    const cookie = await signedIn(e);
    expect((await authed(e, cookie)).status).not.toBe(401);
  });

  // Without revocation, a copy of the cookie keeps working for the session's seven days.
  it("rejects the same cookie after logout", async () => {
    const e = env();
    const cookie = await signedIn(e);
    await handleAdmin(post("/admin/api/logout", {}, cookie), e);
    expect((await authed(e, cookie)).status, "the logged-out token still works").toBe(401);
  });

  // Clearing the cookie is what stops the BROWSER reusing it. Revocation and clearing are both
  // needed: one for the copy, one for the tab.
  it("still clears the cookie in the browser", async () => {
    const e = env();
    const cookie = await signedIn(e);
    const res = await handleAdmin(post("/admin/api/logout", {}, cookie), e);
    expect(res.headers.get("Set-Cookie") ?? "", "the cleared cookie is not the one the panel uses").toContain("__Host-bs_admin=");
    expect(res.headers.get("Set-Cookie") ?? "").toMatch(/Max-Age=0|Expires=/);
  });

  it("lets the operator sign back in afterwards", async () => {
    const e = env();
    const cookie = await signedIn(e);
    await handleAdmin(post("/admin/api/logout", {}, cookie), e);
    const res = await handleAdmin(post("/admin/api/login", { password: PASSWORD }), e);
    expect(res.status).toBe(200);
    expect((await authed(e, cookieOf(res))).status).not.toBe(401);
  });

  // Every test above mints through signSession, which always stamps a generation, so none of them
  // exercises a validly-signed token with no generation. Reading a missing `gen` as 0 would make
  // such a token valid until someone logs out, so it has to be refused outright.
  //
  // Forged with the deployment's real signing key rather than mocked, because the case is a
  // validly-signed token that simply has no `gen` claim -- an invalid signature would be rejected
  // for a completely different reason and prove nothing. The positive case below exists for exactly
  // that: it demonstrates the forgery is accepted when the claim is right, so the negative case is
  // testing the claim and not the helper's base64.
  it("accepts a hand-forged token carrying the right generation", async () => {
    const e = env();
    await signedIn(e);
    expect((await authed(e, `__Host-bs_admin=${await forge(e, { exp: soon(), gen: 0 })}`)).status,
      "the forging helper is broken, so the rejection below would prove nothing").not.toBe(401);
  });

  it("rejects a validly-signed token with no generation", async () => {
    const e = env();
    await signedIn(e);
    expect((await authed(e, `__Host-bs_admin=${await forge(e, { exp: soon() })}`)).status,
      "a validly-signed token with no generation was accepted, so logging out cannot revoke it").toBe(401);
  });

  it("rejects a validly-signed token from a superseded generation", async () => {
    const e = env();
    const cookie = await signedIn(e);
    await handleAdmin(post("/admin/api/logout", {}, cookie), e); // generation is now 1
    expect((await authed(e, `__Host-bs_admin=${await forge(e, { exp: soon(), gen: 0 })}`)).status).toBe(401);
  });

  // The break: bumping on logout but never reading it back, so revocation appears to work only
  // because the browser dropped the cookie.
  it("rejects a cookie whose generation has been left behind", async () => {
    const e = env();
    const first = await signedIn(e);
    await handleAdmin(post("/admin/api/logout", {}, first), e);
    const second = cookieOf(await handleAdmin(post("/admin/api/login", { password: PASSWORD }), e));
    expect((await authed(e, second)).status).not.toBe(401);
    expect((await authed(e, first)).status, "an older generation was still accepted").toBe(401);
  });
});

// Logout sits above the session gate so a visitor holding a broken cookie can still clear it. It
// must not bump the generation unconditionally, then: a bare POST carrying nothing but the relay's
// own Origin would sign the operator out, and repeating it would keep them out. Clearing the
// caller's cookie needs no credential; ending everyone else's session does.
describe("logging out without a session ends nobody else's", () => {
  it("leaves a live session alone when the request carries no cookie", async () => {
    const e = env();
    const operator = await signedIn(e);
    await handleAdmin(post("/admin/api/logout", {}), e);
    expect((await authed(e, operator)).status, "a credential-less request signed the operator out").not.toBe(401);
  });

  // A cookie that fails verification is the case the route exists for, and it must not be enough
  // either: otherwise any string in the Cookie header would do what no cookie at all cannot.
  it.each([
    ["garbage", async () => "__Host-bs_admin=not-a-token"],
    ["an expired token", async (e: Env) => `__Host-bs_admin=${await forge(e, { exp: 1, gen: 0 })}`],
  ])("leaves a live session alone when the cookie is %s", async (_what, make) => {
    const e = env();
    const operator = await signedIn(e);
    const bad = await make(e);
    expect((await authed(e, bad)).status, "control: this cookie is not a session, or the case proves nothing").toBe(401);
    await handleAdmin(post("/admin/api/logout", {}, bad), e);
    expect((await authed(e, operator)).status, "an invalid cookie was enough to end every session").not.toBe(401);
  });

  // The realistic one: a cookie that WAS a session until the operator revoked it. Replaying it --
  // it is exactly what a thief would still hold -- must not undo the operator's fresh sign-in.
  it("leaves a live session alone when the cookie is one that was already revoked", async () => {
    const e = env();
    const stolen = await signedIn(e);
    await handleAdmin(post("/admin/api/logout", {}, stolen), e);
    const operator = cookieOf(await handleAdmin(post("/admin/api/login", { password: PASSWORD }), e));
    const bad = stolen;
    expect((await authed(e, bad)).status, "control: this cookie is not a session, or the case proves nothing").toBe(401);
    await handleAdmin(post("/admin/api/logout", {}, bad), e);
    expect((await authed(e, operator)).status, "an invalid cookie was enough to end every session").not.toBe(401);
  });

  // ...and still does the one thing it is above the gate for.
  it("still clears the caller's cookie", async () => {
    const e = env();
    await signedIn(e);
    const res = await handleAdmin(post("/admin/api/logout", {}, "__Host-bs_admin=not-a-token"), e);
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie") ?? "").toContain("__Host-bs_admin=");
    expect(res.headers.get("Set-Cookie") ?? "").toMatch(/Max-Age=0|Expires=/);
  });
});

describe("changing the password revokes everything", () => {
  const change = (e: Env, cookie: string | undefined, password: string) =>
    handleAdmin(post("/admin/api/password", { password }, cookie), e);

  it("requires a session", async () => {
    const e = env();
    await signedIn(e);
    expect((await change(e, undefined, "a new long password")).status).toBe(401);
  });

  it("refuses a password too short to be worth setting", async () => {
    const e = env();
    const cookie = await signedIn(e);
    expect((await change(e, cookie, "short")).status).toBe(400);
  });

  it("makes the new password work and the old one stop", async () => {
    const e = env();
    const cookie = await signedIn(e);
    expect((await change(e, cookie, "a new long password")).status).toBe(200);
    expect((await handleAdmin(post("/admin/api/login", { password: PASSWORD }), e)).status).toBe(401);
    expect((await handleAdmin(post("/admin/api/login", { password: "a new long password" }), e)).status).toBe(200);
  });

  // The reason this route exists at all: an operator who thinks a cookie leaked needs one action
  // that ends every outstanding session, and setup 409s once credentials exist.
  it("kills sessions the operator was not holding", async () => {
    const e = env();
    const mine = await signedIn(e);
    const theirs = cookieOf(await handleAdmin(post("/admin/api/login", { password: PASSWORD }), e));
    expect((await authed(e, theirs)).status).not.toBe(401);

    await change(e, mine, "a new long password");
    expect((await authed(e, theirs)).status, "another live session survived a password change").toBe(401);
  });

  // ...without signing out the person doing it, or the panel would appear to break on success.
  it("keeps the operator who changed it signed in", async () => {
    const e = env();
    const mine = await signedIn(e);
    const res = await change(e, mine, "a new long password");
    const reissued = cookieOf(res);
    expect(reissued, "no replacement cookie was issued").toContain("__Host-bs_admin=");
    expect((await authed(e, reissued)).status).not.toBe(401);
  });
});
