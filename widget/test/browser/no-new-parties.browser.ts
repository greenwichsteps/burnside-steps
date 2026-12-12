/**
 * "No new parties", enforced where it can be seen: a real browser's network.
 *
 * THE RULE. A capture never sends the visitor's browser to a host the page had not
 * already used, apart from the relay the widget was loaded from. Google Fonts pages may embed their
 * faces from Google, because the page already contacted Google; a page that never loaded Typekit
 * must never see the widget contact Typekit.
 *
 * WHY THIS CANNOT BE A JSDOM TEST. Everything that decides the outcome happens in the browser:
 * which requests snapdom makes, which fonts the page has loaded by the time `document.fonts.ready`
 * settles, and which stylesheets are readable. The node suite tests the decision logic in
 * font-embed.ts; only this file sees what a capture actually asks the network for. snapdom's
 * fetching can change between minor versions, and a dependency bump can land such a change unseen,
 * so a manual check is not enough.
 *
 * HOW. Headless Chromium loads the BUILT widget, the artifact that ships, on fixture pages. Every
 * request is answered by `context.route`, so nothing leaves the machine and the "Google" and
 * "Typekit" hosts are fixtures with real hostnames. Hosts the page used = every request before the
 * camera is pressed. The capture window runs from the press until the submit reaches the relay.
 *
 * Resource timing is deliberately NOT the source: measured, Chromium leaves font loads out of it,
 * including a cold cross-origin one. The route and request events see them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page, type Request, type Route } from "playwright-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const PAGE_ORIGIN = "https://customer.test";
const RELAY_ORIGIN = "https://relay.test";
const RELAY_HOST = new URL(RELAY_ORIGIN).host;

const relayPublic = new URL("../../../relay/public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("widget-manifest.json", relayPublic), "utf8")) as { pinned: string };

// Any real woff2 will do; the bytes only have to be a font the browser accepts, so that loading,
// `document.fonts.ready` and snapdom's embedding all behave as they do on a customer's page. Taken
// from a dependency rather than committed, so widget/ carries no font binary of its own.
const require = createRequire(import.meta.url);
const FONT = readFileSync(join(dirname(require.resolve("@greenwichsteps/design-system/fonts.css")), "fonts", "Canela-Regular.woff2"));

const TEXT = "<p>The quick brown fox jumps over the lazy dog, again and again, until the paragraph wraps.</p>";
const page = (head: string, body = TEXT) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fixture</title>${head}` +
  `<style>body{background:#fff;margin:24px} p{width:460px;font-size:20px;line-height:30px}</style></head>` +
  `<body>${body}<script type="module" src="${RELAY_ORIGIN}/widget.js" data-project="fixture"></script></body></html>`;

/** Fixture pages, keyed by path on the customer origin. */
const PAGES: Record<string, string> = {
  // The documented embed: a <link> with no crossorigin attribute, so the sheet is unreadable to
  // script and snapdom has to fetch it again to see its @font-face rules.
  "/google": page(`<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fixture&display=swap"><style>p{font-family:Fixture,serif}</style>`),
  "/self-hosted": page(`<style>@font-face{font-family:Own;src:url(/fonts/own.woff2) format("woff2")} p{font-family:Own,serif}</style>`),
  "/no-web-fonts": page(`<style>p{font-family:Georgia,serif}</style>`),
  // Faces of a family the page DOES use, on hosts it never contacted. The Latin face is self-hosted;
  // the Cyrillic one is on Typekit (a listed font service) and the Greek one on a host no list
  // names. The text has neither script, so the browser downloads neither.
  //
  // While snapdom embeds only faces the browser loaded, neither host is contacted, with or without
  // the exclusion list. This page is for a release that embeds every face of a family. The list
  // would stop it reaching Typekit; nothing would stop it reaching the unlisted host, except this
  // test.
  "/unloaded-faces": page(
    `<style>@font-face{font-family:Kit;src:url(/fonts/own.woff2) format("woff2");unicode-range:U+0000-00FF}` +
    `@font-face{font-family:Kit;src:url(https://use.typekit.net/af/fixture/kit.woff2) format("woff2");unicode-range:U+0400-04FF}` +
    `@font-face{font-family:Kit;src:url(https://fonts.unlisted.test/kit-greek.woff2) format("woff2");unicode-range:U+0370-03FF}` +
    ` p{font-family:Kit,serif}</style>`,
  ),
  // The documented icon-font case. cdnjs is not a font service on the list, and the page used it.
  "/font-awesome": page(
    `<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">`,
    `${TEXT}<i class="fa-solid fa-camera" aria-hidden="true"></i>`,
  ),
};

