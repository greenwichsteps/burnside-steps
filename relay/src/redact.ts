// The widget submits `location.href` verbatim. issue-fields.ts's stripKeyParam deletes exactly
// one parameter: the project's own access key. Without this file everything else passes through,
// so a visitor filing feedback from `/reset?token=…&email=…` hands every watcher of that tracker a
// working password-reset link for a real person, permanently.
//
// The people exposed are not our users. They are our customers' end users, who never chose
// Burnside and cannot opt out of it, which is why this is stricter than it would be for data an
// operator supplied about themselves.

/** What a redacted value is replaced with. Deliberately free of characters URL encoding would
 *  mangle, so the result stays readable as a URL rather than becoming %5B…%5D. */
export const REDACTED = "REDACTED";

/**
 * Parameter names whose value is never useful context and is often a credential.
 *
 * Two rules run, not one, because either alone leaves a hole the other closes. This list catches
 * SHORT values a length threshold never would -- `?otp=482915`, `?email=a@b.com` -- and the
 * length rule below catches the names nobody thought of. A denylist is a floor, never a ceiling.
 */
const SENSITIVE = new Set([
  "token", "access_token", "id_token", "refresh_token", "auth", "authorization",
  "code", "key", "apikey", "api_key", "secret", "client_secret",
  "password", "passwd", "pwd", "session", "sessionid", "sid", "sig", "signature",
  "email", "otp", "state", "nonce",
]);

/**
 * Any value at least this long is redacted whatever it is called. A credential worth stealing is
 * long; a value this long is rarely the human-readable context an operator wanted.
 */
const LONG_VALUE = 32;

/**
 * Names are compared without case, "_" or "-", so `accessToken`, `access-token` and
 * `ACCESS_TOKEN` all match `access_token`. Applied to the operator's own names too.
 */
const norm = (name: string) => name.toLowerCase().replace(/[-_]/g, "");
const SENSITIVE_NORM = new Set([...SENSITIVE].map(norm));

/**
 * Words that make a name sensitive wherever they sit in it. Rails' Devise sends
 * `reset_password_token`, `invitation_token` and `confirmation_token`, 20 characters long: the
 * whole-name list above misses them and the length rule starts at 32, so without this a visitor
 * reporting from Devise's new-password page files a working reset link for their own account.
 * Only words that are always a credential are here -- "auth" would take "author", "key" would
 * take "keyword".
 */
const SENSITIVE_PARTS = ["token", "password", "passwd", "secret", "apikey", "credential"];
const sensitiveName = (name: string, extra: ReadonlySet<string>) => {
  const n = norm(name);
  return SENSITIVE_NORM.has(n) || extra.has(n) || SENSITIVE_PARTS.some((p) => n.includes(p));
};

/**
 * In logged JSON these three are far more often an error code ("ERR_BAD_REQUEST"), a UI state or
 * a translation key than a secret, and removing them costs the issue its diagnostics. In
 * an ADDRESS they stay sensitive: an OAuth callback's `code` and `state` are exactly the secrets.
 */
const NOT_SENSITIVE_IN_JSON = new Set(["code", "state", "key"]);
/**
 * And only when the value looks like a diagnostic: a word-like name ("ERR_BAD_REQUEST",
 * "auth/user-not-found", "checkout.cta") with at most three digits. An OAuth code, a hex state or
 * an API key has a digit-heavy or opaque shape and is still redacted.
 */
const looksDiagnostic = (v: string) => /^[A-Za-z][A-Za-z0-9_.:/-]{0,39}$/.test(v) && (v.match(/\d/g)?.length ?? 0) <= 3
  // A key's body is a long unbroken run of letters and digits ("sk_live_51HxAbCd…"); no code is.
  && !/[A-Za-z0-9]{16,}/.test(v);

const shouldRedact = (name: string, value: string, extra: ReadonlySet<string>) =>
  sensitiveName(name, extra) || value.length >= LONG_VALUE;

function scrubParams(search: string, extra: ReadonlySet<string>): string {
  const params = new URLSearchParams(search);
  // Collected before mutating rather than iterated in place: set() during iteration is undefined
  // behavior, and forEach rather than spread because the Workers runtime's URLSearchParams is
  // typed without Symbol.iterator, so `[...params]` does not compile against @cloudflare/workers-types.
  const names: string[] = [];
  params.forEach((value, name) => { if (shouldRedact(name, value, extra)) names.push(name); });
  for (const name of names) params.set(name, REDACTED);
  const touched = names.length > 0;
  // Only re-serialize when something changed: URLSearchParams normalizes encoding, and rewriting
  // an untouched query string would alter URLs this has no business altering.
  return touched ? params.toString() : search;
}

/**
 * Redact the parts of a URL that can carry a credential, keeping the parts that say where the
 * visitor was.
 *
 * The path is deliberately untouched. Blog slugs and title-derived paths routinely run past any
 * sensible length threshold, so redacting long path segments would destroy the one field that
 * says WHICH page in order to catch a vector far rarer than the query string. A credential in a
 * path segment is a known and accepted gap.
 */
