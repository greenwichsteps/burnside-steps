/**
 * In a real browser: select page text, press Comment, and the draft starts from it.
 *
 * Its own fixture rather than popover-page.ts's, because it needs selectable copy, a text field and
 * an element the embed masks. Runs the BUILT widget from relay/public, like the other suites.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { readFileSync } from "node:fs";

const PAGE = "https://customer.test/";
const RELAY = "https://relay.test";
const relayPublic = new URL("../../../relay/public/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("widget-manifest.json", relayPublic), "utf8")) as { pinned: string };
const COPY = "Our pricing is simple and fair.";

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fixture</title>` +
  `<style>body{margin:24px;font:18px/1.5 Georgia,serif} p{margin:0 0 16px}</style></head><body>` +
  `<p id="copy">${COPY}</p>` +
  `<p id="mixed">Account: <span class="secret">4242-4242</span> on file.</p>` +
  `<input id="field" value="typed by the visitor">` +
  `<script type="module" src="${RELAY}/widget.js" data-project="fixture" data-mask=".secret"></script></body></html>`;

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

async function page(): Promise<{ p: Page; submitted: () => Record<string, unknown> | null }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  let meta: Record<string, unknown> | null = null;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const js = (file: string) => route.fulfill({ contentType: "text/javascript", body: readFileSync(new URL(file, relayPublic)), headers: { "access-control-allow-origin": "*" } });
    if (url.href === PAGE) return route.fulfill({ contentType: "text/html", body: html });
    if (url.origin === RELAY && url.pathname === "/widget.js") return js(manifest.pinned);
    if (url.origin === RELAY && /^\/widget-chunk-[\w-]+\.js$/.test(url.pathname)) return js(url.pathname.slice(1));
    if (url.origin === RELAY && url.pathname === "/api/submit") {
      const body = route.request().postDataBuffer()?.toString("utf8") ?? "";
      const m = body.match(/name="meta"\r\n\r\n([\s\S]*?)\r\n--/);
      meta = m?.[1] ? JSON.parse(m[1]) : null;
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }), headers: { "access-control-allow-origin": "*" } });
    }
    if (url.origin === RELAY && url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "application/json", body: "{}", headers: { "access-control-allow-origin": "*" } });
    return route.fulfill({ status: 404, body: "" });
  });
  const p = await context.newPage();
  await p.goto(PAGE, { waitUntil: "networkidle" });
  await p.locator(".bs-primary").waitFor();
  return { p, submitted: () => meta };
}

/** Selects the whole text of `#id`, by script. */
const selectAll = (p: Page, id: string) => p.evaluate((i) => {
  const el = document.getElementById(i)!;
  const r = document.createRange(); r.selectNodeContents(el);
  const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
}, id);

const inShadow = <T>(p: Page, fn: (root: ShadowRoot) => T): Promise<T> => p.evaluate((s) => {
  const host = document.querySelector("[data-burnside-steps]")!;
  return (0, eval)(`(${s})`)(host.shadowRoot!);
}, fn.toString());

const quoteVisible = (p: Page) => inShadow(p, (root) => {
  const b = root.querySelector<HTMLElement>(".bs-quote");
  return !!b && !b.hidden && b.getBoundingClientRect().width > 0;
});
/** The button debounces selectionchange (quote.ts SETTLE_MS); this waits longer than that. */
const settle = (p: Page) => p.waitForTimeout(350);

