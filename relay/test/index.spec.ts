import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../src/index";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function makeEnv(over: Partial<Env> = {}): Env {
  return {
    LINEAR_TOKEN: "lin_test",
    PROJECT_MAP: { demo: { teamId: "t1", origins: ["https://ok.com"] } },
    SUBMIT_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    ...over,
  };
}

// The relay decides a screenshot part's type from its bytes, so a fixture that
// claims image/jpeg has to carry a JPEG's SOI marker or it is dropped as a non-image.
const JPEG = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

function form(meta: object, withShot = true): FormData {
  const f = new FormData();
  f.set("meta", JSON.stringify(meta));
  if (withShot) f.set("screenshot", new Blob([JPEG()], { type: "image/jpeg" }), "s.jpg");
  return f;
}
const goodMeta = { projectId: "demo", title: "bug", url: "https://ok.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "2.0.0" };

function post(body: BodyInit, origin = "https://ok.com", headers: Record<string, string> = {}) {
  return new Request("https://relay.dev/api/submit", { method: "POST", body, headers: { Origin: origin, ...headers } });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  invalidateConfigCache();
  fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/ENG-1" } } } }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("routing", () => {
  it("404 for non-/api/submit", async () => {
    const r = await worker.fetch(new Request("https://relay.dev/other"), makeEnv(), ctx);
    expect(r.status).toBe(404);
  });
  // The REFUSED half, so replacing both originInAnyProject calls with `true` fails a test. The
  // relay must not answer preflights 204 or echo Access-Control-Allow-Origin for a wholly
  // unregistered origin on its 413/405/429 paths, as the comment on `cors` in src/index.ts says.
  it("refuses a preflight from an unregistered origin, and echoes no ACAO", async () => {
    const r = await worker.fetch(
      new Request("https://relay.dev/api/submit", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }),
      makeEnv(), ctx,
    );
    expect(r.status).toBe(403);
    expect(r.headers.get("Access-Control-Allow-Origin"), "an unregistered origin was echoed back").toBeNull();
  });

  // The error paths matter as much as the preflight: they fire BEFORE the per-project origin check,
  // so they are where a blanket echo would actually leak.
  it("echoes no ACAO on an oversized body from an unregistered origin", async () => {
    const r = await worker.fetch(
      new Request("https://relay.dev/api/submit", {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Length": String(50 * 1024 * 1024) },
        body: form({ projectId: "demo", title: "x", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" }),
      }),
      makeEnv(), ctx,
    );
    expect(r.status).toBe(413);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("echoes no ACAO on a method rejection from an unregistered origin", async () => {
    const r = await worker.fetch(
      new Request("https://relay.dev/api/submit", { method: "GET", headers: { Origin: "https://evil.example" } }),
      makeEnv(), ctx,
    );
    expect(r.status).toBe(405);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  // And the scoping half: a KNOWN origin must still be echoed on those same error paths, or the
  // rule above would be satisfied by never sending CORS at all.
  it("still echoes ACAO on an error path for a known origin", async () => {
    const r = await worker.fetch(
      new Request("https://relay.dev/api/submit", { method: "GET", headers: { Origin: "https://ok.com" } }),
      makeEnv(), ctx,
    );
    expect(r.status).toBe(405);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://ok.com");
  });

  it("OPTIONS preflight returns 204 with CORS for a known origin", async () => {
    const r = await worker.fetch(new Request("https://relay.dev/api/submit", { method: "OPTIONS", headers: { Origin: "https://ok.com" } }), makeEnv(), ctx);
    expect(r.status).toBe(204);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://ok.com");
  });
});

describe("submit happy path", () => {
  it("200 with issueUrl and CORS header", async () => {
    // no screenshot → single issueCreate call; simplest happy assertion
    const r = await worker.fetch(post(form(goodMeta, false)), makeEnv(), ctx);
    expect(r.status).toBe(200);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("https://ok.com");
    expect(await r.json()).toEqual({ ok: true, issueUrl: "https://linear.app/x/ENG-1" });
  });

  it("200 with issueUrl when a screenshot is included (fileUpload → PUT → issueCreate)", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { fileUpload: { success: true, uploadFile: {
        uploadUrl: "https://up.linear.app/put", assetUrl: "https://uploads.linear.app/a.jpg",
        contentType: "image/jpeg", headers: [{ key: "x-amz-meta", value: "v" }] } } } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 })) // PUT
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: {
        id: "i1", identifier: "ENG-4", url: "https://linear.app/x/issue/ENG-4" } } } }), { status: 200 }));

    const r = await worker.fetch(post(form(goodMeta, true)), makeEnv(), ctx);
    expect(r.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await r.json()).toEqual({ ok: true, issueUrl: "https://linear.app/x/issue/ENG-4" });
  });

  // A screenshot over MAX_SHOT (5MB) still fits under MAX_BODY (8MB), so the request is
  // accepted. The written report is what matters, so the issue is still filed -- but the
  // drop is reported rather than silent, so the widget can stop implying the image
  // attached. A bare { ok: true } would look identical to a submission whose screenshot
  // went through.
  it("files the issue but reports shotTooLarge when the screenshot exceeds MAX_SHOT", async () => {
    const f = new FormData();
    f.set("meta", JSON.stringify(goodMeta));
    // A real JPEG head, so the reported reason is attributable to the size and not to the bytes.
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(JPEG());
    f.set("screenshot", new Blob([big], { type: "image/jpeg" }), "big.jpg");

    const r = await worker.fetch(post(f), makeEnv(), ctx);

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, issueUrl: "https://linear.app/x/ENG-1", shotTooLarge: true });
    // One call: issueCreate only. No fileUpload and no upload PUT, i.e. the oversized blob
    // was genuinely dropped rather than forwarded.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("omits shotTooLarge entirely when the screenshot is within the cap", async () => {
    const r = await worker.fetch(post(form(goodMeta, false)), makeEnv(), ctx);
    expect(await r.json()).not.toHaveProperty("shotTooLarge");
  });
});

