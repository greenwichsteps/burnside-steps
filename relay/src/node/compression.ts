import { readFile } from "node:fs/promises";
import { brotliCompress, gzip, constants } from "node:zlib";

/**
 * Compressed static responses for the Node self-host.
 *
 * Uncompressed, the embed goes over the wire at several times its brotli size. Neither nginx nor
 * Caddy compresses by default, so without this the deployment the docs describe would serve that
 * multiple on the customer's production traffic, on every page view of every page carrying the
 * widget.
 */

/** Text formats worth compressing. A PNG or a woff2 is already compressed; recompressing spends
 *  CPU to make the file marginally bigger. */
const COMPRESSIBLE = new Set([".js", ".css", ".html", ".json", ".svg"]);

/**
 * Above this, stream it uncompressed. Compressing means holding the whole file and its compressed
 * copy in memory, and this is a single process that also serves the API.
 */
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * Compressed bodies, keyed by path, mtime and encoding.
 *
 * These files change on deploy and never in between, so compressing per request would spend CPU
 * producing the same bytes over and over. Caching also buys the quality: a one-off brotli at 9
 * rather than the low setting an on-the-fly compressor has to use to stay cheap.
 *
 * The mtime is in the key because a deploy replaces the file under the same name, and a cache
 * keyed on the path alone would serve the old bytes until the process restarted.
 */
const MAX_ENTRIES = 32;
const cache = new Map<string, Uint8Array<ArrayBuffer>>();
let misses = 0;

/** Test seams: module state, so a suite sharing a process can clear it and measure it. */
export function resetCompressionCache(): void { cache.clear(); misses = 0; }
export function compressionMisses(): number { return misses; }

export type Encoding = "br" | "gzip";

/**
 * Brotli when offered, gzip otherwise, nothing when neither is. No q-value parsing: a client that
 * ranks gzip above brotli is welcome to its preference in principle, but every browser that sends
 * both prefers brotli in practice, and a wrong guess here costs a few kilobytes rather than
 * correctness.
 */
export function negotiate(acceptEncoding: string | undefined, ext: string): Encoding | null {
  if (!acceptEncoding || !COMPRESSIBLE.has(ext)) return null;
  const accepted = acceptEncoding.toLowerCase();
  if (/(^|[,\s])br($|[;,\s])/.test(accepted)) return "br";
  if (/(^|[,\s])gzip($|[;,\s])/.test(accepted)) return "gzip";
  return null;
}

/** Whether a response for this extension must carry `Vary: Accept-Encoding`. */
export function varies(ext: string): boolean {
  return COMPRESSIBLE.has(ext);
}

const compress = (enc: Encoding, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> =>
  new Promise((res, rej) => {
    const done = (err: Error | null, out: Uint8Array<ArrayBuffer>) => (err ? rej(err) : res(out));
    if (enc === "br") {
      brotliCompress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }, done);
    } else {
      gzip(data, { level: 9 }, done);
    }
  });

/**
 * The compressed body for a file, or null when it is too large to be worth holding in memory.
 * @param target absolute path @param mtimeMs the file's modification time, part of the cache key
 */
export async function compressedBody(target: string, mtimeMs: number, size: number, enc: Encoding): Promise<Uint8Array<ArrayBuffer> | null> {
  if (size > MAX_BYTES) return null;
  const key = `${target}\u0000${mtimeMs}\u0000${enc}`;
  const hit = cache.get(key);
  if (hit) return hit;

  misses++;
  const out = await compress(enc, await readFile(target));
  // Oldest-first eviction. A self-host serves a handful of files and this is a bound rather than a
  // policy; the entry it drops costs one compression to rebuild.
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, out);
  return out;
}
