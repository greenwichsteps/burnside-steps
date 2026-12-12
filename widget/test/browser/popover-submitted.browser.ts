/**
 * The success state in a real browser: Send turns into "Submitted", the fields lock, the notice is
 * drawn, focus stays in the popover, and the popover closes after the delay.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { inWidget, launch, openPopover } from "../helpers/popover-page";

let browser: Browser;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

describe("before success", () => {
  it("the empty polite region stays in the accessibility tree (not display:none)", async () => {
    const p = await openPopover(browser, 1280);
    try {
      const d = await inWidget(p, (root) => getComputedStyle(root.querySelector(".bs-notice")!).display);
      expect(d).not.toBe("none");
    } finally { await p.context().close(); }
  });
});

describe("after a successful submit", () => {
  it("reads Submitted, shows the dropped-screenshot notice, keeps focus, then closes", async () => {
    const p = await openPopover(browser, 1280, { submitReply: { ok: true, shotTooLarge: true } });
    try {
      await p.locator(".bs-title").fill("Broken");
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => {
        const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-popover"));
        return host?.shadowRoot?.querySelector(".bs-send")?.textContent === "Submitted";
      });
      const m = await inWidget(p, (root) => {
        const send = root.querySelector<HTMLButtonElement>(".bs-send")!;
        const notice = root.querySelector<HTMLElement>(".bs-notice")!;
        const r = notice.getBoundingClientRect();
        const title = root.querySelector<HTMLTextAreaElement>(".bs-title")!;
        const active = root.activeElement;
        return {
          label: send.textContent, disabled: send.disabled, titleDisabled: title.disabled,
          notice: notice.textContent, w: r.width, h: r.height, visibility: getComputedStyle(notice).visibility,
          focusInPopover: !!active && root.querySelector(".bs-popover")!.contains(active) || active === root.querySelector(".bs-popover"),
          bodyFocused: document.activeElement === document.body,
        };
      });
      expect(m.label).toBe("Submitted");
      expect(m.disabled).toBe(true);
      expect(m.titleDisabled).toBe(true);
      expect(m.notice).toBe("Submitted without the screenshot: it was too large to attach.");
      expect(m.w, "the notice is drawn").toBeGreaterThan(50);
      expect(m.h).toBeGreaterThan(8);
      expect(m.focusInPopover).toBe(true);
      expect(m.bodyFocused).toBe(false);

      // A notice gets 6 seconds, not the plain success's 1.5: still up at 4, gone by 8.
      await p.waitForTimeout(4000);
      expect(await inWidget(p, (root) => !!root.querySelector(".bs-popover")), "closed before the notice could be read").toBe(true);
      await p.waitForFunction(() => {
        const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-rail"));
        return !!host && !host.shadowRoot!.querySelector(".bs-popover");
      }, undefined, { timeout: 4000 });
    } finally { await p.context().close(); }
  }, 20000);

  it("the plain success notice is hidden: no box on screen", async () => {
    const p = await openPopover(browser, 1280, { submitReply: { ok: true } });
    try {
      await p.locator(".bs-title").fill("Broken");
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => {
        const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-popover"));
        return host?.shadowRoot?.querySelector(".bs-notice")?.textContent === "Feedback submitted";
      });
      const r = await inWidget(p, (root) => { const b = root.querySelector(".bs-notice")!.getBoundingClientRect(); return { w: b.width, h: b.height }; });
      expect(r.w).toBeLessThanOrEqual(1);
      expect(r.h).toBeLessThanOrEqual(1);
    } finally { await p.context().close(); }
  });
});
