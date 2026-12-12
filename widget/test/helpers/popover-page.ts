/**
 * Shared Chromium harness for the popover's layout checks. Runs the BUILT widget from relay/public
 * on a fixture page, and opens the popover the way a reporter does: camera, then a pin on the
 * frozen page.
 */
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import { readFileSync } from "node:fs";

const PAGE = "https://customer.test/";
const RELAY = "https://relay.test";
const relayPublic = new URL("../../../relay/public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("widget-manifest.json", relayPublic), "utf8")) as { pinned: string };

/** Extra attributes for the embed tag, set by openPage (`data-mask`). */
let embedAttrs = "";
/** A Content-Security-Policy header for the page itself, set by openPage. */
let pageCsp = "";
const html = (dryRun: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fixture</title>` +
  `<style>body{margin:24px;font-family:Georgia,serif}</style></head><body><p>A page to report on.</p>` +
  `<script type="module" src="${RELAY}/widget.js" data-project="fixture"${dryRun ? " data-dry-run" : ""}${embedAttrs}></script></body></html>`;

async function answer(route: Route, submitReply?: object, config?: object): Promise<void> {
  const url = new URL(route.request().url());
  const js = (file: string) => route.fulfill({ contentType: "text/javascript", body: readFileSync(new URL(file, relayPublic)), headers: { "access-control-allow-origin": "*" } });
  if (url.href === PAGE) return route.fulfill({ contentType: "text/html", body: html(!submitReply), ...(pageCsp ? { headers: { "content-security-policy": pageCsp } } : {}) });
  if (url.origin === RELAY && url.pathname === "/widget.js") return js(manifest.pinned);
  if (url.origin === RELAY && /^\/widget-chunk-[\w-]+\.js$/.test(url.pathname)) return js(url.pathname.slice(1));
  if (submitReply && url.origin === RELAY && url.pathname === "/api/submit") return route.fulfill({ contentType: "application/json", body: JSON.stringify(submitReply), headers: { "access-control-allow-origin": "*" } });
  if (config && url.origin === RELAY && url.pathname === "/api/widget-config") return route.fulfill({ contentType: "application/json", body: JSON.stringify(config), headers: { "access-control-allow-origin": "*" } });
  if (url.origin === RELAY && url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "application/json", body: "{}", headers: { "access-control-allow-origin": "*" } });
  return route.fulfill({ status: 404, body: "" });
}

export const launch = (): Promise<Browser> => chromium.launch();

/** The fixture page with the widget loaded and nothing opened. `touch` emulates a phone:
 *  no hover, so `(hover: none)` rules apply. */
export async function openPage(browser: Browser, width: number, opts: { touch?: boolean; submitReply?: object; embed?: string; csp?: string } = {}): Promise<Page> {
  embedAttrs = opts.embed ? ` ${opts.embed}` : "";
  pageCsp = opts.csp ?? "";
  const context = await browser.newContext({ viewport: { width, height: 800 }, ...(opts.touch ? { isMobile: true, hasTouch: true } : {}) });
  await context.route("**/*", (r) => answer(r, opts.submitReply));
  const p = await context.newPage();
  await p.goto(PAGE, { waitUntil: "networkidle" });
  await p.locator(".bs-primary").waitFor();
  return p;
}

/** `config` is what /api/widget-config answers (an empty object when absent). `font` replaces the
 *  widget's font stack before the form opens, for checks that must hold in a wider font. */
export async function openPopover(browser: Browser, width: number, opts: { colorScheme?: "light" | "dark"; pinAt?: { x: number; y: number }; submitReply?: object; config?: object; font?: string } = {}): Promise<Page> {
  embedAttrs = "";
  pageCsp = "";
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: opts.colorScheme ?? "light" });
  await context.route("**/*", (r) => answer(r, opts.submitReply, opts.config));
  const p = await context.newPage();
  await p.goto(PAGE, { waitUntil: "networkidle" });
  if (opts.font) {
    await p.evaluate((font) => {
      const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-primary"))!;
      const style = document.createElement("style");
      style.textContent = `.bs-popover { --bs-font-sans: ${font}; font-family: ${font}; }`;
      host.shadowRoot!.appendChild(style);
    }, opts.font);
  }
  await p.locator(".bs-primary").click();
  await p.locator(".bs-surface").click({ position: opts.pinAt ?? { x: 120, y: 120 } });
  await p.locator(".bs-title").waitFor();
  // The popover moves focus to the title on a 0ms timer. A test that moves focus first can lose that
  // race and have it taken back, so settle here: the popover is open once the title has focus.
  await p.waitForFunction(() => {
    const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-title"));
    return host?.shadowRoot?.activeElement?.classList.contains("bs-title") === true;
  });
  return p;
}

/**
 * Runs `fn` with the widget's shadow root. Serialized into the page, so it cannot close over test
 * state. Found by the widget's host attribute, so it works before the form opens too.
 */
export function inWidget<T>(p: Page, fn: (root: ShadowRoot) => T): Promise<T> {
  const src = fn.toString();
  return p.evaluate((s) => {
    const host = document.querySelector("[data-burnside-steps]")!;
    return (0, eval)(`(${s})`)(host.shadowRoot!);
  }, src);
}
