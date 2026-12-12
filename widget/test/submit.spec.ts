import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { submitFeedback } from "../src/submit";
import type { WidgetConfig, SubmitMeta } from "../src/types";

const config: WidgetConfig = { projectId: "acme", relay: "https://r.example.com", mode: "on" };
const meta: SubmitMeta = { projectId: "acme", title: "bug", url: "https://example.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0" };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("submitFeedback in dry-run", () => {
  // The whole point of dry-run is that nothing leaves the browser. Gating inside
  // submitFeedback rather than at the call site means there is exactly one place that
  // can ever reach the relay, so no future caller can bypass it by accident.
  it("makes no network request at all", async () => {
    const res = await submitFeedback({ ...config, dryRun: true }, meta, null);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.ok).toBe(true);
  });

  it("does not send even when there is a screenshot to upload", async () => {
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    await submitFeedback({ ...config, dryRun: true }, meta, blob);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns no issueUrl, because no issue exists", async () => {
    const res = await submitFeedback({ ...config, dryRun: true }, meta, null);
    expect(res).toEqual({ ok: true });
  });
});

describe("submitFeedback", () => {
  it("POSTs multipart to /api/submit and returns issueUrl", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, issueUrl: "https://linear.app/x/ENG-1" }), { status: 200 }));
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    const res = await submitFeedback(config, meta, blob);
    expect(res).toEqual({ ok: true, issueUrl: "https://linear.app/x/ENG-1" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://r.example.com/api/submit");
    expect((init as RequestInit).method).toBe("POST");
    const body = (init as RequestInit).body as FormData;
    expect(body.get("meta")).toBe(JSON.stringify(meta));
    expect(body.get("screenshot")).toBeInstanceOf(Blob);
  });

  it("omits the screenshot part when null", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await submitFeedback(config, meta, null);
    const body = (fetchMock.mock.calls[0]![1] as RequestInit).body as FormData;
    expect(body.get("screenshot")).toBeNull();
  });

  it("maps a non-200 to an error result", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: "rate limited" }), { status: 429 }));
    const res = await submitFeedback(config, meta, null);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("rate limited");
  });

  it("maps a network throw to an error result", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const res = await submitFeedback(config, meta, null);
    expect(res.ok).toBe(false);
  });
});
