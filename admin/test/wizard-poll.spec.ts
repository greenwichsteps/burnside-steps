import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The first-run wizard's secret screen polls `/admin/api/session`, starting at 3s and backing off
 * to 30s. `stopPolling` fires on navigation and on success, so a completed setup stops, but an
 * INCOMPLETE one does not: polling every 3s regardless, a tab left on this screen would issue
 * ~1,200 requests an hour, indefinitely, each one a Worker invocation plus an uncached KV read
 * through getCredentials.
 *
 * What this screen asks the operator to do is the whole argument for pausing. It shows two
 * commands to run in their terminal and says "Watching for the secret…". So the tab being hidden
 * is not an edge case, it is the expected state for most of the wait -- and polling a tab nobody
 * is looking at cannot tell them anything. Coming back is also exactly when a fresh answer is
 * worth having, so becoming visible checks immediately rather than waiting out the interval.
 *
 * There is no cap: stopping after N attempts needs the screen to say that it has stopped, which
 * needs its own copy. The "Check now" button already covers the manual case.
 */
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

const setVisibility = (state: "visible" | "hidden") => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};

let sessionCalls = 0;

/**
 * `document` is shared across tests in a file, and `vi.resetModules()` gives each test a FRESH
 * wizard module that adds its own `visibilitychange` listener. Left in place, by the third test a
 * single visibility change fires three modules' handlers and the immediate check counts 3, not 1:
 * the test accumulating listeners, which reads as the code firing repeatedly. So each is recorded
 * and removed here.
 */
let added: Array<[EventTarget, string, EventListener]> = [];
const realDocAdd = document.addEventListener;
const realWinAdd = window.addEventListener;
// The window's `focus` listener has the same problem as the document's, so both are recorded.
const record = (target: EventTarget, real: typeof document.addEventListener) =>
  function (t: string, h: EventListener, o?: unknown) {
    added.push([target, t, h]);
    return real.call(target, t, h, o as never);
  } as typeof document.addEventListener;

let setupReady = false;

beforeEach(() => {
  added = [];
  document.addEventListener = record(document, realDocAdd);
  window.addEventListener = record(window, realWinAdd);
  vi.resetModules();
  document.body.innerHTML = `<div id="app"></div>`;
  sessionCalls = 0;
  setupReady = false;
  setVisibility("visible");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/session")) {
      sessionCalls++;
      return new Response(JSON.stringify({ setupReady }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }));
});
afterEach(() => {
  document.addEventListener = realDocAdd;
  window.addEventListener = realWinAdd;
  for (const [target, t, h] of added) target.removeEventListener(t, h);
  vi.useRealTimers(); vi.unstubAllGlobals(); setVisibility("visible");
});

const focusWindow = () => window.dispatchEvent(new Event("focus"));

async function mountSecretScreen() {
  const wizard = await import("../wizard");
  wizard.renderSecret({ apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" } as never);
  await flush();
}

describe("the first-run wizard's watch for the setup secret", () => {
  it("polls while the operator is looking at it", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    const before = sessionCalls;
    // 3s, then 4.5s later: two checks by 9.5s under the backoff below.
    await vi.advanceTimersByTimeAsync(9_500);
    expect(sessionCalls - before, "the screen stopped watching while visible").toBeGreaterThanOrEqual(2);
  });

  it("stops polling a tab nobody is looking at", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    setVisibility("hidden");
    await flush();
    const atHide = sessionCalls;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sessionCalls - atHide,
      "a hidden tab kept polling, which is ~1,200 requests an hour telling nobody anything").toBe(0);
  });

  it("checks immediately when the operator comes back, rather than waiting out the interval", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    setVisibility("hidden");
    await flush();
    const atHide = sessionCalls;
    setVisibility("visible");
    await flush();
    expect(sessionCalls - atHide, "coming back from the terminal waits up to 3s for an answer").toBe(1);
  });

  it("resumes polling after coming back, not only the one check", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    setVisibility("hidden");
    await flush();
    setVisibility("visible");
    await flush();
    const afterReturn = sessionCalls;
    await vi.advanceTimersByTimeAsync(9_500);
    expect(sessionCalls - afterReturn, "the timer did not restart, so it watches once and stops")
      .toBeGreaterThanOrEqual(2);
  });
});

/**
 * Pausing while hidden still leaves the VISIBLE tab nobody is reading (a second monitor, a browser
 * beside the terminal) polling every 3s forever. So the gap grows by 1.5x to a 30s ceiling, and
 * coming back resets it: the screen is still quick exactly when the operator returns from running
 * the command.
 *
 * Both bounds are asserted, because each fails a different way: no growth is 1,200 requests an
 * hour, and no ceiling quietly turns "watching for the secret" into checking every few hours.
 */
