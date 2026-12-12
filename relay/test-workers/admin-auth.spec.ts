import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "../src/admin-auth";

// Runs under workerd (via miniflare) rather than Node. See vitest.workers.config.ts.
//
// READ THIS BEFORE TRUSTING THIS FILE TO CATCH A RUNTIME LIMIT.
//
// Local miniflare does NOT enforce every limit the deployed runtime enforces. Specifically it does
// not enforce workerd's PBKDF2 iteration ceiling: with ITER above it, 600_000 say, which throws
// NotSupportedError on every real Cloudflare request, the round-trip test below would still pass
// here.
//
// So the guard against exceeding that ceiling is the explicit assertion in
// test/admin-auth.spec.ts, not this file. What this file buys is a check that the hashing path
// runs at all on a runtime closer to production than Node: it would catch an API that simply does
// not exist in workerd, which the Node suite cannot.
//
// Treat that distinction as load-bearing. A test that looks like it reproduces production but does
// not is worse than no test, because it is trusted.

const PASSWORD = "correct horse battery staple";

describe("admin password hashing on the Workers runtime", () => {
  it("hashes and verifies a password end to end", async () => {
    const cred = await hashPassword(PASSWORD);

    expect(cred.passwordHash.length).toBeGreaterThan(0);
    expect(cred.salt.length).toBeGreaterThan(0);
    expect(await verifyPassword(PASSWORD, cred)).toBe(true);
    expect(await verifyPassword("not the password", cred)).toBe(false);
  });

  // A count other than the stored one, so the field is what decides: at the stored count the field
  // and ITER are the same number, and verify would pass whichever it used. Deriving with the module
  // constant would lock every operator whose credential was written at a different count out of
  // their own panel.
  it("derives with the STORED iteration count, not the current constant", async () => {
    const cred = await hashPassword(PASSWORD);
    // If verify ignored the field and used ITER, it would match the stored hash and return true.
    expect(await verifyPassword(PASSWORD, { ...cred, iterations: cred.iterations + 1 })).toBe(false);
  });

  // The property the field exists for, in the words of admin-auth.ts's own comment: raising or
  // lowering ITER "only affects new/re-set hashes and existing ones keep verifying". A credential
  // derived at a lower count stands in for one stored while ITER had another value.
  it("verifies a credential written at a different iteration count", async () => {
    const iterations = 1_000;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(PASSWORD), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
    const stored = {
      passwordHash: btoa(String.fromCharCode(...new Uint8Array(bits))),
      salt: btoa(String.fromCharCode(...salt)),
      iterations,
      createdAt: 0,
    };

    expect(await verifyPassword(PASSWORD, stored), "an existing credential must survive an ITER change").toBe(true);
    // Scoped: a verify that returned true for everything would satisfy the line above.
    expect(await verifyPassword("not the password", stored)).toBe(false);
  });
});