export function scrubUrl(raw: string, extraParams: readonly string[] = []): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    // Not a URL in any form. issue-fields.ts's pathOf falls back to the raw string for these
    // too, so there is no cleaned form to fall back to -- and throwing here would 500 the submit
    // path.
    return raw;
  }
  const extra = new Set(extraParams.map(norm));

  // A credential sitting in the authority. Rare, and URL.toString() reproduces it faithfully.
  u.username = "";
  u.password = "";

  if (u.search) u.search = scrubParams(u.search.slice(1), extra);

  // The fragment matters more than it looks: OAuth's implicit flow returns access_token and
  // id_token in the hash, not the query string, so a scrubber that only reads searchParams
  // misses the single likeliest place to find a live token.
  if (u.hash.length > 1) {
    const hash = u.hash.slice(1);
    // A hash-routed app puts its own query string after the route: "#/reset?token=…". Read whole,
    // the first name would parse as "/reset?token" and the token would survive (and the route be
    // mangled). Only what follows the "?" is parameters.
    // The part before the "?" gets the whole-fragment rules too, so a fragment that is parameters
    // and merely contains a "?" later ("#access_token=…&x=1?y") is still scrubbed.
    // A route ("/settings/…", or a hashbang's "!/…") is a page path, which this function
    // leaves alone however long it is; the length rule is for opaque values that aren't paths.
    const part = (h: string) => (h.includes("=") ? scrubParams(h, extra) : /^!?\//.test(h) || h.length < LONG_VALUE ? h : REDACTED);
    const q = hash.indexOf("?");
    u.hash = q >= 0 ? `${part(hash.slice(0, q))}?${scrubParams(hash.slice(q + 1), extra)}` : part(hash);
  }
  return u.toString();
}

// Bounded on both sides so it cannot swallow the punctuation that follows a URL in prose: a
// trailing `,` or `.` is far more likely to be a sentence than part of the target. Backtracking
// is bounded by the character class, which excludes whitespace and the delimiters below.
// ws(s) too, the other scheme a page logs with a token in the query string.
const URL_IN_TEXT = /(?:https?|wss?):\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/gi;

// What a page logs that is not a full address. Each one is matched by NAME, the same
// denylist as above plus the operator's own, so ordinary text ("width=1280") is never touched:
//  - name=value after "?", "&" or "#", as in a relative "/reset?otp=482915";
//  - "Bearer <token>" and "Basic <credentials>", an Authorization header logged as text;
//  - "name":"value" in logged JSON, which console-buffer.ts makes of every object argument.
const PARAM_IN_TEXT = /([?&#;])([A-Za-z_][\w.-]*)=([^&\s"'#;,)}\]]+)/g;
// After an Authorization header, any value of 8 characters or more. In other text, only a value
// that looks like a credential: 16 characters or more with a digit in it, since "Basic
// membership" on a pricing page is not one and a real token nearly always has digits.
const AUTH_HEADER = /(\bauthorization["']?\s*[:=]\s*["']?)(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const AUTH_IN_TEXT = /\b(Bearer|Basic)\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/g;
const JSON_PAIR = /"([A-Za-z_][\w.-]*)"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g;
// A secret logged as a JSON number, such as a one-time code.
const JSON_NUMBER = /"([A-Za-z_][\w.-]*)"(\s*:\s*)(\d{4,})(?=\s*[,}\]])/g;

/**
 * Scrub every URL that appears inside free text.
 *
 * console-buffer.ts captures the host page's own console output verbatim, and a page that logs
 * location.href on navigation puts the whole URL, query string included, into the issue body --
 * a route around any amount of care taken over the `url` field itself.
 */
export function scrubText(text: string, extraParams: readonly string[] = []): string {
  const extra = new Set(extraParams.map(norm));
  const named = (name: string) => sensitiveName(name, extra);
  // In JSON, the three names that are usually diagnostics are kept, unless the operator named them.
  const exempt = (name: string, value: string) => NOT_SENSITIVE_IN_JSON.has(norm(name)) && !extra.has(norm(name)) && looksDiagnostic(value);
  const namedInJson = (name: string, value: string) => named(name) && !exempt(name, value);
  return text
    .replace(URL_IN_TEXT, (m) => scrubUrl(m, extraParams))
    .replace(PARAM_IN_TEXT, (m, sep: string, name: string, value: string) => (named(name) && value !== REDACTED ? `${sep}${name}=${REDACTED}` : m))
    .replace(AUTH_HEADER, (_m, lead: string, scheme: string) => `${lead}${scheme} ${REDACTED}`)
    .replace(AUTH_IN_TEXT, (_m, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(JSON_PAIR, (m, name: string, colon: string, value: string) => (namedInJson(name, value) ? `"${name}"${colon}"${REDACTED}"` : m))
    // A number is never "diagnostic-looking" for an exempt name: four or more digits is a code.
    .replace(JSON_NUMBER, (m, name: string, colon: string) => (named(name) ? `"${name}"${colon}"${REDACTED}"` : m));
}