describe("select, then comment", () => {
  it("selecting page text shows Comment; pressing it opens the popover with the text quoted, Details empty, and the pin placed", async () => {
    const { p } = await page();
    try {
      // A real mouse selection, so the browser's own default actions are in play.
      const box = (await p.locator("#copy").boundingBox())!;
      await p.mouse.move(box.x + 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
      await p.mouse.up();
      await settle(p);
      expect(await quoteVisible(p)).toBe(true);
      await p.locator(".bs-quote").click();
      await p.locator(".bs-popover").waitFor();
      expect(await inShadow(p, (root) => root.querySelector(".bs-quoted-text")?.textContent)).toBe(COPY);
      expect(await p.locator(".bs-desc").inputValue()).toBe("");
      expect(await inShadow(p, (root) => !!root.querySelector(".bs-pin"))).toBe(true);
    } finally { await p.context().close(); }
  });

  // Just after the selection's last character, so the pin covers none of the quoted text.
  it("the submitted meta carries quote and the pin just after the selection, clear of its text", async () => {
    const { p, submitted } = await page();
    try {
      await selectAll(p, "copy");
      const sel = await p.evaluate(() => {
        const lines = [...getSelection()!.getRangeAt(0).getClientRects()].filter((l) => l.width > 0).map((l) => ({ left: l.left, top: l.top, right: l.right, bottom: l.bottom }));
        return { lines, w: innerWidth, h: innerHeight };
      });
      const last = sel.lines[sel.lines.length - 1]!;
      const r = { x: (last.right + 16) / sel.w, y: (last.top + last.bottom) / 2 / sel.h };
      await settle(p);
      await p.locator(".bs-quote").click();
      await p.locator(".bs-title").fill("Pricing copy");
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => document.querySelector("[data-burnside-steps]")!.shadowRoot!.querySelector(".bs-send")?.textContent === "Submitted");
      const meta = submitted()!;
      expect(meta.quote).toBe(COPY);
      // Details starts empty, and the quote is sent anyway.
      expect(meta.description).toBeUndefined();
      const pin = meta.pin as { xPct: number; yPct: number };
      expect(pin.xPct).toBeCloseTo(r.x, 2);
      expect(pin.yPct).toBeCloseTo(r.y, 2);
      // The property itself: the pin's 22px circle overlaps no line of the selected text.
      const [px, py] = [pin.xPct * sel.w, pin.yPct * sel.h];
      const covered = sel.lines.filter((l) => px + 11 > l.left && px - 11 < l.right && py + 11 > l.top && py - 11 < l.bottom);
      expect(covered, "the pin sits on the quoted text").toEqual([]);
    } finally { await p.context().close(); }
  });

  it("the rail's screenshot button picks up the selection too, by mouse", async () => {
    const { p } = await page();
    try {
      await selectAll(p, "copy");
      await p.locator(".bs-primary").click();
      await p.locator(".bs-popover").waitFor();
      expect(await inShadow(p, (root) => root.querySelector(".bs-quoted-text")?.textContent)).toBe(COPY);
    } finally { await p.context().close(); }
  });

  it("and by keyboard: Tab to the rail button, then Enter", async () => {
    const { p } = await page();
    try {
      await selectAll(p, "copy");
      await inShadow(p, (root) => root.querySelector<HTMLElement>(".bs-primary")!.focus());
      expect(await p.evaluate(() => getSelection()!.toString())).toBe("Our pricing is simple and fair.");
      await p.keyboard.press("Enter");
      await p.locator(".bs-popover").waitFor();
      expect(await inShadow(p, (root) => root.querySelector(".bs-quoted-text")?.textContent)).toBe(COPY);
    } finally { await p.context().close(); }
  });

  it("no Comment button for a selection in the input, in the widget, or over the masked element", async () => {
    const { p } = await page();
    try {
      await p.locator("#field").selectText();
      await settle(p);
      expect(await quoteVisible(p), "input").toBe(false);

      await p.evaluate(() => {
        const el = document.getElementById("mixed")!;
        const secret = el.querySelector(".secret")!.firstChild!;
        const r = document.createRange(); r.setStart(el.firstChild!, 0); r.setEnd(secret, 4);
        (document.activeElement as HTMLElement | null)?.blur();
        const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
      });
      await settle(p);
      expect(await quoteVisible(p), "masked").toBe(false);
      // And the rail does not quote it either: the normal pin flow starts.
      await p.locator(".bs-primary").click();
      await p.locator(".bs-surface").waitFor();
      expect(await inShadow(p, (root) => !!root.querySelector(".bs-popover"))).toBe(false);
      await p.keyboard.press("Escape");

      await p.evaluate(() => {
        // Plain copy directly before the widget, so nothing else in the range (the masked span,
        // the input) could be what refuses it.
        const host = document.querySelector("[data-burnside-steps]")!;
        const tail = document.createElement("p"); tail.textContent = "Tail copy"; host.before(tail);
        (document.activeElement as HTMLElement | null)?.blur();
        const r = document.createRange(); r.setStart(tail.firstChild!, 0); r.setEndAfter(host);
        const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
      });
      await settle(p);
      expect(await quoteVisible(p), "spans the widget").toBe(false);
    } finally { await p.context().close(); }
  });

  it("with nothing selected the flow is unchanged", async () => {
    const { p } = await page();
    try {
      await settle(p);
      expect(await quoteVisible(p)).toBe(false);
      await p.locator(".bs-primary").click();
      await p.locator(".bs-surface").waitFor();
      expect(await inShadow(p, (root) => !!root.querySelector(".bs-popover"))).toBe(false);
      await p.locator(".bs-surface").click({ position: { x: 200, y: 200 } });
      await p.locator(".bs-popover").waitFor();
      expect(await p.locator(".bs-desc").inputValue()).toBe("");
    } finally { await p.context().close(); }
  });

  it("Comment is hidden while the widget is open and returns after close", async () => {
    const { p } = await page();
    try {
      await selectAll(p, "copy");
      await settle(p);
      await p.locator(".bs-quote").click();
      await p.locator(".bs-popover").waitFor();
      expect(await quoteVisible(p), "while open").toBe(false);
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector("[data-burnside-steps]")!.shadowRoot!.querySelector(".bs-popover"));
      await selectAll(p, "copy");
      await settle(p);
      expect(await quoteVisible(p), "after close").toBe(true);
    } finally { await p.context().close(); }
  });
  // A press inside the widget that is not an open (dragging the rail) must not
  // leave a snapshot behind for a later keyboard open, after the text was deselected.
  it("a rail drag does not leave a stale quote for a later keyboard open", async () => {
    const { p } = await page();
    try {
      await selectAll(p, "copy");
      const handle = p.locator(".bs-drag-handle");
      const hb = (await handle.boundingBox())!;
      await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await p.mouse.down();
      await p.mouse.up();
      await p.evaluate(() => getSelection()!.removeAllRanges());
      await inShadow(p, (root) => root.querySelector<HTMLElement>(".bs-primary")!.focus());
      await p.keyboard.press("Enter");
      await p.locator(".bs-surface").waitFor();
      expect(await inShadow(p, (root) => !!root.querySelector(".bs-popover")), "no quote, so the pin step is shown").toBe(false);
    } finally { await p.context().close(); }
  });

  it("a canceled quoted report leaves nothing for the next one", async () => {
    const { p } = await page();
    try {
      await selectAll(p, "copy");
      await settle(p);
      await p.locator(".bs-quote").click();
      await p.locator(".bs-popover").waitFor();
      await p.locator(".bs-pop-close").click();
      await p.waitForFunction(() => !document.querySelector("[data-burnside-steps]")!.shadowRoot!.querySelector(".bs-popover"));
      await p.evaluate(() => getSelection()!.removeAllRanges());
      await inShadow(p, (root) => root.querySelector<HTMLElement>(".bs-primary")!.focus());
      await p.keyboard.press("Enter");
      await p.locator(".bs-surface").waitFor();
      expect(await inShadow(p, (root) => !!root.querySelector(".bs-popover"))).toBe(false);
    } finally { await p.context().close(); }
  });

  // A reporter who removes the quote has removed it as far as they can see, so it is not sent
  // behind their back.
  it("removing the quote drops it from the report", async () => {
    const { p, submitted } = await page();
    try {
      await selectAll(p, "copy");
      await settle(p);
      await p.locator(".bs-quote").click();
      await p.locator(".bs-title").fill("Pricing copy");
      await p.locator(".bs-quoted-remove").click();
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => document.querySelector("[data-burnside-steps]")!.shadowRoot!.querySelector(".bs-send")?.textContent === "Submitted");
      expect(submitted()!.quote).toBeUndefined();
    } finally { await p.context().close(); }
  });

  it("Suggest a rewrite sends the edit beside the untouched original", async () => {
    const { p, submitted } = await page();
    try {
      await selectAll(p, "copy");
      await settle(p);
      await p.locator(".bs-quote").click();
      await p.locator(".bs-title").fill("Pricing copy");
      await p.locator(".bs-rewrite").click();
      await p.locator(".bs-desc").press("End");
      await p.keyboard.type(" Really.");
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => document.querySelector("[data-burnside-steps]")!.shadowRoot!.querySelector(".bs-send")?.textContent === "Submitted");
      expect(submitted()!.quote).toBe(COPY);
      expect(submitted()!.description).toBe(`${COPY} Really.`);
    } finally { await p.context().close(); }
  });
});

