import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

// Hard transport-layer body cap for the Node self-host. The app caps the bodies it reads (it counts
// the 8MB submit body as it streams, and refuses a screenshot over 5MB), but a route that read a
// body without its own cap would let a single unauthenticated request stream an unbounded body
// into memory and OOM the process. This bounds every request regardless.
const MAX_BODY_BYTES = 16 * 1024 * 1024;

function cappedBody(req: IncomingMessage, maxBytes: number): ReadableStream<Uint8Array> {
  const reader = (Readable.toWeb(req) as ReadableStream<Uint8Array>).getReader();
  let total = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        total += value.byteLength;
        if (total > maxBytes) { req.destroy(); controller.error(new Error("request body exceeds limit")); return; }
        controller.enqueue(value);
      } catch (e) { controller.error(e as Error); }
    },
    cancel(reason) { void reader.cancel(reason); req.destroy(); },
  });
}

/**
 * The proxies whose X-Forwarded-For the relay believes, from TRUSTED_PROXIES: exact addresses
 * (IPv4 or IPv6) and IPv4 ranges such as 172.18.0.0/16. Empty means none, which is the default:
 * the socket address is the client.
 */
export type TrustedProxies = readonly ((ip: string) => boolean)[];

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipv4Number = (ip: string): number | null => {
  const m = IPV4.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]! : null;
};
const isIpv6 = (ip: string): boolean => {
  if (!ip.includes(":") || !/^[0-9a-f:.]+$/i.test(ip)) return false;
  try { new URL(`http://[${ip}]/`); return true; } catch { return false; }
};
/** An IPv4-mapped IPv6 address (how Node reports IPv4 on a dual-stack socket) as its IPv4. */
const normalize = (ip: string): string => ip.trim().toLowerCase().replace(/^::ffff:(\d{1,3}(\.\d{1,3}){3})$/, "$1");
const isIp = (ip: string): boolean => ipv4Number(ip) !== null || isIpv6(ip);

export function parseTrustedProxies(raw: string | undefined): TrustedProxies {
  const out: ((ip: string) => boolean)[] = [];
  for (const entry of (raw ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
    const range = /^(.+)\/(\d{1,2})$/.exec(entry);
    if (range) {
      const base = ipv4Number(range[1]!);
      const bits = Number(range[2]);
      if (base === null || bits > 32) throw new Error(`TRUSTED_PROXIES: "${entry}" is not an IPv4 range like 172.18.0.0/16`);
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      out.push((ip) => { const n = ipv4Number(ip); return n !== null && ((n & mask) >>> 0) === ((base & mask) >>> 0); });
      continue;
    }
    const addr = normalize(entry);
    if (!isIp(addr)) throw new Error(`TRUSTED_PROXIES: "${entry}" is not an IP address or IPv4 range`);
    out.push((ip) => ip === addr);
  }
  return out;
}

/**
 * The client address. The socket's, unless the socket is a trusted proxy: then X-Forwarded-For,
 * read from the right, skipping trusted hops, so the first untrusted address is the one the
 * outermost trusted proxy saw. Anything a visitor prepended is to the left of it and never read.
 */
function clientIp(socketIp: string | undefined, xff: string | null, trusted: TrustedProxies): string | undefined {
  if (!socketIp) return undefined;
  const socket = normalize(socketIp);
  const isTrusted = (ip: string) => trusted.some((t) => t(ip));
  if (!trusted.length || !isTrusted(socket) || !xff) return socket;
  const hops = xff.split(",").map(normalize).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i]!;
    if (!isIp(hop)) return socket;
    if (!isTrusted(hop)) return hop;
  }
  return socket;
}

export function toRequest(req: IncomingMessage, baseUrl: string, trusted: TrustedProxies = []): Request {
  const url = new URL(req.url ?? "/", baseUrl);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  // Node self-host sits behind no Cloudflare proxy, so a client-supplied CF-Connecting-IP is
  // untrusted: absent, every request collapses to one rate-limit bucket (lockout DoS); spoofed,
  // limiters are bypassed. Set it authoritatively from the real socket address.
  // Behind a proxy named in TRUSTED_PROXIES, the visitor's address comes from that proxy's
  // X-Forwarded-For instead (see clientIp).
  const remoteIp = clientIp(req.socket?.remoteAddress, headers.get("X-Forwarded-For"), trusted);
  if (remoteIp) headers.set("CF-Connecting-IP", remoteIp);
  else headers.delete("CF-Connecting-IP");
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (hasBody) {
    init.body = cappedBody(req, MAX_BODY_BYTES);
    init.duplex = "half";
  }
  return new Request(url.toString(), init);
}

export async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (!response.body) {
    res.end();
    return;
  }
  const source = Readable.fromWeb(response.body);
  await new Promise<void>((resolve, reject) => {
    res.on("finish", () => resolve());
    res.on("error", (err: unknown) => reject(err));
    source.on("error", (err: unknown) => reject(err));
    source.pipe(res);
  });
}
