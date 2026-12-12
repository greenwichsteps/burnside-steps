import { describe, it, expect } from "vitest";
import { signShot, verifyShot } from "../src/shot-sign";

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

describe("shot-sign", () => {
  it("round-trips a signature for a real-tenant path", async () => {
    const sig = await signShot(KEY, "t1/abc123");
    expect(await verifyShot(KEY, "t1/abc123", sig)).toBe(true);
  });
  it("round-trips a default (unprefixed) path", async () => {
    const sig = await signShot(KEY, "abc123");
    expect(await verifyShot(KEY, "abc123", sig)).toBe(true);
  });
  it("rejects a tampered path", async () => {
    const sig = await signShot(KEY, "t1/abc123");
    expect(await verifyShot(KEY, "t1/xyz999", sig)).toBe(false);
  });
  // Mangles the FIRST character, not the last. The last one cannot be relied on to change
  // anything: a 32-byte HMAC is 43 base64url characters, and the final character carries only
  // 4 meaningful bits, its low 2 being discarded on decode, so a changed last character can
  // decode to the identical 32 bytes and still verify. The first character's 6 bits all land
  // in byte 0, so flipping it always changes the decoded bytes.
  it("rejects a mangled signature", async () => {
    const sig = await signShot(KEY, "t1/abc123");
    const mangled = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(mangled, "mangling produced the original signature").not.toBe(sig);
    expect(await verifyShot(KEY, "t1/abc123", mangled)).toBe(false);
  });
  it("rejects a different key", async () => {
    const other = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const sig = await signShot(KEY, "t1/abc123");
    expect(await verifyShot(other, "t1/abc123", sig)).toBe(false);
  });
});

// The encoding the operator is told to use and the encoding this module reads must agree: every
// hex character is also a base64 character, so a mismatch never throws -- it silently derives a
// different key. These pin both encodings and the named failure.
describe("SHOT_SIGNING_KEY encoding", () => {
  // Derived, not literal, for two reasons. It proves the pair really is the same 32 bytes rather
  // than relying on an author transcribing base64 by hand -- and a 64-character hex constant and a
  // base64 key are exactly the shapes a secret scanner is built to stop. A fixture should not have
  // to be allowlisted as a known secret to get past one.
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const HEX = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""); // what openssl rand -hex 32 emits
  const B64 = btoa(String.fromCharCode(...bytes)); // the same bytes, base64

  it("reads a hex key as hex, not as base64", async () => {
    const sig = await signShot(HEX, "t1/handle");
    expect(await verifyShot(HEX, "t1/handle", sig)).toBe(true);

    // The discriminator. The HEX round trip above would pass even if hex were read as base64,
    // because atob accepts the hex string happily and both calls would misread it the same way.
    expect(await verifyShot(B64, "t1/handle", sig), "hex and its base64 twin must derive one key").toBe(true);
  });

  it("accepts a base64 key", async () => {
    const sig = await signShot(B64, "t1/handle");
    expect(await verifyShot(B64, "t1/handle", sig)).toBe(true);
  });

  it("names the failure when the value is neither encoding", async () => {
    // A value that is neither, such as "a random string". Unnamed, it would surface only as a
    // silently missing screenshot, because the caller catches.
    await expect(signShot("not a key!", "t1/handle")).rejects.toThrow(/neither hex nor base64/);
  });
});
