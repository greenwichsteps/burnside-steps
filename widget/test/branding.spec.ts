import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchWidgetConfig } from "../src/branding";

afterEach(() => vi.unstubAllGlobals());
const stub = (fn: unknown) => vi.stubGlobal("fetch", fn);

describe("fetchWidgetConfig", () => {
  it("returns removeBranding and tags when the relay reports them", async () => {
    stub(vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ removeBranding: true, tags: [{ id: "bug", name: "Bug" }] }), { status: 200 }),
    ));
    expect(await fetchWidgetConfig("https://r.example.com", "acme")).toEqual({
      removeBranding: true,
      tags: [{ id: "bug", name: "Bug" }],
      keyParam: "burnside",
      configLoaded: true,
    });
  });
  it("returns removeBranding false and empty tags when the relay reports them", async () => {
    stub(vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ removeBranding: false, tags: [] }), { status: 200 }),
    ));
    expect(await fetchWidgetConfig("https://r.example.com", "acme")).toEqual({
      removeBranding: false,
      tags: [],
      keyParam: "burnside",
      // An operator who genuinely defined no tags. This case and the two below must not be
      // byte-identical.
      configLoaded: true,
    });
  });
  it("fails safe to { removeBranding: false, tags: [] } on a non-ok response", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stub(vi.fn().mockResolvedValue(new Response("no", { status: 403 })));
    expect(await fetchWidgetConfig("https://r.example.com", "acme")).toEqual({
      removeBranding: false,
      tags: [],
      keyParam: "burnside",
      configLoaded: false,
    });
  });
  it("fails safe to { removeBranding: false, tags: [] } when fetch throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stub(vi.fn().mockRejectedValue(new Error("network")));
    expect(await fetchWidgetConfig("https://r.example.com", "acme")).toEqual({
      removeBranding: false,
      tags: [],
      keyParam: "burnside",
      configLoaded: false,
    });
  });

  // The widget cannot extract the access key without this, and the operator can rename
  // it. Every path has to yield a usable name, because "" would make the widget read the
  // parameter called "" and gate against nothing -- failing closed in a way that looks exactly
  // like a wrong key.
  it("carries the operator's parameter name through", async () => {
    stub(vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ removeBranding: false, tags: [], keyParam: "letmein" }), { status: 200 }),
    ));
    expect((await fetchWidgetConfig("https://r.example.com", "acme")).keyParam).toBe("letmein");
  });

  it("falls back to the relay's own default when the field is missing", async () => {
    stub(vi.fn().mockResolvedValue(new Response(JSON.stringify({ removeBranding: false, tags: [] }), { status: 200 })));
    expect((await fetchWidgetConfig("https://r.example.com", "acme")).keyParam).toBe("burnside");
  });

  it("refuses a non-string name rather than trusting what crossed the boundary", async () => {
    stub(vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ removeBranding: false, tags: [], keyParam: { evil: 1 } }), { status: 200 }),
    ));
    expect((await fetchWidgetConfig("https://r.example.com", "acme")).keyParam).toBe("burnside");
  });

  it("refuses an empty name, which would gate against no parameter at all", async () => {
    stub(vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ removeBranding: false, tags: [], keyParam: "" }), { status: 200 }),
    ));
    expect((await fetchWidgetConfig("https://r.example.com", "acme")).keyParam).toBe("burnside");
  });
});

