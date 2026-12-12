import type { Env, AdminCredentials } from "./types";
import { readCookie, type HostCookieName } from "./cookies";
import { requireConfigStore, DEFAULT_TENANT } from "./storage";

// workerd caps PBKDF2 at 100_000 iterations and throws NotSupportedError above it, so this is a
// CEILING imposed by the platform, not a choice. 600_000 (the OWASP 2023 floor) throws on every
// Cloudflare deploy, making admin setup and login impossible there; Node self-host has no such cap.
// Local miniflare does not enforce the cap either, so no test that derives a key catches a raise:
// the guard is the constant check in relay/test/admin-auth.spec.ts.
//
// 100_000 is OWASP's 2021 figure rather than 2023's. What takes up the slack: the hash lives in KV
// rather than a dumpable table, and LOGIN_LIMITER caps guesses at 5/60s per IP.
//
// verifyPassword reads the per-credential `iterations` field, so this only affects new/re-set
// hashes and existing ones keep verifying. It also means a credential stored with more than
// 100_000 iterations, which this code never writes, throws under workerd: re-set its password.
const ITER = 100_000;
const enc = new TextEncoder();
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return b64(bits);
}
export async function hashPassword(password: string): Promise<AdminCredentials> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const passwordHash = await pbkdf2(password, salt, ITER);
  return { passwordHash, salt: b64(salt.buffer), iterations: ITER, createdAt: Date.now() };
}
export async function verifyPassword(password: string, cred: AdminCredentials): Promise<boolean> {
  const h = await pbkdf2(password, unb64(cred.salt), cred.iterations);
  // constant-time-ish compare
  if (h.length !== cred.passwordHash.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ cred.passwordHash.charCodeAt(i);
  return diff === 0;
}
export async function getCredentials(env: Env): Promise<AdminCredentials | null> {
  const raw = await requireConfigStore(env, DEFAULT_TENANT).get("admin:credentials");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AdminCredentials;
  } catch {
    // handleAdmin calls this BEFORE the session, setup and login branches, so throwing on an
    // unparseable record -- a truncated write, a hand-edited value -- would turn every admin request
    // into a 500, including the setup route that is the only way back in. One corrupt value would
    // lock the operator out of their own panel permanently, with no recovery that did not involve
    // editing KV by hand.
    //
    // Treating it as unset re-opens setup, which still demands ADMIN_SETUP_TOKEN and is still rate
    // limited, so this trades a permanent lockout for a recoverable state rather than for an open
    // door. The raw value is deliberately not logged: it carries the password hash and its salt.
    console.error("[admin] credentials record is corrupt; treating as unset");
    return null;
  }
}
export async function setCredentials(env: Env, password: string): Promise<void> {
  const store = requireConfigStore(env, DEFAULT_TENANT);
  await store.put("admin:credentials", JSON.stringify(await hashPassword(password)));
  // Rotate the session signing key so any credential (re)set invalidates outstanding
  // sessions. The setup handler signs its response cookie after this returns, so the
  // resetting operator is not logged out.
  const key = b64(crypto.getRandomValues(new Uint8Array(32)).buffer);
  await store.put("admin:signing-key", JSON.stringify({ key }));
}
export async function getSigningKey(env: Env): Promise<CryptoKey> {
  const store = requireConfigStore(env, DEFAULT_TENANT);
  let raw = await store.get("admin:signing-key");
  // A KV read can transiently return null for a key that exists (eventual consistency), e.g.
  // right after setCredentials writes it. Re-read briefly before treating it as absent, so a
  // transient miss doesn't destructively rotate the key and log every session out.
  for (let i = 0; !raw && i < 3; i++) {
    await new Promise((r) => setTimeout(r, 50));
    raw = await store.get("admin:signing-key");
  }
  let keyB64: string;
  if (raw) { keyB64 = (JSON.parse(raw) as { key: string }).key; }
  else { keyB64 = b64(crypto.getRandomValues(new Uint8Array(32)).buffer); await store.put("admin:signing-key", JSON.stringify({ key: keyB64 })); }
  return crypto.subtle.importKey("raw", unb64(keyB64), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/**
 * A monotonically increasing number stamped into every session and checked on every request, so
 * there is something to change when a session has to be ended.
 *
 * Without it, logout clears the cookie and nothing else: a check of only the HMAC and exp leaves a
 * copy of the token valid for its full 7-day TTL. The only other thing that invalidates anything is
 * setCredentials rotating the signing key, which only a password change does once setup is done --
 * so an operator who believes their cookie has leaked would have to change their password to end
 * the sessions it opened.
 */
const GEN_KEY = "admin:session-gen";

async function sessionGeneration(env: Env): Promise<number> {
  const raw = await requireConfigStore(env, DEFAULT_TENANT).get(GEN_KEY);
  const n = raw ? Number(JSON.parse(raw as string).gen) : 0;
  return Number.isFinite(n) ? n : 0;
}

/** Ends every outstanding session. Returns the new generation. */
export async function bumpSessionGeneration(env: Env): Promise<number> {
  const next = (await sessionGeneration(env)) + 1;
  await requireConfigStore(env, DEFAULT_TENANT).put(GEN_KEY, JSON.stringify({ gen: next }));
  return next;
}

const SESSION_TTL = 604800; // 7 days
const b64u = (b: ArrayBuffer) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const strToBuf = (s: string) => enc.encode(s);

export async function signSession(env: Env, ttlSec = SESSION_TTL): Promise<string> {
  const key = await getSigningKey(env);
  const gen = await sessionGeneration(env);
  const payload = b64u(strToBuf(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + ttlSec, gen })).buffer);
  const sig = b64u(await crypto.subtle.sign("HMAC", key, strToBuf(payload)));
  return `${payload}.${sig}`;
}
export async function verifySession(env: Env, cookieHeader: string): Promise<boolean> {
  const value = readCookie(cookieHeader, COOKIE); // never a `\s*` regex, see cookies.ts
  if (!value) return false;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return false;
  try {
    const key = await getSigningKey(env);
    const ok = await crypto.subtle.verify("HMAC", key, unb64(sig.replace(/-/g, "+").replace(/_/g, "/")), strToBuf(payload));
    if (!ok) return false;
    const claims = JSON.parse(new TextDecoder().decode(unb64(payload.replace(/-/g, "+").replace(/_/g, "/")))) as { exp: number; gen?: unknown };
    if (claims.exp <= Math.floor(Date.now() / 1000)) return false;
    // Strict equality, and that is load-bearing rather than incidental. A token without a `gen`
    // claim is rejected, because `undefined === 0` is false: a token the generation cannot revoke
    // must not be valid at all.
    //
    // `claims.gen ?? 0` would read like a courtesy and make every such token valid until someone
    // happens to log out. There is a test that forges one and expects a 401.
    return claims.gen === (await sessionGeneration(env));
  } catch { return false; }
}
// `__Host-`, so no other host under the same site can plant an admin session: a browser takes a
// cookie with that prefix only from a secure origin of this exact host, and only with Secure,
// Path=/ and no Domain. Path has to be / for the prefix, which widens where the cookie is SENT (the
// panel is same-origin with the ingress). It is HttpOnly and SameSite=Strict, and a narrower path
// would not be a boundary: anything that can read /admin can fetch it.
const COOKIE: HostCookieName = "__Host-bs_admin";

export function sessionCookie(value: string): string {
  return `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL}`;
}
export function clearCookie(): string {
  return `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
}
