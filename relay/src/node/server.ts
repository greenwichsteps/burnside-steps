import type { Env } from "../types";
import type { Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import worker from "../index";
import { toRequest, writeResponse, type TrustedProxies } from "./http";
import { serveStatic } from "./static";
import { readFile } from "node:fs/promises";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

/**
 * The paths the worker answers, as wrangler.jsonc's run_worker_first lists them; everything else is
 * a file.
 */
function isApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/") || pathname.startsWith("/admin/api/") || pathname.startsWith("/admin/oauth/");
}

/**
 * What to send when a request handler throws.
 *
 * Logged, because otherwise a corrupt config.json, an EACCES on the shots directory or a disk-full
 * write is a 500 with no message, no stack and no path -- inside a container that
 * `restart: unless-stopped` keeps alive in exactly that state. req.method and req.url rather than
 * the parsed URL, because the URL parse is inside the try and is itself one of the things that can
 * throw; the query is cut off here, before anything is logged. No headers and no client address:
 * the operator needs to know WHICH request failed, not who sent it.
 *
 * The headersSent branch: writeResponse sets the status and headers, then pipes. Once the
 * first chunk flushes, `res.statusCode = 500` is a SILENT no-op -- 200 OK is already on the wire --
 * and `res.end("internal error")` appends that text to the partially-streamed body. The client
 * receives a well-formed HTTP 200 carrying truncated content with an error string glued to the end
 * of it, which is worse than an error, because it looks like success. The pinned
 * widget-<version>.<hash>.js is served immutable for a year, so one truncated read of it could pin
 * a corrupt widget into a visitor's cache on a customer's production site.
 *
 * Destroying the socket is the only honest answer once the headers are gone: the client sees an
 * aborted transfer and a body it will not treat as complete.
 */
export function failRequest(res: ServerResponse, err: unknown, meta: { method?: string; url?: string }): void {
  // The path, never the query: Linear's callback carries the sign-in's code and state in
  // it. And the error's stack rather than the error, because console.error prints an error's own
  // properties too, and Node's invalid-URL error keeps the whole URL it was given as `input`.
  const path = (meta.url ?? "").split(/[?#]/, 1)[0];
  const cause = err instanceof Error ? err.stack ?? `${err.name}: ${err.message}` : "a thrown non-Error value";
  console.error("[relay] unhandled request error", { method: meta.method, path }, cause);
  if (res.headersSent) {
    res.destroy(err instanceof Error ? err : undefined);
    return;
  }
  res.statusCode = 500;
  res.end("internal error");
}

/**
 * A self-hoster's own tab icon. The status page and the admin link /favicon.svg, and the build puts
 * our icon there; an operator who drops their own at `iconOverride` (DATA_DIR/favicon.svg) replaces
 * it without a rebuild, which on Docker is just a file in the ./data mount. Read per request, so a
 * swap needs no restart.
 *
 * Locked down because it is the operator's file served from the relay's own origin: opened directly,
 * an SVG is a document that can run script. `default-src 'none'` lets it draw and nothing else.
 */
async function operatorIcon(path: string | undefined): Promise<Response | null> {
  if (!path) return null;
  let body: Uint8Array<ArrayBuffer>;
  try { body = await readFile(path); } catch { return null; }
  return new Response(body, {
    headers: {
      "Content-Type": "image/svg+xml",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "Cache-Control": "no-cache",
    },
  });
}

export function createRelayServer(env: Env, opts: { publicBaseUrl: string; publicDir: string; iconOverride?: string; trustedProxies?: TrustedProxies }): Server {
  return createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", opts.publicBaseUrl);
        const response = isApiPath(url.pathname)
          ? await worker.fetch(toRequest(req, opts.publicBaseUrl, opts.trustedProxies), env, ctx)
          : (url.pathname === "/favicon.svg" && await operatorIcon(opts.iconOverride))
            || await serveStatic(url.pathname, opts.publicDir, req.headers["accept-encoding"] as string | undefined);
        await writeResponse(res, response);
      } catch (err) {
        failRequest(res, err, { method: req.method, url: req.url });
      }
    })();
  });
}
