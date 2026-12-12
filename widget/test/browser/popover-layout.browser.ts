/**
 * The popover's title field must be clickable along its whole width.
 *
 * The screenshot preview is absolutely positioned in the card's top-right corner, over the row
 * the title sits in. Giving the title padding-right moves its TEXT clear of the preview and leaves
 * its BOX underneath: measuring the boxes reads as fixed, while elementFromPoint at 95% of the
 * field still returns the preview's <canvas>. Only hit-testing a real layout can see that, so this
 * runs the built widget in Chromium, like no-new-parties.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { launch, openPopover } from "../helpers/popover-page";

let browser: Browser;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

describe("the popover's title field is not covered by the screenshot preview", () => {
  for (const width of [1280, 360]) {
    it(`every point along the field hits the field, at ${width}px`, async () => {
      const p = await openPopover(browser, width);
      try {
        // A long title, so the case is the one that matters: text reaching the right edge.
        await p.locator(".bs-title").fill("The checkout button overlaps the cookie banner on narrow screens and cannot be pressed");
        const misses = await p.evaluate(() => {
          const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-title"))!;
          const root = host.shadowRoot!;
          const title = root.querySelector<HTMLTextAreaElement>(".bs-title")!;
          if (!root.querySelector(".bs-pop-thumb")) return ["no preview rendered, so nothing was tested"];
          const r = title.getBoundingClientRect();
          const out: string[] = [];
          for (let pct = 1; pct <= 99; pct += 2) {
            const x = r.left + (r.width * pct) / 100;
            const hit = root.elementFromPoint(x, r.top + r.height / 2);
            if (hit !== title) out.push(`${pct}% -> ${hit ? hit.tagName.toLowerCase() + (hit.className ? "." + String(hit.className) : "") : "nothing"}`);
          }
          return out;
        });
        expect(misses, "points along the title that a click does not reach").toEqual([]);
      } finally {
        await p.context().close();
      }
    });
  }

  // The other direction: narrowing the field must not clear the preview merely by being tiny. The
  // box ends where padding-right would end the text (measured 22px short of the preview at 1280),
  // so what a reporter sees is the same either way; the bound allows that and little more.
  it("ends just short of the preview rather than shrinking out of its way", async () => {
    const p = await openPopover(browser, 1280);
    try {
      const gap = await p.evaluate(() => {
        const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-title"))!;
        const root = host.shadowRoot!;
        const title = root.querySelector(".bs-title")!.getBoundingClientRect();
        const thumb = root.querySelector(".bs-pop-thumb")!.getBoundingClientRect();
        return thumb.left - title.right;
      });
      expect(gap, "title overlaps the preview").toBeGreaterThanOrEqual(0);
      expect(gap, "title stops well short of the preview").toBeLessThanOrEqual(24);
    } finally {
      await p.context().close();
    }
  });
});
