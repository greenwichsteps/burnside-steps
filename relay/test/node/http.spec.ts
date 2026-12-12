import { describe, it, expect } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { toRequest, writeResponse, parseTrustedProxies } from "../../src/node/http";

describe("toRequest", () => {
  it("maps method, absolute url (from base), and headers", () => {
    const fake = { method: "GET", url: "/api/widget-config?project=demo", headers: { host: "internal:8787", origin: "https://ok.com" } } as unknown as IncomingMessage;
    const request = toRequest(fake, "https://relay.example.com");
    expect(request.method).toBe("GET");
    expect(new URL(request.url).origin).toBe("https://relay.example.com");
    expect(new URL(request.url).pathname).toBe("/api/widget-config");
    expect(new URL(request.url).searchParams.get("project")).toBe("demo");
    expect(request.headers.get("Origin")).toBe("https://ok.com");
  });
  it("sets CF-Connecting-IP from the socket, overriding any client-supplied value", () => {
    const fake = { method: "GET", url: "/x", headers: { host: "h", "cf-connecting-ip": "9.9.9.9" }, socket: { remoteAddress: "1.2.3.4" } } as unknown as IncomingMessage;
    expect(toRequest(fake, "https://relay.example.com").headers.get("CF-Connecting-IP")).toBe("1.2.3.4");
  });
  it("drops a client-supplied CF-Connecting-IP when the socket has no address", () => {
    const fake = { method: "GET", url: "/x", headers: { host: "h", "cf-connecting-ip": "9.9.9.9" }, socket: {} } as unknown as IncomingMessage;
    expect(toRequest(fake, "https://relay.example.com").headers.get("CF-Connecting-IP")).toBeNull();
  });
});

// Behind nginx or Caddy every request's socket address is the proxy's, so all visitors would
// share one per-IP bucket (5 submits and 5 logins a minute, for everyone). TRUSTED_PROXIES names
// the proxies; only a request whose socket IS one of them has X-Forwarded-For read, from the
// right, skipping trusted hops, so a visitor cannot pick their own bucket by sending the header.
describe("the client address behind a trusted proxy", () => {
  const ip = (remote: string | undefined, xff: string | undefined, trusted: string) => {
    const headers: Record<string, string> = { host: "h" };
    if (xff !== undefined) headers["x-forwarded-for"] = xff;
    const fake = { method: "GET", url: "/x", headers, socket: remote ? { remoteAddress: remote } : {} } as unknown as IncomingMessage;
    return toRequest(fake, "https://relay.example.com", parseTrustedProxies(trusted)).headers.get("CF-Connecting-IP");
  };

  it("ignores X-Forwarded-For when no proxy is trusted", () => {
    expect(ip("1.2.3.4", "9.9.9.9", "")).toBe("1.2.3.4");
  });
  it("ignores X-Forwarded-For from a socket that is not a trusted proxy", () => {
    expect(ip("1.2.3.4", "9.9.9.9", "127.0.0.1")).toBe("1.2.3.4");
  });
  it("reads the visitor from a trusted proxy's X-Forwarded-For", () => {
    expect(ip("127.0.0.1", "203.0.113.7", "127.0.0.1")).toBe("203.0.113.7");
  });
  it("takes the address the proxy saw, not one the visitor prepended", () => {
    expect(ip("127.0.0.1", "6.6.6.6, 203.0.113.7", "127.0.0.1")).toBe("203.0.113.7");
  });
  it("skips trusted hops in a chain of proxies", () => {
    expect(ip("127.0.0.1", "203.0.113.7, 10.0.0.2", "127.0.0.1, 10.0.0.2")).toBe("203.0.113.7");
  });
  it("matches an IPv4 range, as Docker gives a proxy container a changing address", () => {
    expect(ip("172.18.0.5", "203.0.113.7", "172.18.0.0/16")).toBe("203.0.113.7");
    expect(ip("172.19.0.5", "203.0.113.7", "172.18.0.0/16")).toBe("172.19.0.5");
  });
  it("treats an IPv4-mapped IPv6 socket address as the IPv4 it is", () => {
    expect(ip("::ffff:127.0.0.1", "203.0.113.7", "127.0.0.1")).toBe("203.0.113.7");
  });
  it("trusts IPv6 loopback when named", () => {
    expect(ip("::1", "2001:db8::7", "::1")).toBe("2001:db8::7");
  });
  it("falls back to the socket when a trusted proxy sends no header, or one that is not an address", () => {
    expect(ip("127.0.0.1", undefined, "127.0.0.1")).toBe("127.0.0.1");
    expect(ip("127.0.0.1", "not-an-ip", "127.0.0.1")).toBe("127.0.0.1");
  });
  it("refuses a TRUSTED_PROXIES entry that is not an address or IPv4 range", () => {
    expect(() => parseTrustedProxies("127.0.0.1, nginx")).toThrow(/TRUSTED_PROXIES/);
    expect(() => parseTrustedProxies("10.0.0.0/33")).toThrow(/TRUSTED_PROXIES/);
  });
});

describe("writeResponse", () => {
  it("writes status + headers and ends a bodyless response", async () => {
    const headers: Record<string, string> = {};
    let ended = false;
    const fake = {
      statusCode: 0,
      setHeader(n: string, v: string) { headers[n] = v; },
      end() { ended = true; },
      on() {},
    } as unknown as ServerResponse;
    await writeResponse(fake, new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "https://ok.com" } }));
    expect(fake.statusCode).toBe(204);
    expect(headers["access-control-allow-origin"] ?? headers["Access-Control-Allow-Origin"]).toBe("https://ok.com");
    expect(ended).toBe(true);
  });
});
