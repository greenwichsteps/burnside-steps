import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { checkAccessKey } from "../src/gate";
import type { WidgetConfig } from "../src/types";

const config: WidgetConfig = { projectId: "acme", relay: "https://r.example.com", mode: "key" };

beforeEach(() => { Object.defineProperty(window, "location", { value: new URL("https://example.com/p?burnside=k"), writable: true }); });
afterEach(() => vi.unstubAllGlobals());

describe("checkAccessKey", () => {
  // Sending `query: location.search` would send the host page's ENTIRE query string, on page
  // load, before any user action, to a third party that reads one parameter and throws the rest
  // away. Every reset token, magic link and session id on the customer's page would go with it.
  // The widget extracts the one value the relay actually needs.
  it("POSTs only the key value, never the query string it came from", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await checkAccessKey(config, "burnside")).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://r.example.com/api/gate");
    expect(JSON.parse(init.body as string)).toEqual({ projectId: "acme", key: "k" });
  });

  // The break this catches, and the reason it asserts on the raw body rather than the parsed
  // object: a body that adds `key` while still sending the whole `query` looks right in every test
  // that only checks `key`, and leaks the page's whole query string.
  it("sends nothing else from the page's query string", async () => {
    Object.defineProperty(window, "location", {
      value: new URL("https://example.com/p?burnside=k&reset_token=SUPERSECRET&email=ada@example.com"), writable: true,
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await checkAccessKey(config, "burnside");
    const body = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string;
    expect(body).not.toContain("SUPERSECRET");
    expect(body).not.toContain("ada@example.com");
    expect(body).not.toContain("reset_token");
  });

  it("reads the operator's own parameter name", async () => {
    Object.defineProperty(window, "location", { value: new URL("https://example.com/p?letmein=v"), writable: true });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await checkAccessKey(config, "letmein");
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string))
      .toEqual({ projectId: "acme", key: "v" });
  });

  it("sends an empty key when the parameter is absent, rather than omitting the field", async () => {
    Object.defineProperty(window, "location", { value: new URL("https://example.com/p?other=1"), writable: true });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await checkAccessKey(config, "burnside");
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string))
      .toEqual({ projectId: "acme", key: "" });
  });
  it("returns false on ok:false", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 200 })));
    expect(await checkAccessKey(config, "burnside")).toBe(false);
  });
  it("returns false on a non-2xx response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("no", { status: 403 })));
    expect(await checkAccessKey(config, "burnside")).toBe(false);
  });
  it("returns false on a network error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    expect(await checkAccessKey(config, "burnside")).toBe(false);
  });
  it("returns false on a malformed/non-JSON body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json", { status: 200 })));
    expect(await checkAccessKey(config, "burnside")).toBe(false);
  });
  it("returns false when ok is the string \"true\" rather than the boolean true", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: "true" }), { status: 200 })));
    expect(await checkAccessKey(config, "burnside")).toBe(false);
  });
  it("returns false when ok is missing from the body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 200 })));
    expect(await checkAccessKey(config, "burnside")).toBe(false);
  });
  it("returns false when the abort timeout fires before the request settles", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }));
      vi.stubGlobal("fetch", fetchMock);
      const promise = checkAccessKey(config, "burnside", 5000);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await promise).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
