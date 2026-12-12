import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchTicket } from "../src/ticket";

// The submit ticket's own request. Everything here resolves to a ticket or to undefined:
// the submit goes out either way and the relay decides, so nothing on this path may throw or hang.
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const RELAY = "https://r.example.com";
const cfg = { relay: RELAY, projectId: "a b" };

describe("fetchTicket", () => {
  it("asks the ticket endpoint for this project, and returns the ticket", async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ nonce: "123.sig" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchTicket(cfg)).toBe("123.sig");
    expect(fetch.mock.calls[0]![0]).toBe(`${RELAY}/api/ticket?project=a%20b`);
  });

  // A deployment that signs no tickets answers {}; that is "no ticket", not a failure.
  it("returns undefined when the relay issues none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    expect(await fetchTicket(cfg)).toBeUndefined();
  });

  // A refused origin, a host's limiter, a failing relay. The submit goes out without a ticket,
  // and the relay decides.
  it.each([[403], [429], [500]])("returns undefined on a %i, rather than throwing", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ nonce: "123.sig" }), { status })));
    expect(await fetchTicket(cfg)).toBeUndefined();
  });

  it("returns undefined when the network fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await fetchTicket(cfg)).toBeUndefined();
  });

  // The value crosses a trust boundary: only a non-empty string is a ticket.
  it.each([[42], [""], [null], [{ x: 1 }]])("ignores a nonce of %j", async (nonce) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ nonce }), { status: 200 })));
    expect(await fetchTicket(cfg)).toBeUndefined();
  });

  // It sits in front of the report on the Send path, so a relay that never answers must not leave
  // the reporter watching "Submitting…" forever. Waits on the caller's own signal: a stub that
  // ignores the signal cannot tell a deadline from none.
  it("gives up at its deadline and resolves undefined", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const p = fetchTicket(cfg, 5000);
    let settled = false;
    void p.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled, "resolved before the deadline, so the timer is not what ends it").toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBeUndefined();
  });
});