/** Third-party responses, as those services send them (both send ACAO: *). */
const THIRD_PARTY: Record<string, { type: string; body: string | Buffer }> = {
  "https://fonts.googleapis.com/css2": {
    type: "text/css",
    body: `@font-face{font-family:'Fixture';font-style:normal;font-weight:400;font-display:swap;src:url(https://fonts.gstatic.com/s/fixture/v1/fixture.woff2) format('woff2')}`,
  },
  "https://fonts.gstatic.com/s/fixture/v1/fixture.woff2": { type: "font/woff2", body: FONT },
  "https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css": {
    type: "text/css",
    body: `@font-face{font-family:"Font Awesome 6 Free";font-weight:900;src:url(../webfonts/fa-solid-900.woff2) format("woff2")}` +
      `.fa-solid{font-family:"Font Awesome 6 Free";font-weight:900;font-style:normal;display:inline-block}.fa-camera:before{content:"\\f030"}`,
  },
  "https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/webfonts/fa-solid-900.woff2": { type: "font/woff2", body: FONT },
  "https://use.typekit.net/af/fixture/kit.woff2": { type: "font/woff2", body: FONT },
  "https://fonts.unlisted.test/kit-greek.woff2": { type: "font/woff2", body: FONT },
};

function relayResponse(url: URL): { type: string; body: string | Buffer } | null {
  if (url.pathname === "/widget.js") return { type: "text/javascript", body: readFileSync(new URL(manifest.pinned, relayPublic)) };
  if (/^\/widget-chunk-[\w-]+\.js$/.test(url.pathname)) return { type: "text/javascript", body: readFileSync(new URL(url.pathname.slice(1), relayPublic)) };
  if (url.pathname === "/api/widget-config") return { type: "application/json", body: "{}" };
  if (url.pathname === "/api/ticket") return { type: "application/json", body: "{}" };
  if (url.pathname === "/api/submit") return { type: "application/json", body: JSON.stringify({ ok: true, issueUrl: "https://issues.invalid/1" }) };
  return null;
}

async function answer(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  const key = url.origin + url.pathname;
  let res: { type: string; body: string | Buffer } | null = null;
  if (url.origin === PAGE_ORIGIN) {
    if (url.pathname === "/fonts/own.woff2") res = { type: "font/woff2", body: FONT };
    else if (PAGES[url.pathname]) res = { type: "text/html", body: PAGES[url.pathname]! };
  } else if (url.origin === RELAY_ORIGIN) {
    res = relayResponse(url);
  } else {
    res = THIRD_PARTY[key] ?? null;
  }
  if (!res) return route.fulfill({ status: 404, body: "" });
  await route.fulfill({ status: 200, contentType: res.type, body: res.body, headers: { "access-control-allow-origin": "*" } });
}

interface Outcome {
  /** Hosts requested before the camera was pressed. */
  used: string[];
  /** Hosts requested from the press until the report reached the relay. */
  duringCapture: string[];
  /** Hosts in the capture window that the page had not used, the relay aside. */
  newHosts: string[];
  /** The report's caveat, as submitted. */
  fontHostsSkipped: string[] | undefined;
  /** Whether the report carried a screenshot at all; the caveat is only sent with one. */
  screenshot: boolean;
}

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

/**
 * Loads a fixture, presses the camera, pins, sends, and reports which hosts each phase contacted.
 * `during` runs inside the capture window, so the harness can prove it sees a request there.
 */
