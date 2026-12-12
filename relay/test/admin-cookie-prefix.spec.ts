// The admin session cookie is a __Host- cookie, and nothing else is read as one.
//
// A host-only but unprefixed name such as `bs_admin` lets any other host under the same site set a
// cookie of that name with a Domain and a longer Path. Browsers send that copy first, and a parser
// taking the first match lets an attacker with a valid session on the same relay sign the operator
// into it. A browser accepts a __Host- cookie only from a secure origin of that exact host, with
// Secure, Path=/ and no Domain, so no other host can set one.
//
// The parser matters as much as the name. A matcher like `(?:^|;\s*)NAME=` is not enough, because
// JavaScript's `\s` matches U+00A0: a name led by one is an ordinary cookie a sibling may set, and
// it would be read as the prefixed one.

import { describe, it, expect, beforeEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdmin } from "../src/admin-api";
import * as auth from "../src/admin-auth";
import { invalidateConfigCache } from "../src/config-store";
import { req } from "./helpers/adminReq";
import type { Env } from "../src/types";

const env = (kv = fakeKV()) =>
  ({ CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length" } as unknown as Env);

const setup = (e: Env) =>
  handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), e);
const login = (e: Env) => handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), e);
const authed = async (e: Env, cookie: string) =>
  ((await (await handleAdmin(req("/admin/api/session", { headers: { Cookie: cookie } }), e)).json()) as { authed: boolean }).authed;

beforeEach(() => invalidateConfigCache());

describe("the admin session cookie can only have come from this host", () => {
  // Every admin response that sets one: setup, login, password change, logout.
  it.each([
    ["setup", async (e: Env) => setup(e)],
    ["login", async (e: Env) => { await setup(e); return login(e); }],
    ["password change", async (e: Env) => {
      await setup(e);
      const cookie = /__Host-bs_admin=[^;]+/.exec((await login(e)).headers.get("Set-Cookie") ?? "")?.[0] ?? "";
      return handleAdmin(req("/admin/api/password", { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify({ password: "password2" }) }), e);
    }],
    ["logout", async (e: Env) => { await setup(e); return handleAdmin(req("/admin/api/logout", { method: "POST" }), e); }],
  ])("%s", async (_what, send) => {
    const cookies = (await send(env())).headers.getSetCookie();
    expect(cookies.length, "this route set no cookie, so it proves nothing about the prefix").toBeGreaterThan(0);
    for (const line of cookies) {
      const [pair = "", ...attributes] = line.split(";").map((s) => s.trim());
      const name = pair.slice(0, pair.indexOf("="));
      expect(name, "without the prefix another host under this site can plant the name").toMatch(/^__Host-/);
      expect(attributes.map((a) => a.toLowerCase()), `${name}: a browser drops a __Host- cookie that is not Secure`).toContain("secure");
      expect(attributes.filter((a) => /^path[ \t]*=/i.test(a)), `${name}: a browser drops a __Host- cookie without exactly Path=/`).toEqual(["Path=/"]);
      expect(attributes.filter((a) => /^domain[ \t]*=/i.test(a)), `${name}: a browser drops a __Host- cookie with a Domain`).toEqual([]);
      // Not prefix rules, but checked on the same responses: HttpOnly and SameSite=Strict.
      expect(attributes, `${name}: readable from JavaScript`).toContain("HttpOnly");
      expect(attributes, `${name}: sent on a cross-site request`).toContain("SameSite=Strict");
    }
  });
});

describe("a cookie that is not the prefixed name is not a session", () => {
  it("the unprefixed bs_admin name does not verify", async () => {
    const e = env();
    const value = await auth.signSession(e);
    expect(await auth.verifySession(e, `__Host-bs_admin=${value}`), "control: the prefixed name verifies").toBe(true);
    expect(await auth.verifySession(e, `bs_admin=${value}`)).toBe(false);
  });

  // The look-alike: U+00A0 before the name. A browser applies the __Host- rules only to a name that
  // starts with "__Host-", so this one is an ordinary cookie a sibling host may set, and it arrives
  // first. U+00A0 is the one such character a request header can carry here.
  it("a name led by a Unicode space does not verify, and does not hide the real one", async () => {
    const e = env();
    await setup(e); // establishes the credentials and signing key that sessions are signed under
    const planted = await auth.signSession(e); // a valid session of the attacker's own
    const genuine = await auth.signSession(e);
    const nbsp = String.fromCharCode(0xa0);
    // On its own, the planted cookie must not be a session. It has to be VALID here, or the
    // assertion passes for the wrong reason.
    expect(await auth.verifySession(e, `f=1; ${nbsp}__Host-bs_admin=${planted}`)).toBe(false);
    expect(await authed(e, `f=1; ${nbsp}__Host-bs_admin=${planted}`)).toBe(false);

    // And in front of the genuine one it must not be read in its place. Here the look-alike's value
    // must NOT be a session, or "the genuine one was used" is satisfied by reading either, and the
    // test would pass with the `\s` parser.
    const shadow = `${genuine}x`;
    expect(await auth.verifySession(e, `__Host-bs_admin=${shadow}`), "the shadow value must not verify on its own").toBe(false);
    const both = `f=1; ${nbsp}__Host-bs_admin=${shadow}; __Host-bs_admin=${genuine}`;
    expect(await authed(e, both), "the look-alike was read instead of the genuine cookie behind it").toBe(true);
  });
});
