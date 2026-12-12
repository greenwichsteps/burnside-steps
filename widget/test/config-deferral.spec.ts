import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { FeedbackWidget } from "../src/widget";
import type { WidgetConfig } from "../src/types";

// jsdom has no 2d context, so the real captureViewport returns null and open() would take a path
// this file is not about. Everything asserted here happens before the capture.
vi.mock("../src/capture", () => ({
  captureViewport: vi.fn(async () => null),
  burnPin: vi.fn(),
  canvasToJpegBlob: vi.fn(async () => null),
  warmCapture: vi.fn(),
}));

// If mount() fetched the project config unconditionally, every page view on a customer's site
// would contact the relay before any user action, in every mode, including `manual`, where the
// widget is not on screen. The visitor never asked for that request, it carries their
// address and the page they are on, and it scales the relay's load with the site's traffic rather
// than with its feedback volume.
//
// These assert WHEN the network is touched, which is the whole property. A test of what the config
// does with the response would pass either way.
let fetched: string[] = [];

beforeEach(() => {
  document.body.innerHTML = "";
  fetched = [];
  vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
    fetched.push(String(input));
    return new Response(JSON.stringify({ removeBranding: false, tags: [] }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const cfg = (over: Partial<WidgetConfig> = {}): WidgetConfig =>
  ({ projectId: "acme", relay: "https://r.example.com", mode: "on", consoleCapture: true, ...over });

const mount = (over: Partial<WidgetConfig> = {}) => {
  const w = new FeedbackWidget(cfg(over), () => []);
  w.mount();
  return w;
};

describe("config is not fetched before the visitor can act", () => {
  it("fetches nothing in manual mode, where the widget is not on screen", () => {
    mount({ mode: "manual" });
    expect(fetched, "a mode that shows nothing must fetch nothing").toEqual([]);
  });

  // Dry-run is not a case "where there is nothing to configure": the config carries TAGS, the
  // THEME accent and the badge, which are display settings, not submission settings.
  // docs/widget-reference.mdx says dry-run will "Capture and annotate, but don't send", and the
  // README calls it "For demos and previews" -- a demo that silently drops the operator's tags is
  // not a demo of the widget.
  //
  // The deferral is keyed off the MODE rather than dry-run: a widget nobody can see still fetches
  // nothing, as the next case asserts.
  it("fetches in dry-run when the rail is visible, because a demo must look like the product", () => {
    mount({ dryRun: true, mode: "on" });
    expect(fetched.length, "the demo widget is not configured like the real one").toBe(1);
    expect(fetched[0]).toContain("/api/widget-config");
  });

  it("still fetches nothing in dry-run when the mode shows nothing", () => {
    mount({ dryRun: true, mode: "manual" });
    expect(fetched, "the deferral must survive: an invisible widget fetches nothing").toEqual([]);
  });

  // The thing dry-run actually promises. Config is display; submission is what stays off.
  it("still sends nothing in dry-run", async () => {
    const w = mount({ dryRun: true, mode: "on" });
    await w.open().catch(() => {});
    expect(fetched.filter((u) => u.includes("/api/submit")), "dry-run filed something").toEqual([]);
  });

  it("fetches nothing in query mode until the query says so", () => {
    mount({ mode: "query" });
    expect(fetched).toEqual([]);
  });

  it("fetches nothing in key mode, which reveals only after the gate", () => {
    mount({ mode: "key" });
    expect(fetched).toEqual([]);
  });

  // The other direction, so "fetch nothing" cannot be satisfied by never fetching at all: a rail
  // the visitor can already see is themed by this response, which is what justifies the request.
  it("fetches when the rail is visible, because the response themes a control already on screen", () => {
    mount({ mode: "on" });
    expect(fetched.length, "a visible rail must still be themed").toBe(1);
    expect(fetched[0]).toContain("/api/widget-config");
  });

  it("fetches at most once when a visible rail is then opened", async () => {
    const w = mount({ mode: "on" });
    await w.open().catch(() => {});
    expect(fetched.filter((u) => u.includes("widget-config")).length, "opening refetched the config").toBe(1);
  });

  // Opening IS the deliberate action, so a mode that never showed the rail fetches here.
  it("fetches on open in a mode that never showed the rail", async () => {
    const w = mount({ mode: "manual" });
    expect(fetched).toEqual([]);
    await w.open().catch(() => {});
    expect(fetched.some((u) => u.includes("widget-config")), "opening must fetch what it needs").toBe(true);
  });
});
