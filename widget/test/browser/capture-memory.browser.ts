/**
 * Repeated reports do not grow the page's memory.
 *
 * Even with no whole-page canvas (capture-geometry), snapdom's default "soft" cache grows the
 * JavaScript heap about 0.18 MB per report without leveling off: 1.3 MB to 9.4 MB over 24 reports
 * at dpr 2. It keeps a fresh 167 KB copy of the page's embedded @font-face CSS for every capture,
 * one per report, and never drops the old ones. `cache: "disabled"` empties those caches each
 * capture: 5.06 MB at report 6, 5.70 MB at report 24, for about 11 ms more per capture. Measured
 * headless.
 *
 * The budget is between report 4 (after the screenshot library and its first allocations) and
 * report 24: the soft cache grew about 3.6 MB there, the disabled one about 0.6 MB.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Route } from "playwright-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const PAGE_ORIGIN = "https://customer.test";
const RELAY_ORIGIN = "https://relay.test";
const relayPublic = new URL("../../../relay/public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("widget-manifest.json", relayPublic), "utf8")) as { pinned: string };
const require = createRequire(import.meta.url);
// Real self-hosted webfonts, eight faces in use: the growth is the embedded @font-face CSS, so a
// page with one small face grows too little to tell apart. With a single face this test would pass
// with the soft cache.
const FONT_DIR = join(dirname(require.resolve("@greenwichsteps/design-system/fonts.css")), "fonts");
const FACES = ["Canela-Regular", "Canela-Light", "Canela-Medium", "CanelaText-Regular", "GT-America-Standard-Regular", "GT-America-Standard-Medium", "GT-America-Standard-Bold", "GT-America-Mono-Regular"];
const FONTS = Object.fromEntries(FACES.map((f) => [f, readFileSync(join(FONT_DIR, `${f}.woff2`))]));
const PARA = "The quick brown fox jumps over the lazy dog, again and again, until the paragraph wraps.";
const FIXTURE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>memory</title><style>
${FACES.map((f) => `@font-face{font-family:"${f}";src:url(/fonts/${f}.woff2) format("woff2")}`).join("\n")}
body{background:#fff;margin:24px;font-size:18px}</style></head><body>
${FACES.map((f) => `<p style="font-family:'${f}',serif">${PARA}</p>`).join("\n").repeat(3)}
<script type="module" src="${RELAY_ORIGIN}/widget.js" data-project="fixture"></script></body></html>`;

async function answer(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  let res: { type: string; body: string | Buffer } | null = null;
  if (url.origin === PAGE_ORIGIN) {
    if (url.pathname === "/") res = { type: "text/html", body: FIXTURE };
    else if (url.pathname.startsWith("/fonts/")) {
      const face = FONTS[url.pathname.slice("/fonts/".length).replace(/\.woff2$/, "")];
      if (face) res = { type: "font/woff2", body: face };
    }
  } else if (url.origin === RELAY_ORIGIN) {
    if (url.pathname === "/widget.js") res = { type: "text/javascript", body: readFileSync(new URL(manifest.pinned, relayPublic)) };
    else if (/^\/widget-chunk-[\w-]+\.js$/.test(url.pathname)) res = { type: "text/javascript", body: readFileSync(new URL(url.pathname.slice(1), relayPublic)) };
    else if (url.pathname === "/api/widget-config" || url.pathname === "/api/ticket") res = { type: "application/json", body: "{}" };
  }
  if (!res) return route.fulfill({ status: 404, body: "" });
  await route.fulfill({ status: 200, contentType: res.type, body: res.body, headers: { "access-control-allow-origin": "*" } });
}

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser.close(); });

describe("repeated reports", () => {
  it("do not grow the heap", async () => {
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 2 });
    try {
      await context.route("**/*", answer);
      const p = await context.newPage();
      const cdp = await context.newCDPSession(p);
      await cdp.send("Performance.enable");
      await p.goto(PAGE_ORIGIN + "/", { waitUntil: "networkidle" });
      const heap = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        await cdp.send("HeapProfiler.collectGarbage");
        const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
        return m.JSHeapUsedSize! / 1048576;
      };
      const report = async () => {
        await p.locator(".bs-primary").click();
        await p.locator(".bs-surface").waitFor({ timeout: 30_000 });
        await p.keyboard.press("Escape");
        await p.locator(".bs-surface").waitFor({ state: "detached", timeout: 30_000 });
      };
      for (let i = 0; i < 4; i++) await report();
      const at4 = await heap();
      for (let i = 0; i < 20; i++) await report();
      const at24 = await heap();
      expect(at24 - at4, `heap ${at4.toFixed(2)} MB at report 4, ${at24.toFixed(2)} MB at report 24`).toBeLessThan(1.5);
    } finally {
      await context.close();
    }
  }, 180_000);
});