describe("rejections", () => {
  it("403 for unknown project", async () => {
    const r = await worker.fetch(post(form({ ...goodMeta, projectId: "ghost" }, false)), makeEnv(), ctx);
    expect(r.status).toBe(403);
  });
  it("403 for disallowed origin", async () => {
    const r = await worker.fetch(post(form(goodMeta, false), "https://evil.com"), makeEnv(), ctx);
    expect(r.status).toBe(403);
  });
  it("400 for malformed meta", async () => {
    const r = await worker.fetch(post(form({ projectId: "demo" }, false)), makeEnv(), ctx);
    expect(r.status).toBe(400);
  });
  it("413 when Content-Length exceeds 8MB", async () => {
    const r = await worker.fetch(post(form(goodMeta, false), "https://ok.com", { "Content-Length": String(9 * 1024 * 1024) }), makeEnv(), ctx);
    expect(r.status).toBe(413);
  });
  it("429 when rate limited", async () => {
    const env = makeEnv({ SUBMIT_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } });
    const r = await worker.fetch(post(form(goodMeta, false)), env, ctx);
    expect(r.status).toBe(429);
  });
  it("502 when Linear throws", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ errors: [{ message: "down" }] }), { status: 200 }));
    const r = await worker.fetch(post(form(goodMeta, false)), makeEnv(), ctx);
    expect(r.status).toBe(502);
  });
});

// The site address missing from the project (www. against the bare domain) is the
// commonest install mistake. Its 403 has to reach the widget, or the visitor is told "It may already
// have been filed" about a report that never will be.
describe("the forbidden answer is readable by the page that asked", () => {
  const unlisted = "https://www.ok.com";
  it("submit, widget-config and ticket all answer 403 with the asking origin echoed", async () => {
    const env = makeEnv();
    const responses = [
      await worker.fetch(post(form(goodMeta), unlisted), env, ctx),
      await worker.fetch(new Request("https://relay.dev/api/widget-config?project=demo", { headers: { Origin: unlisted } }), env, ctx),
      await worker.fetch(new Request("https://relay.dev/api/ticket?project=demo", { headers: { Origin: unlisted } }), env, ctx),
    ];
    for (const r of responses) {
      expect(r.status).toBe(403);
      expect(r.headers.get("Access-Control-Allow-Origin"), `${r.url || "a 403"} was hidden from the widget`).toBe(unlisted);
      expect(await r.json()).toEqual({ ok: false, error: "forbidden" });
    }
    expect(fetchMock, "nothing was filed").not.toHaveBeenCalled();
  });

  it("the same constant body for an unknown project, so the echo tells a page nothing new", async () => {
    const r = await worker.fetch(post(form({ ...goodMeta, projectId: "nope" }), "https://ok.com"), makeEnv(), ctx);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ ok: false, error: "forbidden" });
  });
});
