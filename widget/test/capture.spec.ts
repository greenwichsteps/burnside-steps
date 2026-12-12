import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Capture the options snapdom.toCanvas is called with. jsdom has no 2d canvas engine,
// so out.getContext("2d") returns null and captureViewport() returns null before it ever
// touches `full` — the toCanvas call (and its options) happens first, which is exactly the
// contract we assert on. vi.hoisted keeps the spy usable inside the hoisted mock factory.
const { toCanvas } = vi.hoisted(() => ({
  toCanvas: vi.fn(async (_el?: unknown, _opts?: Record<string, unknown>) => ({ width: 800, height: 600 })),
}));
vi.mock("@zumer/snapdom", () => ({ snapdom: { toCanvas } }));

import { burnPin, captureViewport } from "../src/capture";
import { EXCLUDED_FONT_DOMAINS } from "../src/font-embed";

const lastOpts = () => (toCanvas.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
// rgba(...,0) / transparent — the values that make JPEG encode to black.
const isTransparent = (v: unknown) =>
  v === "transparent" || (typeof v === "string" && /^rgba\([^)]*,\s*0(\.0+)?\)$/.test(v));

beforeEach(() => {
  toCanvas.mockClear();
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("style");
});

describe("the options captureViewport passes to snapdom", () => {
  // snapdom does not raster what the browser drew: it serializes the DOM into an SVG foreignObject
  // and lays it out AGAIN, with no access to the document's font faces. With embedding off
  // entirely, that second layout falls back to different metrics and the text re-wraps -- measured
  // at 3 live lines becoming 4. On a product whose deliverable is a faithful record, that makes
  // every report about spacing or wrapping misleading.
  //
  // So embedding is ON, and the listed font hosts are refused BY NAME instead, only those the page
  // has not already used ("no new parties"). On this jsdom page, which has loaded nothing, every
  // listed host is refused.
  it("embeds fonts so the capture does not re-wrap", async () => {
    await captureViewport();
    expect(lastOpts().embedFonts, "with embedding off, a self-hosted face re-wraps in the capture").toBe(true);
  });

  it("refuses every listed font host on a page that has loaded none of them", async () => {
    await captureViewport();
    const excluded = (lastOpts().excludeFonts as { domains?: string[] } | undefined)?.domains ?? [];
    for (const host of ["fonts.gstatic.com", "fonts.googleapis.com", "use.typekit.net", "cdn.jsdelivr.net"]) {
      expect(excluded, `${host} is in snapdom's own font-host allowlist`).toContain(host);
    }
  });

  // The anti-drift guard. font-embed.ts decides what to DISCLOSE from the same list capture.ts
  // uses to decide what to SKIP. Compared against the constant rather than a literal copy, because
  // a literal copy here is the exact thing that would let the two lists diverge unnoticed -- and a
  // host skipped but not disclosed is a re-wrapped screenshot with no caveat, the defect itself.
  it("skips exactly the hosts font-embed.ts knows how to disclose", async () => {
    await captureViewport();
    const excluded = (lastOpts().excludeFonts as { domains?: string[] } | undefined)?.domains ?? [];
    expect([...excluded].sort()).toEqual([...EXCLUDED_FONT_DOMAINS].sort());
  });

  // The widget reads the page's exclusions once and hands the same list to the capture and
  // to the disclosure, so the capture must refuse exactly what it is given: nothing added from a
  // fixed list, nothing dropped.
  it("refuses exactly the hosts it is given, and no others", async () => {
    await captureViewport(undefined, { excluded: ["use.typekit.net"] });
    const excluded = (lastOpts().excludeFonts as { domains?: string[] } | undefined)?.domains ?? [];
    expect(excluded).toEqual(["use.typekit.net"]);
  });

  it("reports the hosts it refused, so the disclosure can use the same list", async () => {
    const fonts: { excluded?: string[] } = {};
    await captureViewport(undefined, fonts);
    const excluded = (lastOpts().excludeFonts as { domains?: string[] } | undefined)?.domains ?? [];
    expect(fonts.excluded).toEqual(excluded);
    expect(fonts.excluded!.length, "this page has loaded nothing, so every listed host is refused").toBe(EXCLUDED_FONT_DOMAINS.length);
  });

  // snapdom reuses an earlier capture unless told not to, and says it cannot see CSSOM
  // edits. Every press must photograph the page as it is now, not as it was at the last press.
  it("asks for a fresh capture every time", async () => {
    await captureViewport();
    await captureViewport();
    expect(toCanvas).toHaveBeenCalledTimes(2);
    for (const [, opts] of toCanvas.mock.calls) {
      expect((opts as Record<string, unknown>).invalidate, "a memoized capture can show a moment the reporter never saw").toBe(true);
    }
  });

  // Rendering the whole page and cropping it allocates a 98 MB canvas on a 5,078px page; the
  // browser suite measures the real sizes and alignment.
  it("renders only the viewport, never the whole page", async () => {
    await captureViewport();
    expect(lastOpts().clip).toBe("viewport");
  });

  // The default cache keeps a copy of the embedded font CSS per capture, forever.
  it("does not let snapdom's caches grow from one capture to the next", async () => {
    await captureViewport();
    expect(lastOpts().cache).toBe("disabled");
  });

  it("passes an opaque backgroundColor to snapdom", async () => {
    document.body.style.backgroundColor = "rgb(255, 255, 255)";
    await captureViewport();
    expect(toCanvas).toHaveBeenCalledTimes(1);
    const bg = lastOpts().backgroundColor;
    expect(bg).toBeTruthy();
    expect(isTransparent(bg)).toBe(false);
  });

  it("uses the page's own background color when set", async () => {
    document.body.style.backgroundColor = "rgb(10, 20, 30)";
    await captureViewport();
    expect(lastOpts().backgroundColor).toBe("rgb(10, 20, 30)");
  });

  it("falls back to opaque white when the page background is transparent/unset", async () => {
    await captureViewport();
    expect(lastOpts().backgroundColor).toBe("#ffffff");
  });
});

