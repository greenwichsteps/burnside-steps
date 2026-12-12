/**
 * A pinned embed boots.
 *
 * The docs offer pinning to an exact build, `widget-<version>.<hash>.js`, with Subresource
 * Integrity. A module script has no `document.currentScript`, and a lookup by
 * `script[src*="widget.js"]` misses a pinned name, which does not contain it: the widget would log
 * "no script element found" and do nothing. Served here under both names, on a page that
 * also carries an unrelated script, so a lookup that grabs the wrong tag fails too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Route } from "playwright-core";
import { readFileSync } from "node:fs";

const PAGE_ORIGIN = "https://customer.test";
const RELAY_ORIGIN = "https://relay.test";
const relayPublic = new URL("../../../relay/public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("widget-manifest.json", relayPublic), "utf8")) as { pinned: string; rolling: string };

const page = (file: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>pinned</title></head>
<body><main><p>Page</p></main>
<script src="${PAGE_ORIGIN}/other.js"></script>
<script type="module" src="${RELAY_ORIGIN}/${file}" data-project="fixture"></script></body></html>`;

async function answer(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  let res: { type: string; body: string | Buffer } | null = null;
  if (url.origin === PAGE_ORIGIN && url.pathname === "/pinned") res = { type: "text/html", body: page(manifest.pinned) };
  else if (url.origin === PAGE_ORIGIN && url.pathname === "/rolling") res = { type: "text/html", body: page(manifest.rolling) };
  else if (url.origin === PAGE_ORIGIN && url.pathname === "/other.js") res = { type: "text/javascript", body: "window.other = 1;" };
  else if (url.origin === RELAY_ORIGIN) {
    if (url.pathname === `/${manifest.pinned}` || url.pathname === "/widget.js") res = { type: "text/javascript", body: readFileSync(new URL(manifest.pinned, relayPublic)) };
    else if (/^\/widget-chunk-[\w-]+\.js$/.test(url.pathname)) res = { type: "text/javascript", body: readFileSync(new URL(url.pathname.slice(1), relayPublic)) };
    else if (url.pathname === "/api/widget-config" || url.pathname === "/api/ticket") res = { type: "application/json", body: "{}" };
  }
  if (!res) return route.fulfill({ status: 404, body: "" });
  await route.fulfill({ status: 200, contentType: res.type, body: res.body, headers: { "access-control-allow-origin": "*" } });
}

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser.close(); });

describe.each(["rolling", "pinned"])("an embed of the %s file", (which) => {
  it("finds its own script tag and shows the launcher", async () => {
    const context = await browser.newContext();
    try {
      await context.route("**/*", answer);
      const p = await context.newPage();
      const errors: string[] = [];
      p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await p.goto(`${PAGE_ORIGIN}/${which}`, { waitUntil: "networkidle" });
      await p.locator(".bs-primary").waitFor({ timeout: 15_000 }).catch(() => {});
      expect(errors.filter((e) => e.includes("BurnsideSteps")), "the widget reported a problem").toEqual([]);
      expect(await p.locator(".bs-primary").count(), "no launcher").toBe(1);
    } finally {
      await context.close();
    }
  }, 60_000);
});
