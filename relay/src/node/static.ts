import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { compressedBody, negotiate, varies } from "./compression";
import { resolve, extname, join, sep, basename } from "node:path";
import { Readable } from "node:stream";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
// `immutable` is a promise about a URL, not about a file type, and only a content-addressed name
// can keep it: widget-<version>.<hash>.js changes its name whenever its bytes change, so a cached
// copy is never stale. Everything else here is a ROLLING url whose bytes change under a stable
// name -- widget.js and admin/app.js both do -- and serving those `max-age=31536000, immutable`
// would mean a security fix could not reach an already-installed browser for a year. There is no
// revalidation on an immutable response; the browser simply does not ask.
const IMMUTABLE_NAME = /^widget-[\w.-]+\.js$/;
// Short enough that a fix propagates in about a minute, with revalidation so the bytes are only
// re-sent when they actually changed.
const ROLLING_CACHE = new Set([".js", ".css"]);

// Re-exported so the server and its tests have one import for the static path.
export { resetCompressionCache, compressionMisses } from "./compression";

/** @param acceptEncoding the request's Accept-Encoding, or undefined to serve uncompressed. */
export async function serveStatic(pathname: string, publicDir: string, acceptEncoding?: string): Promise<Response> {
  const base = resolve(publicDir);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname); // throws URIError on a malformed %-escape
  } catch {
    return new Response("Not found", { status: 404 });
  }
  let target = resolve(publicDir, "." + decoded);
  if (target !== base && !target.startsWith(base + sep)) return new Response("Not found", { status: 404 });

  let info: { isDirectory(): boolean; mtimeMs: number; size: number };
  try {
    info = await stat(target);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (info.isDirectory()) {
    target = join(target, "index.html");
    try {
      info = await stat(target);
    } catch {
      return new Response("Not found", { status: 404 });
    }
  }

  const ext = extname(target);
  // Framing + sniffing protection on the self-host admin panel and assets. A Workers Assets
  // deployment gets the same through the _headers file relay/scripts/copy-assets.mjs writes.
  const headers: Record<string, string> = {
    "Content-Type": TYPES[ext] ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    // Everything is same-origin: no page the relay serves loads a script, stylesheet, font or image
    // from another host, so 'self' costs nothing and an injected string cannot execute. The admin
    // panel builds every screen by concatenating into innerHTML, on pages holding a session cookie,
    // and this is the only control that does not depend on every one of those sinks remembering
    // something.
    //
    // 'unsafe-inline' for STYLE only, and knowingly: inline style attributes are used throughout and
    // cannot be hashed. An inline style cannot execute; an inline script can, and none are allowed.
    //
    // Referrer-Policy and Permissions-Policy ride along, as in relay/scripts/copy-assets.mjs's
    // _headers and the Worker's own responses (src/index.ts).
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  };
  const name = basename(target);
  if (IMMUTABLE_NAME.test(name)) headers["Cache-Control"] = "public, max-age=31536000, immutable";
  else if (ROLLING_CACHE.has(ext)) headers["Cache-Control"] = "public, max-age=60, must-revalidate";

  // The widget is loaded cross-origin by every customer, and Subresource Integrity requires
  // crossorigin="anonymous", which requires this header. Without it the SRI hash published in
  // widget-manifest.json cannot be used at all -- the script simply fails to load. Scoped to the
  // widget files: nothing else here is meant to be fetched by another origin.
  if (name === "widget.js" || IMMUTABLE_NAME.test(name) || name === "widget-manifest.json") {
    headers["Access-Control-Allow-Origin"] = "*";
  }
  // `Vary` goes on every compressible response, not only the compressed ones: a
  // shared cache that stored an identity body under a key with no Vary would hand it to a client
  // that asked for brotli, and vice versa, which is a broken page rather than a slow one.
  if (varies(ext)) headers["Vary"] = "Accept-Encoding";

  const enc = negotiate(acceptEncoding, ext);
  if (enc) {
    const body = await compressedBody(target, info.mtimeMs, info.size, enc);
    if (body) {
      headers["Content-Encoding"] = enc;
      return new Response(body, { status: 200, headers });
    }
  }
  return new Response(Readable.toWeb(createReadStream(target)), { status: 200, headers });
}
