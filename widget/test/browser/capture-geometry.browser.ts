/**
 * The screenshot is the screen: same pixels in the same places, and no bigger than the screen.
 *
 * Measured in Chromium at a device pixel ratio of 2 on a 5,078px page, capturing the WHOLE page
 * allocates a 2530 x 10204 canvas (98 MB) before cropping it to the 2560 x 1600 viewport, and
 * snapdom decodes an image of the same size to draw it. That is 200 MB or more per report, growing
 * with page length, and past Safari's 16.7-million-pixel canvas cap on any long page. So the
 * capture renders only the viewport.
 *
 * Two things are checked, on the BUILT widget, in headless Chromium:
 *   - geometry: colored blocks at known page positions, on a scrolled page with a centered column,
 *     land at the same place in the frozen screenshot. A crop at the wrong offset moves every pin.
 *   - size: no canvas the capture creates is larger than the viewport at the capture's pixel ratio.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Route } from "playwright-core";
import { readFileSync } from "node:fs";

const PAGE_ORIGIN = "https://customer.test";
const RELAY_ORIGIN = "https://relay.test";
const relayPublic = new URL("../../../relay/public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("widget-manifest.json", relayPublic), "utf8")) as { pinned: string };

const VIEW = { width: 1000, height: 700 };
const SCROLL = 1300;
// Page coordinates. The column is 600px wide and centered, so it starts at x = 200 in a 1000px window.
const RED = { x: 260, y: 1500, w: 100, h: 100 };   // on screen at y = 200 after the scroll
const BLUE = { x: 640, y: 1800, w: 100, h: 100 };  // on screen at y = 500
const FIXTURE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>geometry</title>
<style>html,body{margin:0} body{background:#fff;max-width:600px;margin:0 auto;height:6000px;position:relative}
.b{position:absolute;width:100px;height:100px}</style></head><body>
<div class="b" style="left:${RED.x - 200}px;top:${RED.y}px;background:#ff0000"></div>
<div class="b" style="left:${BLUE.x - 200}px;top:${BLUE.y}px;background:#0000ff"></div>
<script type="module" src="${RELAY_ORIGIN}/widget.js" data-project="fixture"></script></body></html>`;

async function answer(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  let res: { type: string; body: string | Buffer } | null = null;
  if (url.origin === PAGE_ORIGIN && url.pathname === "/") res = { type: "text/html", body: FIXTURE };
  else if (url.origin === RELAY_ORIGIN) {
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

async function capture(dpr: number) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: dpr });
  try {
    await context.route("**/*", answer);
    const p = await context.newPage();
    // Every canvas size the page sets, so the largest allocation can be read back.
    await p.addInitScript(() => {
      const w = window as unknown as { __sizes: number[][] };
      w.__sizes = [];
      const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "height")!;
      Object.defineProperty(HTMLCanvasElement.prototype, "height", {
        get: d.get, set(v: number) { d.set!.call(this, v); w.__sizes.push([this.width, v]); }, configurable: true,
      });
    });
    await p.goto(PAGE_ORIGIN + "/", { waitUntil: "networkidle" });
    await p.evaluate((y) => scrollTo(0, y), SCROLL);
    await p.locator(".bs-primary").click();
    await p.locator(".bs-surface").waitFor({ timeout: 30_000 });
    return await p.evaluate(({ red, blue, scroll }) => {
      const root = document.querySelector("[data-burnside-steps]")!.shadowRoot!;
      const canvas = root.querySelector<HTMLCanvasElement>("canvas.bs-frozen")!;
      const ctx = canvas.getContext("2d")!;
      const k = canvas.width / innerWidth;
      const at = (x: number, y: number) => [...ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
      const center = (b: { x: number; y: number; w: number; h: number }) => at(b.x + b.w / 2, b.y - scroll + b.h / 2);
      return {
        size: [canvas.width, canvas.height],
        red: center(red), blue: center(blue),
        // Just outside each block, and the margin outside the centered column.
        aboveRed: at(red.x + red.w / 2, red.y - scroll - 12),
        leftOfBlue: at(blue.x - 12, blue.y - scroll + blue.h / 2),
        margin: at(60, 350),
        sizes: (window as unknown as { __sizes: number[][] }).__sizes,
      };
    }, { red: RED, blue: BLUE, scroll: SCROLL });
  } finally {
    await context.close();
  }
}

const near = (rgb: number[], want: number[]) => rgb.every((v, i) => Math.abs(v - want[i]!) <= 24);

describe.each([1, 2])("a capture at device pixel ratio %i", (dpr) => {
  let r: Awaited<ReturnType<typeof capture>>;
  beforeAll(async () => { r = await capture(dpr); }, 60_000);

  it("is the size of the viewport", () => {
    expect(r.size).toEqual([VIEW.width * dpr, VIEW.height * dpr]);
  });

  it("puts each block where it is on screen, on a scrolled page with a centered column", () => {
    expect(near(r.red, [255, 0, 0]), `red block at ${r.red}; canvases ${JSON.stringify(r.sizes)}`).toBe(true);
    expect(near(r.blue, [0, 0, 255]), `blue block at ${r.blue}`).toBe(true);
    expect(near(r.aboveRed, [255, 255, 255]), `above the red block ${r.aboveRed}`).toBe(true);
    expect(near(r.leftOfBlue, [255, 255, 255]), `left of the blue block ${r.leftOfBlue}`).toBe(true);
    expect(near(r.margin, [255, 255, 255]), `the margin outside the column ${r.margin}`).toBe(true);
  });

  it("never allocates a canvas larger than the viewport", () => {
    const limit = VIEW.width * dpr * VIEW.height * dpr * 1.05;
    const largest = Math.max(...r.sizes.map(([w, h]) => w! * h!));
    expect(r.sizes.length, "control: the capture's canvases were seen").toBeGreaterThan(0);
    expect(largest, `largest canvas ${JSON.stringify(r.sizes)}`).toBeLessThanOrEqual(limit);
  });
});
