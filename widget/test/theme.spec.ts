// @vitest-environment node

import { describe, it, expect, vi, afterEach } from "vitest";
import { isValidAccent, luminance, contrast, deriveAccent } from "../src/theme";
import { fetchWidgetConfig } from "../src/branding";

const INK = "#121317";
const PAPER = "#F4F2EC";

describe("isValidAccent", () => {
  it("accepts six-digit hex in either case", () => {
    expect(isValidAccent("#ff4d9d")).toBe(true);
    expect(isValidAccent("#FF4D9D")).toBe(true);
  });

  it("rejects everything else, because the value reaches a stylesheet", () => {
    for (const bad of ["#fff", "red", "rgb(1,2,3)", "var(--x)", "#ff4d9", "#ff4d9dd",
                       "", "  #ff4d9d  ", "#ff4d9d;color:red", null, undefined, 123, {}]) {
      expect(isValidAccent(bad as unknown), `${String(bad)} should be rejected`).toBe(false);
    }
  });
});

describe("luminance", () => {
  it("matches the WCAG reference points", () => {
    expect(luminance("#000000")).toBeCloseTo(0, 5);
    expect(luminance("#ffffff")).toBeCloseTo(1, 5);
  });
});

describe("contrast", () => {
  it("is 21 for black against white and symmetric", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 1);
  });
});

describe("deriveAccent", () => {
  it("returns null for an invalid accent rather than a partial theme", () => {
    expect(deriveAccent("red")).toBeNull();
    expect(deriveAccent("#fff")).toBeNull();
  });

  it("passes the accent through unchanged", () => {
    expect(deriveAccent("#FF4D9D")!["--bs-magenta"]).toBe("#FF4D9D");
  });

  it("builds the tint from the accent's channels at 14 percent", () => {
    expect(deriveAccent("#FF4D9D")!["--bs-magenta-tint"]).toBe("rgba(255,77,157,0.14)");
  });

  it("darkens the pressed shade", () => {
    const t = deriveAccent("#FF4D9D")!;
    expect(luminance(t["--bs-magenta-press"])).toBeLessThan(luminance("#FF4D9D"));
  });

  it("keeps the pressed shade a valid six-digit hex even for dark accents", () => {
    expect(isValidAccent(deriveAccent("#010203")!["--bs-magenta-press"])).toBe(true);
  });

  it("puts light text on a dark accent and dark text on a light one", () => {
    expect(deriveAccent("#0a2540")!["--bs-on-magenta"]).toBe(PAPER);
    expect(deriveAccent("#ffffff")!["--bs-on-magenta"]).toBe(INK);
  });

  // The load-bearing test. This is what makes "an operator cannot produce an
  // illegible widget" a property rather than a hope. 4.0 is the computed floor:
  // an accent at luminance 0.1803 sits equidistant from ink and paper and can
  // only reach 4.07:1 against either. Asserting 4.5 would fail here.
  it("never produces text below 4.0:1 against the accent, whatever the accent", () => {
    const accents = ["#000000", "#ffffff", "#808080", "#6b6b6b", "#767676", "#7a7a7a",
                     "#FF4D9D", "#0a2540", "#123456", "#fedcba", "#00ff00", "#ff0000"];
    for (const a of accents) {
      const t = deriveAccent(a)!;
      const ratio = contrast(a, t["--bs-on-magenta"]);
      expect(ratio, `${a} on ${t["--bs-on-magenta"]} was ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.0);
    }
  });
});

describe("fetchWidgetConfig theme handling", () => {
  const ok = (body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));

  afterEach(() => vi.unstubAllGlobals());

  it("passes a valid theme through", async () => {
    ok({ removeBranding: false, tags: [], theme: { accent: "#0a2540" } });
    const c = await fetchWidgetConfig("https://r.test", "p");
    expect(c.theme).toEqual({ accent: "#0a2540" });
  });

  it("drops a malformed accent rather than applying half a theme", async () => {
    for (const bad of ["red", "#fff", "rgb(1,2,3)", "", 42, null]) {
      ok({ removeBranding: false, tags: [], theme: { accent: bad } });
      const c = await fetchWidgetConfig("https://r.test", "p");
      expect(c.theme, `${String(bad)} should not survive`).toBeUndefined();
    }
  });

  it("has no theme when the relay sends none", async () => {
    ok({ removeBranding: false, tags: [] });
    expect((await fetchWidgetConfig("https://r.test", "p")).theme).toBeUndefined();
  });

  it("has no theme when the request fails, so the default palette shows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const c = await fetchWidgetConfig("https://r.test", "p");
    expect(c.theme).toBeUndefined();
    expect(c.removeBranding).toBe(false);
  });
});
