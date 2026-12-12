import { describe, it, expect } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import * as auth from "../src/admin-auth";
import type { Env } from "../src/types";
const env = () => ({ CONFIG: fakeKV() } as unknown as Env);

describe("admin sessions", () => {
  it("signs a session cookie value that verifies", async () => {
    const e = env();
    const value = await auth.signSession(e);
    expect(await auth.verifySession(e, `__Host-bs_admin=${value}`)).toBe(true);
  });
  it("re-reads a transiently-null signing key instead of rotating it (no forced logout)", async () => {
    const e = env();
    const value = await auth.signSession(e); // signed with the established key
    // Make the signing-key read return null ONCE (a transient KV miss), then the real value.
    const kv = (e as unknown as { CONFIG: { get: (k: string) => Promise<string | null> } }).CONFIG;
    const realGet = kv.get.bind(kv);
    let missed = false;
    kv.get = async (k: string) => {
      if (k.includes("signing-key") && !missed) { missed = true; return null; }
      return realGet(k);
    };
    // The retry re-reads the real key rather than generating (and persisting) a new one, so
    // the previously-signed session still verifies.
    expect(await auth.verifySession(e, `__Host-bs_admin=${value}`)).toBe(true);
  });
  it("rejects a tampered signature", async () => {
    const e = env();
    const value = await auth.signSession(e);
    const [payload, sig] = value.split(".");
    // Tamper the FIRST signature character, not the last. The last base64url char of a
    // 32-byte signature carries 2 unused padding bits, so many last-char changes decode
    // to the same signature bytes and still verify. The first char is a full 6-bit position,
    // so changing it always changes the decoded bytes and the signature is rejected
    // deterministically.
    const tampered = `${payload}.${sig![0] === "A" ? "B" : "A"}${sig!.slice(1)}`;
    expect(tampered).not.toBe(value);
    expect(await auth.verifySession(e, `__Host-bs_admin=${tampered}`)).toBe(false);
  });
  it("rejects an expired session", async () => {
    const e = env();
    const value = await auth.signSession(e, -1); // already expired
    expect(await auth.verifySession(e, `__Host-bs_admin=${value}`)).toBe(false);
  });
  it("rejects when the cookie is absent", async () => {
    expect(await auth.verifySession(env(), "")).toBe(false);
  });
  it("builds an HttpOnly SameSite=Strict cookie", () => {
    const c = auth.sessionCookie("abc");
    expect(c).toContain("__Host-bs_admin=abc");
    expect(c).toContain("HttpOnly"); expect(c).toContain("SameSite=Strict"); expect(c).toContain("Secure");
  });
  it("returns false (never throws) for a cookie with invalid base64url in the signature", async () => {
    expect(await auth.verifySession(env(), "__Host-bs_admin=abc.!!!")).toBe(false);
    expect(await auth.verifySession(env(), "__Host-bs_admin=!!!.###")).toBe(false);
  });
});