describe("captureViewport resolution (crisp on retina)", () => {
  const setDpr = (v: number) => Object.defineProperty(window, "devicePixelRatio", { value: v, configurable: true, writable: true });
  afterEach(() => setDpr(1));

  it("captures at the device pixel ratio so the frozen image isn't upscaled/blurry", async () => {
    setDpr(2);
    await captureViewport();
    expect(lastOpts().dpr).toBe(2);
  });
  it("caps dpr at 2 for very high-density screens (bounds payload size)", async () => {
    setDpr(3);
    await captureViewport();
    expect(lastOpts().dpr).toBe(2);
  });
  it("uses dpr 1 on standard screens", async () => {
    setDpr(1);
    await captureViewport();
    expect(lastOpts().dpr).toBe(1);
  });
});

describe("captureViewport control normalization (bare native controls)", () => {
  it("injects a scoped normalize style during capture and removes it afterward", async () => {
    // This goes through a constructed stylesheet where the browser has one, because an inline
    // <style> here is blocked by any host serving `style-src 'self'`. So this reads the normalize
    // CSS through whichever mechanism is live rather than pinning the element, and a test that
    // only knew about the element would go quiet the day jsdom gains them.
    //
    // `supportsConstructedSheets` (adopt-styles.ts) requires BOTH replaceSync and
    // adoptedStyleSheets, so which mechanism runs here depends on what this jsdom implements.
    // Either way this reads it.
    const normalizeCss = () => {
      const el = document.head.querySelector("style[data-bs-normalize]");
      if (el) return el.textContent;
      const adopted = document.adoptedStyleSheets ?? [];
      const sheet = adopted.find((s) => [...s.cssRules].some((r) => r.cssText.includes(":where(button)")));
      return sheet ? [...sheet.cssRules].map((r) => r.cssText).join("") : null;
    };
    let cssDuringCapture: string | null = null;
    toCanvas.mockImplementationOnce(async () => {
      cssDuringCapture = normalizeCss();
      return { width: 800, height: 600 };
    });
    await captureViewport();
    // present during capture, scoped to bare controls via :where()
    expect(cssDuringCapture, "the normalize styles never reached the page").toBeTruthy();
    expect(cssDuringCapture).toContain(":where(button)");
    // cleaned up afterward — never left on the live page
    expect(normalizeCss(), "the widget left its normalize styles on the operator's page").toBeNull();
  });
});

