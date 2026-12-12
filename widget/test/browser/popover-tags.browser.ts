/**
 * The popover's footer is one row: tags on the left, the name control beside them, Send on the
 * right. Three expanded tags can overflow it, squeezing the chips until their names wrap ("Change /
 * wording") and wrapping the name control into a column that runs under Send. Layout, so it runs
 * the built widget in Chromium.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { launch, openPopover } from "../helpers/popover-page";

// Tags with long names, the case that overflows.
const TAGS = [{ id: "wording", name: "Change wording" }, { id: "explain", name: "Needs explanation" }, { id: "bug", name: "Bug" }];

let browser: Browser;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

async function openWithTags(width: number): Promise<Page> {
  const p = await openPopover(browser, width, { config: { tags: TAGS } });
  await p.locator(".bs-tag-add").click();
  await p.locator(".bs-tag-chip").first().waitFor();
  return p;
}

describe("the popover's footer with its tags expanded", () => {
  for (const width of [1280, 360]) {
    it(`keeps each tag on one line and nothing overlapping, at ${width}px`, async () => {
      const p = await openWithTags(width);
      try {
        const found = await p.evaluate(() => {
          const root = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-popover"))!.shadowRoot!;
          const box = (el: Element) => el.getBoundingClientRect();
          const lineHeight = (el: Element) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
          const chips = [...root.querySelectorAll(".bs-tag-chip")];
          // A chip's content box taller than one line means its name wrapped.
          const twoLines = (el: Element) => {
            const cs = getComputedStyle(el);
            const content = box(el).height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth);
            // min-height can pad the content box past one line without any wrapping; text lines are
            // what count.
            const range = document.createRange(); range.selectNodeContents(el);
            const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
            return lines > 1 || content > lineHeight(el) * 2.5;
          };
          const wrapped = chips.filter(twoLines).map((c) => c.textContent);
          const name = root.querySelector(".bs-pop-name")!;
          const nameWrapped = twoLines(name);
          const send = box(root.querySelector(".bs-send")!);
          const overlaps = [...chips, name].filter((el) => {
            const r = box(el);
            return r.left < send.right && r.right > send.left && r.top < send.bottom && r.bottom > send.top;
          }).map((el) => el.textContent);
          const pop = box(root.querySelector(".bs-popover")!);
          const outside = [...chips, name, root.querySelector(".bs-send")!].filter((el) => box(el).right > pop.right + 0.5 || box(el).left < pop.left - 0.5).map((el) => el.textContent);
          // As borderless text the name control reads as a caption. It wears the "＋ Tag" pill's
          // dashed border; that control is gone once tags expand, so compare the CSS.
          const nameBorder = getComputedStyle(name).borderTopStyle;
          return { chips: chips.length, wrapped, nameWrapped, overlaps, outside, nameBorder, nameText: name.textContent };
        });
        expect(found.chips, "control: the tags did not expand").toBe(3);
        expect(found.wrapped, "tags whose names wrapped").toEqual([]);
        expect(found.nameWrapped, "the name control wrapped").toBe(false);
        expect(found.nameText).toBe("＋ Your name");
        expect(found.nameBorder, "the name control has no outline, so it reads as plain text").toBe("dashed");
        expect(found.overlaps, "controls drawn over Send").toEqual([]);
        expect(found.outside, "controls past the popover's edge").toEqual([]);
      } finally {
        await p.context().close();
      }
    });
  }
});
