// HMAC-SHA256 signatures for screenshot capability URLs. The signed message is the shot
// path (`{tenant}/{handle}` or `{handle}`); the signature rides in the served URL as `?sig=`.
const enc = new TextEncoder();
const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * SHOT_SIGNING_KEY arrives in whichever encoding the operator's documentation told them to use:
 * relay/.dev.vars.example says `openssl rand -hex 32`, and base64 is accepted too. Base64-decoding a
 * hex key never throws, because every hex character is also a base64 character -- atob just
 * produces 48 bytes of something else, and the operator holds a key they do not have. A value that
 * is neither throws below, when a screenshot is signed rather than at startup; the caller catches
 * it, so the symptom is screenshots that never attach.
 *
 * Hex is tested FIRST precisely because hex is also valid base64. The other order misreads every
 * hex key.
 *
 * Changing how an existing key is interpreted invalidates signatures already embedded in filed
 * issues.
 */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  if (/^[0-9a-fA-F]+$/.test(key) && key.length >= 32 && key.length % 2 === 0) {
    return Uint8Array.from(key.match(/../g)!, (byte) => parseInt(byte, 16));
  }
  try {
    return unb64(key);
  } catch {
    throw new Error("signing key is neither hex nor base64");
  }
}

async function hmacKey(key: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", keyBytes(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signShot(key: string, restPath: string): Promise<string> {
  return b64u(await crypto.subtle.sign("HMAC", await hmacKey(key), enc.encode(restPath)));
}

export async function verifyShot(key: string, restPath: string, sig: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify("HMAC", await hmacKey(key), unb64(sig), enc.encode(restPath));
  } catch {
    return false;
  }
}
