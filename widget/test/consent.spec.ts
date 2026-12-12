import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readConfig } from "../src/config";

/**
 * A consent gate.
 *
 * Without one, this is what fires on a default `data-mode="on"` embed before the visitor has done
 * anything:
 *
 *   - installConsoleBuffer() patches console.* at boot and starts retaining output
 *   - mount() inserts the widget and reads localStorage for the rail's stored position
 *   - applyVisibility() sees a visible rail and fetches widget-config from the relay
 *   - in `key` mode, additionally: a POST carrying the key from the page's query string
 *
 * Modes that show nothing do not fetch, but a `manual` widget has still patched the console and
 * read storage, so hiding it is no substitute. The default does all of it, and the default is what
 * customers install.
 *
 * So without a gate an EU/UK customer has no supported way to hold this back short of not loading
 * the script, which is not a supported configuration either -- it means templating the whole embed.
 *
 * `data-consent="deferred"` makes the script inert until `window.BurnsideSteps.start()` is called,
 * which is the shape any CMP can drive: load the script normally, call one function from the
 * banner's accept handler.
 */

function embed(attrs: Record<string, string>): HTMLScriptElement {
  const el = document.createElement("script");
  el.src = "https://relay.example.com/widget.js";
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => vi.restoreAllMocks());

describe("reading the consent attribute", () => {
  it("is off by default: an embed without the attribute is not deferred", () => {
    expect(readConfig(embed({ "data-project": "p" }))?.deferred).toBeUndefined();
  });

  it("defers when asked", () => {
    expect(readConfig(embed({ "data-project": "p", "data-consent": "deferred" }))?.deferred).toBe(true);
  });

  /**
   * A typo defers, loudly. The two failure directions are not symmetric: deferring when you did not
   * mean to gives you a widget that does not appear, which is noticed in seconds. NOT deferring
   * when you did mean to gives you silent collection on every visitor, which is noticed by a
   * regulator. So an unrecognized value takes the safe direction and says why.
   */
  it("defers on a value it does not recognize, and says so", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(readConfig(embed({ "data-project": "p", "data-consent": "defered" }))?.deferred).toBe(true);
    expect(err.mock.calls.flat().join(" "), "a misspelled consent attribute was silently ignored")
      .toMatch(/data-consent/);
  });

  it("does not defer on an empty attribute, which is how a template renders an absent value", () => {
    // `data-consent="${consent}"` with consent undefined is the shape that would otherwise turn
    // every templated embed off. Absent and empty mean the same thing: not configured.
    expect(readConfig(embed({ "data-project": "p", "data-consent": "" }))?.deferred).toBeUndefined();
  });
});

describe("a deferred widget does nothing until it is started", () => {
  const boot = async (attrs: Record<string, string>) => {
    document.head.appendChild(embed(attrs));
    vi.resetModules();
    await import("../src/index");
    return (window as unknown as { BurnsideSteps?: Record<string, unknown> }).BurnsideSteps;
  };

  beforeEach(() => {
    delete (window as unknown as { BurnsideSteps?: unknown }).BurnsideSteps;
    document.head.innerHTML = "";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("makes no request and mounts nothing", async () => {
    await boot({ "data-project": "p", "data-consent": "deferred" });
    expect(fetch, "a deferred widget contacted the relay before consent").not.toHaveBeenCalled();
    expect(document.querySelector("[data-burnside-steps]"), "a deferred widget mounted itself").toBeNull();
  });

  // The console buffer is the one people forget, because it collects without transmitting. It is
  // still collection: it retains what the page logs, on the visitor's session, from page load.
  it("does not patch the console", async () => {
    const before = console.log;
    await boot({ "data-project": "p", "data-consent": "deferred" });
    expect(console.log, "a deferred widget started buffering the console").toBe(before);
  });

  it("touches no storage", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    await boot({ "data-project": "p", "data-consent": "deferred" });
    expect(getItem, "a deferred widget read the visitor's storage").not.toHaveBeenCalled();
  });

  it("still exposes start(), or there would be no way to consent", async () => {
    const api = await boot({ "data-project": "p", "data-consent": "deferred" });
    expect(typeof api?.start, "nothing to call from the consent banner").toBe("function");
  });

  it("mounts and behaves normally once started", async () => {
    const api = await boot({ "data-project": "p", "data-consent": "deferred" });
    (api!.start as () => void)();
    expect(document.querySelector("[data-burnside-steps]"), "start() did not mount the widget").toBeTruthy();
    expect(typeof api!.open, "the rest of the API is missing after start()").toBe("function");
  });

  it("starts once however many times it is called", async () => {
    const api = await boot({ "data-project": "p", "data-consent": "deferred" });
    (api!.start as () => void)();
    (api!.start as () => void)();
    expect(document.querySelectorAll("[data-burnside-steps]"), "a second start() mounted a second widget")
      .toHaveLength(1);
  });

  // A banner that calls open() without start() is a mistake worth surfacing rather than silently
  // treating as consent: the host may be calling it programmatically, not because anyone clicked.
  it("refuses to open before it is started, and says why", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const api = await boot({ "data-project": "p", "data-consent": "deferred" });
    await (api!.open as () => Promise<void>)();
    expect(document.querySelector("[data-burnside-steps]"), "open() bypassed the consent gate").toBeNull();
    expect(err.mock.calls.flat().join(" ")).toMatch(/start\(\)/);
  });
});

describe("an ordinary embed is untouched", () => {
  beforeEach(() => {
    delete (window as unknown as { BurnsideSteps?: unknown }).BurnsideSteps;
    document.head.innerHTML = "";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("mounts at boot", async () => {
    document.head.appendChild(embed({ "data-project": "p" }));
    vi.resetModules();
    await import("../src/index");
    expect(document.querySelector("[data-burnside-steps]"), "the default embed stopped mounting").toBeTruthy();
  });
});