describe("the watch backs off while nobody comes back to it", () => {
  const FIVE_MIN = 5 * 60_000;

  it("settles to one check every 30 seconds, not every 3", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    await vi.advanceTimersByTimeAsync(FIVE_MIN); // well past the ~90s it takes to reach the ceiling
    const settled = sessionCalls;
    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    // 300s / 30s = 10. Unbacked-off, the same five minutes is 100.
    expect(sessionCalls - settled, "still polling at the starting rate").toBeLessThanOrEqual(11);
    expect(sessionCalls - settled, "the gap kept growing past its ceiling").toBeGreaterThanOrEqual(9);
  });

  it("checks at once and returns to the short gap when the window regains focus", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    const atReturn = sessionCalls;
    focusWindow();
    await flush();
    expect(sessionCalls - atReturn, "clicking back in from the terminal waited for the timer").toBe(1);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(sessionCalls - atReturn, "coming back did not reset the backoff, so the next check is 30s off")
      .toBe(2);
  });

  it("does not double up when a tab switch fires visibility and focus together", async () => {
    vi.useFakeTimers();
    await mountSecretScreen();
    setVisibility("hidden");
    await flush();
    const atHide = sessionCalls;
    setVisibility("visible");
    focusWindow();
    await flush();
    expect(sessionCalls - atHide, "one return sent two requests").toBe(1);
  });

  it("forgets the focus listener once the secret is found", async () => {
    vi.useFakeTimers();
    setupReady = true;
    await mountSecretScreen();
    await vi.advanceTimersByTimeAsync(3_100); // the first check finds it and moves to the claim step
    expect(document.getElementById("setupToken"), "the claim step never rendered").not.toBeNull();
    const afterSuccess = sessionCalls;
    expect(afterSuccess, "the first check never ran, so nothing below can be measured").toBeGreaterThan(0);
    focusWindow();
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sessionCalls - afterSuccess, "a screen no longer shown restarted its poll on focus").toBe(0);
  });
});

// What else the secret screen says: each runtime's instructions, and Check now's answer.
const SELF = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" };

describe("the setup wizard's secret step", () => {
  const render = async (node: boolean) => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ setupReady: false }), { status: 200 })));
    vi.useFakeTimers();
    const { renderSecret } = await import("../wizard");
    renderSecret(SELF as never, node);
    vi.useRealTimers();
    return document.getElementById("app")!.textContent!;
  };

  it("tells a Cloudflare relay to use Wrangler", async () => {
    const text = await render(false);
    expect(text).toContain("wrangler secret put ADMIN_SETUP_TOKEN");
    expect(text).not.toContain(".env");
  });

  // An operator who follows docs/self-host-cloudflare.mdx and then the wizard runs both, so each
  // command the wizard offers to copy is one the docs give whole: on a line of its own or in a code
  // span. A substring is not enough, since a shortened command is a substring of the documented one.
  it("offers a Cloudflare relay the commands docs/self-host-cloudflare.mdx gives", async () => {
    await render(false);
    // From the package directory, as theme.spec.ts reads: under jsdom, a URL built from
    // import.meta.url is an http one.
    const docs = readFileSync("../docs/self-host-cloudflare.mdx", "utf8");
    const lines = docs.split("\n").map((l) => l.trim());
    const copied = [...document.querySelectorAll("[data-copy]")].map((b) => b.getAttribute("data-copy")!);
    expect(copied, "control: the generator and the secret command").toHaveLength(2);
    for (const cmd of copied) {
      expect(lines.includes(cmd) || docs.includes(`\`${cmd}\``), `the docs do not give "${cmd}"`).toBe(true);
    }
  });

  it("tells a Node relay to edit .env and restart, with no Wrangler or Cloudflare", async () => {
    const text = await render(true);
    expect(text).toContain("ADMIN_SETUP_TOKEN=");
    expect(text).toContain(".env");
    expect(text).toMatch(/restart/i);
    expect(text).not.toMatch(/wrangler|cloudflare/i);
  });
});

// Check now before the secret exists has to say so, or pressing it looks broken.
describe("Check now on the secret step", () => {
  it("says the secret isn't set yet when it isn't", async () => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ setupReady: false }), { status: 200 })));
    const { renderSecret } = await import("../wizard");
    renderSecret(SELF as never);
    (document.getElementById("checknow") as HTMLButtonElement).click();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(document.getElementById("check-msg")?.textContent).toMatch(/isn't set yet/);
    expect(document.getElementById("check-msg")?.getAttribute("role")).toBe("status");
    vi.useRealTimers();
  });
});
