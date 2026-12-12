// Every outbound fetch carries a deadline. Without one, a hung upstream holds a Worker invocation
// until the platform kills it, and a hung destination outlives the widget's own 30s abort --
// telling the reporter "Timed out" about an issue that may well have been created.
//
// Driven through getDestination().submit(), the real entry point, rather than by poking each
// module: every one of these calls can be individually correct and collectively unbounded, so the
// check has to be the one that reaches all of them.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { DEFAULT_TENANT } from "../src/storage";
import { getDestination } from "../src/destinations";
import { invalidateConfigCache } from "../src/config-store";
import { API_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, INTERACTIVE_TIMEOUT_MS } from "../src/timeouts";
import type { Env, ProjectConfig, Meta, DestinationConfig } from "../src/types";

const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
const project = (destination?: DestinationConfig): ProjectConfig =>
  ({ teamId: "team-1", origins: [], ...(destination ? { destination } : {}) });

// Matches linear.spec.ts: no config store, so the Linear path takes LINEAR_TOKEN, the default
// tenant's stand-in when no connection is stored.
const LINEAR_ENV = { LINEAR_TOKEN: "lin_test", PROJECT_MAP: {} } as unknown as Env;

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  invalidateConfigCache();
  fetchMock = vi.fn(async () => new Response(JSON.stringify({
    html_url: "https://github.com/a/b/issues/1",
    web_url: "https://gitlab.com/a/b/-/issues/1",
    data: { issueCreate: { success: true, issue: { url: "https://linear.app/i/1" } } },
  }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const env = (): Env => ({
  PROJECT_MAP: {}, LINEAR_TOKEN: "lin_tok",
  CONFIG: fakeKV(Object.fromEntries(["linear", "github", "gitlab"].map((k) => [`integration:${k}`, JSON.stringify({ token: "tok" })]))),
} as unknown as Env);

function assertAllDeadlined() {
  expect(fetchMock.mock.calls.length, "no request went out, so this asserts nothing").toBeGreaterThan(0);
  for (const [url, init] of fetchMock.mock.calls as [string, RequestInit | undefined][]) {
    expect(init?.signal, `${url} went out with no deadline`).toBeInstanceOf(AbortSignal);
    expect((init!.signal as AbortSignal).aborted, `${url} was handed an already-aborted signal`).toBe(false);
  }
}

const DESTINATIONS: [string, DestinationConfig][] = [
  ["github", { kind: "github", owner: "acme", repo: "web" }],
  ["gitlab", { kind: "gitlab", projectId: "42" }],
];

describe("every outbound call carries a deadline", () => {
  it.each(DESTINATIONS)("%s", async (_name, destination) => {
    const p = project(destination);
    await getDestination(p)
      .submit({ env: env(), project: p, meta, screenshot: null, ua: null, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT })
      .catch(() => {}); // the shape of the response is another spec's problem; the init is this one's
    assertAllDeadlined();
  });

  // Driven directly rather than through getDestination, with the env shape linear.spec.ts uses: no
  // config store, so the token is LINEAR_TOKEN.
  it("linear, the default destination", async () => {
    const { submitToLinear } = await import("../src/linear");
    await submitToLinear(LINEAR_ENV, { teamId: "team-uuid", origins: [] }, meta, null, null, DEFAULT_TENANT).catch(() => {});
    assertAllDeadlined();
  });

  // The screenshot upload is a SECOND call on the Linear path, taking a different deadline, so it
  // is only reached by a submission that actually carries an image.
  it("covers the screenshot upload, not only the issue create", async () => {
    const { submitToLinear } = await import("../src/linear");
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      data: { fileUpload: { success: true, uploadFile: { uploadUrl: "https://upload.linear.app/x", assetUrl: "https://a/x.jpg", contentType: "image/jpeg", headers: [] } },
              issueCreate: { success: true, issue: { url: "https://linear.app/i/1" } } },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await submitToLinear(LINEAR_ENV, { teamId: "team-uuid", origins: [] }, meta, new Blob(["x"], { type: "image/jpeg" }), null, DEFAULT_TENANT).catch(() => {});
    expect(fetchMock.mock.calls.length, "the upload path was never reached").toBeGreaterThan(1);
    assertAllDeadlined();
  });
});

// The exact values are a judgment; being finite and sane is not. A band rather than an equality,
// so it fires on a deadline long enough to be useless or short enough to break a slow upstream,
// and stays quiet on ordinary retuning.
describe("the timeout policy stays inside a usable band", () => {
  it.each([
    ["API_TIMEOUT_MS", API_TIMEOUT_MS],
    ["UPLOAD_TIMEOUT_MS", UPLOAD_TIMEOUT_MS],
    ["INTERACTIVE_TIMEOUT_MS", INTERACTIVE_TIMEOUT_MS],
  ])("%s is finite and between 1s and 30s", (_n, ms) => {
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(1_000);
    // 30s is the widget's own abort. A destination deadline past it means the reporter is told the
    // submission timed out while the request is still in flight and may yet succeed.
    expect(ms).toBeLessThanOrEqual(30_000);
  });

  it("gives an operator waiting on a form a shorter deadline than a background call", () => {
    expect(INTERACTIVE_TIMEOUT_MS).toBeLessThan(API_TIMEOUT_MS);
  });

  it("gives a 5MB upload longer than an ordinary API call", () => {
    expect(UPLOAD_TIMEOUT_MS).toBeGreaterThan(API_TIMEOUT_MS);
  });
});

describe("a timed-out destination is reported as transient", () => {
  // The widget retains the reporter's typed text on a 5xx and offers Retry. Classifying a timeout
  // as anything else would discard a write-up because a network was slow.
  it("surfaces an AbortError as an upstream failure rather than a bad request", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation was aborted", "AbortError"));
    const { submitToLinear } = await import("../src/linear");
    await expect(submitToLinear(LINEAR_ENV, { teamId: "team-uuid", origins: [] }, meta, null, null, DEFAULT_TENANT)).rejects.toThrow(/Linear request failed/);
  });
});
