/**
 * The project page checks the project id and each site address in the browser before
 * Save, with the rules the relay applies (relay/src/admin-api.ts), so a typo is caught on the
 * field rather than after a round trip.
 *
 * admin/ ships to browsers and does not import the relay, so the rules are mirrored here and
 * test/validate-parity.spec.ts runs one table of inputs through both. Each function returns the
 * relay's wire token, or null when the value is fine, so the sentence the operator reads comes
 * from MESSAGES whichever side caught it.
 */

const ID_TOKEN = "id must be [a-z0-9-]{1,40}";
const ORIGIN_TOKEN = "each origin must be a valid scheme://host[:port]";

export function projectIdProblem(id: string): string | null {
  return /^[a-z0-9-]{1,40}$/.test(id) ? null : ID_TOKEN;
}

/** An origin is exactly scheme://host[:port]: http(s), no path, query or trailing slash. */
export function originProblem(origin: string): string | null {
  if (origin.length > 253) return ORIGIN_TOKEN;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && u.origin === origin ? null : ORIGIN_TOKEN;
  } catch {
    return ORIGIN_TOKEN;
  }
}