async function capture(path: string, during?: (p: Page) => Promise<void>): Promise<Outcome> {
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  try {
    await context.route("**/*", answer);
    const log: string[] = [];
    // The context, not the page: it also sees requests from workers the page starts.
    context.on("request", (r: Request) => { log.push(r.url()); });

    const p = await context.newPage();
    await p.goto(PAGE_ORIGIN + path, { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready.then(() => undefined));
    await p.locator(".bs-primary").waitFor();
    const mark = log.length;

    const submitted = p.waitForRequest((r) => r.url() === `${RELAY_ORIGIN}/api/submit`, { timeout: 30_000 });
    await p.locator(".bs-primary").click();
    if (during) await during(p);
    await p.locator(".bs-surface").waitFor({ timeout: 30_000 });
    await p.locator(".bs-surface").click({ position: { x: 200, y: 120 } });
    await p.locator(".bs-title").fill("Fixture report");
    await p.locator(".bs-send").click();
    const submit = await submitted;

    const body = submit.postDataBuffer()?.toString("latin1") ?? "";
    const metaPart = /name="meta"\r\n\r\n([\s\S]*?)\r\n--/.exec(body)?.[1];
    const meta = metaPart ? JSON.parse(Buffer.from(metaPart, "latin1").toString("utf8")) as { fontHostsSkipped?: string[] } : {};

    const hostOf = (u: string) => { try { return new URL(u).host; } catch { return ""; } };
    const used = [...new Set(log.slice(0, mark).map(hostOf))].filter(Boolean).sort();
    const duringCapture = [...new Set(log.slice(mark).map(hostOf))].filter(Boolean).sort();
    return {
      used,
      duringCapture,
      newHosts: duringCapture.filter((h) => h !== RELAY_HOST && !used.includes(h)),
      fontHostsSkipped: meta.fontHostsSkipped,
      screenshot: body.includes('name="screenshot"'),
    };
  } finally {
    await context.close();
  }
}

describe("a capture contacts no host the page had not already used", () => {
  // A font load, because that is the request a regression would make and the kind resource timing
  // misses: if this harness could not see one, every test below would pass vacuously.
  it("the harness sees a font fetched from a new host during the capture, so a pass is not vacuous", async () => {
    const out = await capture("/no-web-fonts", (p) =>
      p.evaluate(() => { void new FontFace("Late", "url(https://fonts.unlisted.test/kit-greek.woff2)").load().catch(() => {}); }));
    expect(out.newHosts).toEqual(["fonts.unlisted.test"]);
  });

  it("Google Fonts: only the Google hosts the page used, and the face is embedded without a caveat", async () => {
    const out = await capture("/google");
    expect(out.used).toEqual(expect.arrayContaining(["fonts.googleapis.com", "fonts.gstatic.com"]));
    expect(out.newHosts).toEqual([]);
    expect(out.screenshot).toBe(true);
    expect(out.fontHostsSkipped).toBeUndefined();
  });

  it("self-hosted fonts: the page's own origin only", async () => {
    const out = await capture("/self-hosted");
    expect(out.newHosts).toEqual([]);
    for (const h of out.duringCapture) expect([RELAY_HOST, "customer.test"]).toContain(h);
    expect(out.fontHostsSkipped).toBeUndefined();
  });

  it("no web fonts: the capture contacts nothing but the relay", async () => {
    const out = await capture("/no-web-fonts");
    expect(out.duringCapture).toEqual([RELAY_HOST]);
    expect(out.fontHostsSkipped).toBeUndefined();
  });

  it("faces of a used family on hosts the page never contacted: neither is contacted, and the listed one is disclosed", async () => {
    const out = await capture("/unloaded-faces");
    for (const h of ["use.typekit.net", "fonts.unlisted.test"]) {
      expect(out.used).not.toContain(h);
      expect(out.duringCapture).not.toContain(h);
    }
    expect(out.newHosts).toEqual([]);
    expect(out.screenshot).toBe(true);
    // Only the listed host: the disclosure is about what the widget refused, and nothing refuses
    // an unlisted host. If snapdom ever fetches it, the assertions above fail instead.
    expect(out.fontHostsSkipped).toEqual(["use.typekit.net"]);
  });

  it("Font Awesome from cdnjs: only cdnjs, which the page used", async () => {
    const out = await capture("/font-awesome");
    expect(out.used).toContain("cdnjs.cloudflare.com");
    expect(out.newHosts).toEqual([]);
    expect(out.fontHostsSkipped).toBeUndefined();
  });
});