describe("burnPin", () => {
  it("returns the source canvas unchanged when there is no 2d context (jsdom)", () => {
    const c = document.createElement("canvas");
    c.width = 100; c.height = 100;
    // jsdom has no 2d engine → getContext returns null → burnPin degrades to a no-op passthrough
    expect(burnPin(c, { xPct: 0.5, yPct: 0.5 })).toBe(c);
  });
});

// Measured: under `default-src 'self'` with no `img-src data:`, snapdom throws
// `EncodingError: The source image cannot be decoded` and the capture returns null. Adding
// `img-src data:` and changing nothing else makes the same page capture successfully.
//
// That failure is silent to the reporter and near-undiagnosable to the operator: nothing in the
// product, the docs or the console otherwise connects "no screenshot" to a policy the operator
// wrote months earlier. The console line is the only place this can be said at the moment it
// happens.
describe("what the operator is told when a policy blocks the screenshot", () => {
  it("names the directive rather than only the exception", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    toCanvas.mockImplementationOnce(async () => {
      throw new DOMException("The source image cannot be decoded.", "EncodingError");
    });
    expect(await captureViewport()).toBeNull();
    const said = err.mock.calls.flat().map(String).join(" ");
    expect(said, "the operator is told a capture failed and not how to fix it")
      .toMatch(/img-src/);
    expect(said, "no mention of what would carry that restriction").toMatch(/Content-Security-Policy|CSP/i);
    err.mockRestore();
  });

  // A timeout is not a policy problem, and saying it might be sends the operator to edit a header
  // that was never the cause.
  it("does not blame the policy for an unrelated failure", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    toCanvas.mockImplementationOnce(async () => { throw new Error("network went away"); });
    expect(await captureViewport()).toBeNull();
    expect(err.mock.calls.flat().map(String).join(" "), "blamed the CSP for a network error")
      .not.toMatch(/img-src/);
    err.mockRestore();
  });
});

// A capture that fires while a webfont is still swapping freezes a layout the
// visitor never saw. Separate from the re-wrap documented in capture.ts, which this does NOT fix:
// those measurements were taken with fonts already loaded.
describe("capture waits for the page's fonts to settle", () => {
  it("does not rasterize mid-swap", async () => {
    let settleFonts: () => void = () => {};
    const ready = new Promise<void>((r) => { settleFonts = r; });
    Object.defineProperty(document, "fonts", { value: { ready }, configurable: true });
    let capturedBeforeFonts = true;
    toCanvas.mockImplementationOnce(async () => { capturedBeforeFonts = false; return { width: 800, height: 600 }; });

    const pending = captureViewport();
    await new Promise((r) => setTimeout(r, 30));
    expect(capturedBeforeFonts, "rasterized before the fonts had settled").toBe(true);
    settleFonts();
    await pending;
    expect(capturedBeforeFonts).toBe(false);
  });

  // A face that never settles must not hang the capture: the visitor is waiting on a button press.
  it("gives up waiting rather than hanging on a font that never loads", async () => {
    Object.defineProperty(document, "fonts", { value: { ready: new Promise(() => {}) }, configurable: true });
    toCanvas.mockImplementationOnce(async () => ({ width: 800, height: 600 }));
    // Resolves at all, rather than pending forever. The timeout is the capture's existing one.
    await expect(Promise.race([
      captureViewport().then(() => "settled"),
      new Promise((r) => setTimeout(() => r("hung"), 12000)),
    ])).resolves.toBe("settled");
  }, 15000);

  it("still captures where the browser has no font loading API at all", async () => {
    Object.defineProperty(document, "fonts", { value: undefined, configurable: true });
    toCanvas.mockImplementationOnce(async () => ({ width: 800, height: 600 }));
    await expect(captureViewport()).resolves.not.toThrow();
  });
});
