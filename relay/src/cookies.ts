/**
 * The one place this Worker reads a cookie from a request.
 *
 * A name is only a `__Host-` name if browsers treat it as one, and they apply the prefix rules to a
 * name that STARTS with "__Host-" and nothing else. Chrome stores a cookie whose name begins with a
 * Unicode space, U+00A0 say, as an ordinary cookie: a sibling host may set it with a Domain and a
 * longer Path, and the browser sends it ahead of the real one. Skipping `\s*` after each ";" is the
 * trap: in JavaScript `\s` matches U+00A0, so the planted value reads as the prefixed cookie and
 * the prefix protects nothing.
 *
 * So a pair is found only after ";" and optional SP or HTAB, the separator RFC 6265 section 4.2.1
 * allows, and the name must match exactly. Any copy of this parser must match it exactly: one that
 * drifts reopens this bypass there while it is closed here.
 */

/** A name a browser takes only from this host, from an origin it treats as secure (https, and
 *  http://localhost in current Chrome and Firefox but not Safari), with Path=/ and no Domain. */
export type HostCookieName = `__Host-${string}`;

/** The first non-empty value of cookie `name` in a Cookie header, or null. */
export function readCookie(header: string | null | undefined, name: HostCookieName): string | null {
  for (const part of (header ?? "").split(";")) {
    const pair = part.replace(/^[ \t]+/, "");
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair.slice(name.length + 1);
  }
  return null;
}
