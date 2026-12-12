import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The seam. gate.spec.ts proves checkAccessKey sends only the key; branding.spec.ts proves the
// parameter name survives the trip. Neither can see the WIDGET posting `location.search` on page
// load, before any user action.
//
// So nothing here is mocked except the network. The widget mounts in key mode on a page whose
// query string carries a reset token, and the assertion is on the bytes that left the browser.
// Breaking revealIfKeyed, or calling checkAccessKey without the operator's parameter name,
// fails here and nowhere else.

vi.mock("../src/capture", () => ({ captureViewport: async () => null, burnPin: (c: unknown) => c, canvasToJpegBlob: vi.fn(), warmCapture: vi.fn() }));
vi.mock("../src/submit", () => ({ submitFeedback: vi.fn() }));

import { FeedbackWidget } from "../src/widget";

(globalThis as Record<string, unknown>).__WIDGET_VERSION__ = "2.0.0";

const HOSTILE = "https://example.com/reset?burnside=thekey&reset_token=SUPERSECRET&email=ada@example.com";

/** Records every request, answering widget-config with `keyParam` and the gate with ok. */
function stubNetwork(opts: { keyParam?: string; gateOk?: boolean } = {}) {
  const calls: { url: string; body?: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: typeof init?.body === "string" ? init.body : undefined });
    if (u.includes("/api/widget-config")) {
      return new Response(JSON.stringify({ removeBranding: false, tags: [], keyParam: opts.keyParam ?? "burnside" }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: opts.gateOk ?? true }), { status: 200 });
  }));
  return calls;
}

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const gateCall = (calls: { url: string; body?: string }[]) => calls.find((c) => c.url.includes("/api/gate"));

beforeEach(() => {
  document.body.innerHTML = "";
  sessionStorage.clear();
  Object.defineProperty(window, "location", { value: new URL(HOSTILE), writable: true });
});
afterEach(() => { vi.unstubAllGlobals(); document.querySelector("[data-burnside-steps]")?.remove(); });

const mountKeyMode = async () => {
  const w = new FeedbackWidget({ projectId: "acme", relay: "https://r.example.com", mode: "key" }, () => []);
  w.mount();
  await flush();
  return w;
};

describe("key mode does not post the page's query string", () => {
  it("sends the key value and nothing else from the URL", async () => {
    const calls = stubNetwork();
    await mountKeyMode();
    const gate = gateCall(calls);
    expect(gate, "no gate call was made at all").toBeDefined();
    expect(JSON.parse(gate!.body!)).toEqual({ projectId: "acme", key: "thekey" });
  });

  // Asserted on the raw bytes, not the parsed object: a body that adds `key` while still sending
  // the whole `query` satisfies every assertion above and leaks the page's whole query string.
  it("puts no other parameter's value on the wire", async () => {
    const calls = stubNetwork();
    await mountKeyMode();
    for (const call of calls) {
      expect(call.body ?? "", `${call.url} carried the page's secrets`).not.toContain("SUPERSECRET");
      expect(call.body ?? "", `${call.url} carried the visitor's email`).not.toContain("ada@example.com");
    }
  });

  // The query string is a GET-visible surface too: the config request must not carry it either.
  it("does not smuggle the query string into a request URL", async () => {
    const calls = stubNetwork();
    await mountKeyMode();
    for (const call of calls) {
      expect(call.url, "a request URL carried the page's secrets").not.toContain("SUPERSECRET");
    }
  });

  // The break: gating before the parameter name is known. It fails closed, which is
  // indistinguishable from a wrong key and is the harder failure to diagnose.
  it("learns the operator's parameter name before gating, not after", async () => {
    Object.defineProperty(window, "location", {
      value: new URL("https://example.com/p?letmein=thekey&reset_token=SUPERSECRET"), writable: true,
    });
    const calls = stubNetwork({ keyParam: "letmein" });
    await mountKeyMode();
    expect(JSON.parse(gateCall(calls)!.body!)).toEqual({ projectId: "acme", key: "thekey" });
  });

  it("reveals the rail when the gate says yes", async () => {
    stubNetwork({ gateOk: true });
    await mountKeyMode();
    expect((document.querySelector("[data-burnside-steps]") as HTMLElement).style.display).not.toBe("none");
  });

  it("stays hidden when the gate says no", async () => {
    stubNetwork({ gateOk: false });
    await mountKeyMode();
    expect((document.querySelector("[data-burnside-steps]") as HTMLElement).style.display).toBe("none");
  });

  // No query string means no reason to contact the relay at all.
  it("makes no request whatsoever on a page with no query string", async () => {
    Object.defineProperty(window, "location", { value: new URL("https://example.com/plain"), writable: true });
    const calls = stubNetwork();
    await mountKeyMode();
    expect(calls, "contacted the relay on a page that could not possibly carry a key").toEqual([]);
  });
});
