import { describe, it, expect } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import * as auth from "../src/admin-auth";
import type { Env } from "../src/types";
const env = (kv = fakeKV()) => ({ CONFIG: kv } as unknown as Env);

// workerd rejects PBKDF2 above 100_000 iterations with NotSupportedError. A higher ITER, such as the
// commonly recommended 600_000, would break admin setup AND login on every Cloudflare deploy while
// CI stays green.
//
// This assertion is the real guard, and it deliberately lives in the plain Node suite rather than
// the workerd one, because the workerd suite does NOT catch it: local miniflare happily derives at
// 600_000, so a round-trip test there passes against the very value that fails in production. A
// cheap constant check that always runs beats a realistic-looking runtime test that does not
// reproduce the limit.
const WORKERD_PBKDF2_MAX_ITERATIONS = 100_000;

describe("admin-auth passwords", () => {
  it("hashes within workerd's PBKDF2 iteration ceiling", async () => {
    const cred = await auth.hashPassword("hunter2");
    expect(cred.iterations).toBeLessThanOrEqual(WORKERD_PBKDF2_MAX_ITERATIONS);
  });
  it("hashes and verifies a password; rejects a wrong one", async () => {
    const cred = await auth.hashPassword("hunter2");
    expect(cred.passwordHash).toBeTruthy();
    expect(await auth.verifyPassword("hunter2", cred)).toBe(true);
    expect(await auth.verifyPassword("nope", cred)).toBe(false);
  });
  it("stores credentials and reads them back: none before setup, the password's after", async () => {
    const e = env();
    expect(await auth.getCredentials(e)).toBeNull();
    await auth.setCredentials(e, "pw");
    const cred = await auth.getCredentials(e);
    expect(cred).not.toBeNull();
    expect(await auth.verifyPassword("pw", cred!), "the stored credential is not this password's").toBe(true);
  });
  it("creates a stable signing key and persists it", async () => {
    const kv = fakeKV(); const e = env(kv);
    const k1 = await auth.getSigningKey(e);
    expect(kv._map.get("admin:signing-key")).toBeTruthy();
    const sig = await crypto.subtle.sign("HMAC", k1, new TextEncoder().encode("x"));
    expect(sig.byteLength).toBe(32);
    const k2 = await auth.getSigningKey(e);
    const sig2 = await crypto.subtle.sign("HMAC", k2, new TextEncoder().encode("x"));
    expect(new Uint8Array(sig2), "a second read made a different key").toEqual(new Uint8Array(sig));
  });
});

describe("setCredentials rotates the signing key", () => {
  it("invalidates a session signed with the old key", async () => {
    const e = env();
    await auth.setCredentials(e, "password1");
    const oldCookie = `__Host-bs_admin=${await auth.signSession(e)}`;
    await auth.setCredentials(e, "password2"); // rotates the signing key
    expect(await auth.verifySession(e, oldCookie)).toBe(false);
  });
  it("verifies a session signed after the rotation", async () => {
    const e = env();
    await auth.setCredentials(e, "password1");
    const freshCookie = `__Host-bs_admin=${await auth.signSession(e)}`;
    expect(await auth.verifySession(e, freshCookie)).toBe(true);
  });
});
