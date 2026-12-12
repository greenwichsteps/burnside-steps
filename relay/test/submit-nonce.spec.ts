// @vitest-environment node
import { describe, it, expect } from "vitest";
import { issueNonce, verifyNonce, NONCE_TTL_MS } from "../src/submit-nonce";
import { mintTenantId } from "../src/storage";

// POST /api/submit can be called directly, and without a ticket nothing about a submission proves
// it came from a widget on a page the project owns. Project and tenant ids are public, and a
// limiter keyed on the caller's IP does not stop a rotating-address flood, which could file
// unbounded issues into a project's tracker and write up to 5MB of blob storage per submission.

const KEY = "a".repeat(64); // hex, the documented form
const T0 = 1_700_000_000_000;

describe("a ticket is only good for what it was issued for", () => {
  it("verifies for its own tenant and project", async () => {
    const n = await issueNonce(KEY, mintTenantId("tenant-a"), "proj-1", T0);
    expect(await verifyNonce(KEY, mintTenantId("tenant-a"), "proj-1", n, T0 + 1000)).toBe("ok");
  });

  // The whole reason both ids are in the signed message. Without this a ticket issued for one
  // project would submit into another project's tracker.
  it("does not verify for another project in the same tenant", async () => {
    const n = await issueNonce(KEY, mintTenantId("tenant-a"), "proj-1", T0);
    expect(await verifyNonce(KEY, mintTenantId("tenant-a"), "proj-2", n, T0 + 1000)).toBe("bad-signature");
  });

  it("does not verify for another tenant", async () => {
    const n = await issueNonce(KEY, mintTenantId("tenant-a"), "proj-1", T0);
    expect(await verifyNonce(KEY, mintTenantId("tenant-b"), "proj-1", n, T0 + 1000)).toBe("bad-signature");
  });

  it("does not verify under a different key", async () => {
    const n = await issueNonce(KEY, mintTenantId("tenant-a"), "proj-1", T0);
    expect(await verifyNonce("b".repeat(64), mintTenantId("tenant-a"), "proj-1", n, T0 + 1000)).toBe("bad-signature");
  });
});

describe("it expires", () => {
  it("is good inside the window", async () => {
    const n = await issueNonce(KEY, mintTenantId("t"), "p", T0);
    expect(await verifyNonce(KEY, mintTenantId("t"), "p", n, T0 + NONCE_TTL_MS - 1000)).toBe("ok");
  });

  it("is refused after it", async () => {
    const n = await issueNonce(KEY, mintTenantId("t"), "p", T0);
    expect(await verifyNonce(KEY, mintTenantId("t"), "p", n, T0 + NONCE_TTL_MS + 1000)).toBe("expired");
  });

  // Minutes, not hours. A harvested ticket is worth little precisely because of this number, and
  // the widget's silent retry is what lets it be this short.
  it("lives minutes rather than hours", () => {
    expect(NONCE_TTL_MS).toBeLessThanOrEqual(30 * 60 * 1000);
    expect(NONCE_TTL_MS, "so short that a reporter writing a considered report meets it")
      .toBeGreaterThanOrEqual(5 * 60 * 1000);
  });

  // Distinguished from every other refusal so the widget can recover from it and only it. If this
  // returned "bad-signature" the reporter would lose their write-up to a token they never saw.
  it("reports expiry as its own verdict, not as a forgery", async () => {
    const n = await issueNonce(KEY, mintTenantId("t"), "p", T0);
    expect(await verifyNonce(KEY, mintTenantId("t"), "p", n, T0 + NONCE_TTL_MS + 1)).toBe("expired");
  });

  // The expiry is in the message, so moving it invalidates the signature. Otherwise a caller could
  // extend their own ticket by editing the number.
  it("cannot be extended by editing the expiry", async () => {
    const n = await issueNonce(KEY, mintTenantId("t"), "p", T0);
    const forged = `${T0 + NONCE_TTL_MS * 100}.${n.slice(n.indexOf(".") + 1)}`;
    expect(await verifyNonce(KEY, mintTenantId("t"), "p", forged, T0 + 1000)).toBe("bad-signature");
  });
});

describe("it fails closed on anything it cannot verify", () => {
  it.each([
    ["missing", undefined],
    // An empty string is absent, not malformed. Distinguishing them would be a distinction the
    // caller cannot act on differently.
    ["missing", ""],
    ["malformed", "no-dot-here"],
    ["malformed", ".onlyasig"],
    ["malformed", "notanumber.sig"],
    ["malformed", `${"x".repeat(250)}.sig`],
    ["bad-signature", `${T0 + 60_000}.notbase64!!`],
  ] as const)("answers %s", async (verdict, nonce) => {
    expect(await verifyNonce(KEY, mintTenantId("t"), "p", nonce as string | undefined, T0)).toBe(verdict);
  });

  // The asymmetry that justifies failing closed: a rejected legitimate submit costs one retry; an
  // accepted flood costs a tracker and a bill without bound.
  it("never answers ok for a ticket it could not check", async () => {
    for (const bad of [undefined, "", "x", "1.2", `${T0 + 60_000}.`, "abc.def"]) {
      expect(await verifyNonce(KEY, mintTenantId("t"), "p", bad, T0), `${bad} was accepted`).not.toBe("ok");
    }
  });

  it("refuses rather than throwing on an unusable key", async () => {
    const n = await issueNonce(KEY, mintTenantId("t"), "p", T0);
    await expect(verifyNonce("!!!not a key!!!", mintTenantId("t"), "p", n, T0 + 1000)).resolves.toBe("bad-signature");
  });
});
