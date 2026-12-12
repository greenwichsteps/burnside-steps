import { keyBytes } from "./shot-sign";
import type { TenantId } from "./storage/types";

/**
 * A short-lived ticket, required on submit. Handed out by /api/ticket as the report goes out.
 *
 * `POST /api/submit` can be called directly, and nothing else about a submission proves it came
 * from a widget on a page the project owns. Project and tenant ids are public, and the per-visitor
 * limiters key on the caller's IP, so without this a rotating-address flood files issues into a
 * customer's tracker, and writes up to 5MB of R2 per submission, as fast as the per-project
 * ceiling allows.
 *
 * WHAT THIS BUYS, which is easy to oversell: it raises a scripted flood's cost from "POST directly"
 * to "fetch a ticket first, per project, and re-fetch as tickets expire". That is a real increase.
 * It is NOT bot defense -- a determined attacker automates the ticket fetch. The relay does not
 * throttle it, and a per-IP throttle would not hold either: the same rotating addresses defeat it.
 * What makes it worth having anyway is what it does not cost: nothing on the customer's page, and
 * nothing new for an EU customer to consent to, which is exactly why Turnstile is not used here.
 *
 * Stateless HMAC rather than stored nonces. A replay window of minutes is the trade against a KV
 * write for every ticket issued, on an endpoint anyone can call and the relay does not throttle.
 *
 * INERT WHEN UNCONFIGURED. With no key set, /api/ticket issues nothing and submit requires
 * nothing -- the same posture as SHOT_SIGNING_KEY, an optional secret a single-operator relay may
 * leave unset.
 */
const enc = new TextEncoder();
const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * Fifteen minutes. The widget fetches a ticket as the report goes out, so it only has to outlast
 * the upload: this covers a slow one with a wide margin, and is short enough that a harvested
 * ticket is worth little. The widget also refetches and retries once on expiry, so the reporter
 * never meets this number.
 */
export const NONCE_TTL_MS = 15 * 60 * 1000;

/** Bound so a malformed value cannot become an expensive parse. A real one is ~60 characters. */
const MAX_NONCE_LEN = 200;

async function hmacKey(key: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", keyBytes(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/**
 * The signed message. Binding both ids is the point: a ticket for one project is useless for
 * another.
 */
const message = (tenantId: TenantId, projectId: string, expiresAt: number) =>
  `${tenantId}|${projectId}|${expiresAt}`;

export async function issueNonce(key: string, tenantId: TenantId, projectId: string, nowMs = Date.now()): Promise<string> {
  const expiresAt = nowMs + NONCE_TTL_MS;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(key), enc.encode(message(tenantId, projectId, expiresAt)));
  return `${expiresAt}.${b64u(sig)}`;
}

export type NonceVerdict = "ok" | "missing" | "malformed" | "expired" | "bad-signature";

/**
 * Fails CLOSED on anything it cannot verify, because the two mistakes cost different amounts: a
 * rejected legitimate submit costs one retry, and an accepted flood costs the operator's tracker
 * and storage without bound.
 *
 * `expired` is distinguished from the rest so the widget can refetch and retry silently. The others
 * are not retryable and must not look like they are.
 */
export async function verifyNonce(
  key: string, tenantId: TenantId, projectId: string, nonce: string | undefined, nowMs = Date.now(),
): Promise<NonceVerdict> {
  if (!nonce) return "missing";
  if (nonce.length > MAX_NONCE_LEN) return "malformed";
  const dot = nonce.indexOf(".");
  if (dot <= 0) return "malformed";
  const expiresAt = Number(nonce.slice(0, dot));
  if (!Number.isSafeInteger(expiresAt)) return "malformed";
  // Expiry is checked BEFORE the signature, deliberately: it is the cheap comparison, and an
  // expired ticket is the one case the widget can recover from on its own.
  if (expiresAt <= nowMs) return "expired";
  try {
    const ok = await crypto.subtle.verify(
      "HMAC", await hmacKey(key), unb64(nonce.slice(dot + 1)), enc.encode(message(tenantId, projectId, expiresAt)),
    );
    return ok ? "ok" : "bad-signature";
  } catch {
    // A key that will not import, or a signature that is not base64. Both are refusals.
    return "bad-signature";
  }
}