// A failure path that returns `tags: []` with nothing surfaced anywhere makes a relay that is down,
// misconfigured, or refusing this origin indistinguishable from an operator who simply defined no
// tags. The operator's tags vanish and nothing anywhere says why.
describe("when the relay does not answer with a config", () => {
  const RELAY = "https://relay.example.com";

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  const warned = () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => spy.mock.calls.flat().map(String).join(" ");
  };

  it("says the config is not loaded when the relay refuses the origin", async () => {
    const said = warned();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    const c = await fetchWidgetConfig(RELAY, "demo");
    expect(c.configLoaded, "a 403 is reported as a successfully loaded empty config").toBe(false);
    expect(said(), "the warning does not name the status").toContain("403");
    expect(said(), "the warning does not name the URL that failed").toContain(`${RELAY}/api/widget-config`);
  });

  it("says the config is not loaded when the request throws", async () => {
    const said = warned();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const c = await fetchWidgetConfig(RELAY, "demo");
    expect(c.configLoaded).toBe(false);
    expect(said(), "a network failure is silent").toContain(`${RELAY}/api/widget-config`);
  });

  it("names the project, since one relay serves many", async () => {
    const said = warned();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    await fetchWidgetConfig(RELAY, "acme-marketing");
    expect(said(), "the operator cannot tell which project failed").toContain("acme-marketing");
  });

  it("still fails safe: badge shown, no tags, default key param", async () => {
    warned();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    const c = await fetchWidgetConfig(RELAY, "demo");
    expect(c.removeBranding, "a failed config must not remove the badge").toBe(false);
    expect(c.tags).toEqual([]);
    expect(c.keyParam).toBe("burnside");
  });

  it("reports a config that loaded, so an operator with no tags is not warned at", async () => {
    const said = warned();
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ removeBranding: false, tags: [] }), { status: 200 })));
    const c = await fetchWidgetConfig(RELAY, "demo");
    expect(c.configLoaded, "a successful response with no tags is not a failure").toBe(true);
    expect(said(), "warned about a config that loaded correctly").toBe("");
  });
});

/**
 * Every field, not one.
 *
 * `removeBranding` is read as `=== true`, and asserting only `true -> true` and `false -> false`
 * passes if that strict comparison is loosened to a truthy test. Four fields cross this boundary,
 * and each has the same gap without hostile-shape cases. `keyParam`, a PARAMETER NAME, is no more
 * deserving of them than `removeBranding`, which decides whether the badge shows.
 *
 * Passing proves nothing on its own: each one must fail when its narrowing is loosened.
 */
describe("every value crossing widget-config's trust boundary is narrowed, not trusted", () => {
  const RELAY = "https://relay.example.com";
  const answer = (body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));

  // A relay that answers with a truthy non-boolean must not remove the badge: anything short of a
  // literal `true` is not the operator turning it off.
  for (const hostile of ["yes", 1, {}, [], "false", "0"] as const) {
    it(`does not remove the badge for removeBranding: ${JSON.stringify(hostile)}`, async () => {
      answer({ removeBranding: hostile, tags: [] });
      expect((await fetchWidgetConfig(RELAY, "acme")).removeBranding,
        `a truthy non-boolean removed the badge`).toBe(false);
    });
  }

  it("still removes the badge for a literal true, so the guard has not broken the feature", async () => {
    answer({ removeBranding: true, tags: [] });
    expect((await fetchWidgetConfig(RELAY, "acme")).removeBranding).toBe(true);
  });

  // A non-array would reach the popover's `this.tags.length` and `for (const t of this.tags)`.
  it("falls back to no tags when tags is not an array", async () => {
    answer({ removeBranding: false, tags: "bug" });
    expect((await fetchWidgetConfig(RELAY, "acme")).tags).toEqual([]);
  });

  // isValidAccent requires a full six-digit hex. Half-applying a theme is worse than none, and
  // the accent is set as a custom property that inherits into the shadow tree.
  it("yields no theme at all for an accent that is not a six-digit hex", async () => {
    answer({ removeBranding: false, tags: [], theme: { accent: "red; background: url(x)" } });
    expect((await fetchWidgetConfig(RELAY, "acme")).theme,
      "an unvalidated accent reached the widget's custom properties").toBeUndefined();
  });

  it("keeps a valid accent, so the guard has not broken theming", async () => {
    answer({ removeBranding: false, tags: [], theme: { accent: "#d81b60" } });
    expect((await fetchWidgetConfig(RELAY, "acme")).theme).toEqual({ accent: "#d81b60" });
  });
});
