/**
 * Popover, rail and host-page details in a real layout: nothing in jsdom has one.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { inWidget, launch, openPage, openPopover } from "../helpers/popover-page";

let browser: Browser;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

describe("the screenshot's top-right corner", () => {
  it("takes a pin: the ✕ rides in the prompt's pill, not in the corner", async () => {
    const p = await openPage(browser, 1280);
    try {
      await p.locator(".bs-primary").click();
      await p.locator(".bs-surface").waitFor();
      const hit = await inWidget(p, (root) => {
        const el = root.elementFromPoint(1280 - 20, 24);
        return { surface: !!el?.closest(".bs-surface"), cancelInPill: !!root.querySelector(".bs-chip .bs-cancel") };
      });
      expect(hit.cancelInPill, "the ✕ is not in the pill").toBe(true);
      expect(hit.surface, "something covers the top-right corner").toBe(true);
    } finally { await p.context().close(); }
  });
});

describe("Submit keeps its width", () => {
  // In a font wider than the stylesheet's 9em floor allows for, as many Linux systems render the
  // widget's system-ui fallback. Verdana on macOS and Windows, DejaVu Sans on Linux: both are wide.
  it("in a wide font, the button is sized for its longest label from the start", async () => {
    const p = await openPopover(browser, 1280, { submitReply: { ok: false }, font: 'Verdana, "DejaVu Sans", sans-serif' });
    try {
      const width = () => inWidget(p, (root) => root.querySelector(".bs-send")!.getBoundingClientRect().width);
      const before = await width();
      expect(before, "control: the wide font reaches the button, past the 9em (126px) floor").toBeGreaterThan(126);
      await p.locator(".bs-title").fill("Broken");
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => {
        const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-send"));
        return host?.shadowRoot?.querySelector(".bs-send")?.textContent === "Submit again";
      });
      expect(await width()).toBe(before);
    } finally { await p.context().close(); }
  });

  it("a failure's longer label doesn't widen the button and re-wrap the footer", async () => {
    const p = await openPopover(browser, 1280, { submitReply: { ok: false } });
    try {
      const width = () => inWidget(p, (root) => root.querySelector(".bs-send")!.getBoundingClientRect().width);
      const before = await width();
      await p.locator(".bs-title").fill("Broken");
      await p.locator(".bs-send").click();
      await p.waitForFunction(() => {
        const host = [...document.querySelectorAll("body *")].find((e) => e.shadowRoot?.querySelector(".bs-send"));
        return host?.shadowRoot?.querySelector(".bs-send")?.textContent === "Submit again";
      });
      expect(await width()).toBe(before);
    } finally { await p.context().close(); }
  });
});

describe("the description says when it scrolls", () => {
  it("fades the edge that has more text past it", async () => {
    const p = await openPopover(browser, 1280);
    try {
      await p.locator(".bs-desc").fill(Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a long description.`).join("\n"));
      const cls = () => inWidget(p, (root) => [...root.querySelector(".bs-desc")!.classList].filter((c) => c.startsWith("bs-more")).sort());
      // Typing leaves the caret, and the scroll, at the end.
      expect(await cls(), "at the end, only the top edge has more").toEqual(["bs-more-above"]);
      const scrollTo = (where: "top" | "middle") => inWidget(p, new Function("root", `const d = root.querySelector(".bs-desc"); d.scrollTop = ${where === "top" ? 0 : "(d.scrollHeight - d.clientHeight) / 2"}; d.dispatchEvent(new Event("scroll"));`) as (r: ShadowRoot) => void);
      await scrollTo("top");
      expect(await cls(), "at the top, only the bottom edge has more").toEqual(["bs-more-below"]);
      await scrollTo("middle");
      expect(await cls(), "in the middle, both edges have more").toEqual(["bs-more-above", "bs-more-below"]);
      const short = await openPopover(browser, 1280);
      try {
        await short.locator(".bs-desc").fill("One line.");
        expect(await inWidget(short, (root) => root.querySelector(".bs-desc")!.className)).not.toMatch(/bs-more/);
      } finally { await short.context().close(); }
    } finally { await p.context().close(); }
  });
});

describe("the rail on a touch screen", () => {
  it("captions the camera where there's no hover to show the tooltip, and only there", async () => {
    for (const touch of [true, false]) {
      const p = await openPage(browser, touch ? 390 : 1280, { touch });
      try {
        const m = await inWidget(p, (root) => {
          const label = root.querySelector(".bs-rail-label") as HTMLElement;
          const r = label.getBoundingClientRect();
          return { shown: getComputedStyle(label).display !== "none" && r.width > 0, text: label.textContent, hidden: label.getAttribute("aria-hidden"), fits: r.width <= label.parentElement!.getBoundingClientRect().width };
        });
        expect(m.shown, touch ? "no caption on a touch screen" : "a caption where the tooltip works").toBe(touch);
        expect(m.text).toBe("Feedback");
        expect(m.hidden, "read out twice: the button is already named").toBe("true");
        if (touch) expect(m.fits, "the caption is wider than its button").toBe(true);
      } finally { await p.context().close(); }
    }
  });
});

describe("closing a form with typed text", () => {
  it("asks first, with both answers on one row at phone width, and Escape again keeps the text", async () => {
    const p = await openPopover(browser, 320);
    try {
      await p.locator(".bs-title").fill("Checkout button hidden");
      await p.keyboard.press("Escape");
      const m = await inWidget(p, (root) => {
        const btns = [...root.querySelectorAll(".bs-confirm button")].map((x) => x.getBoundingClientRect());
        const pop = root.querySelector(".bs-popover")!.getBoundingClientRect();
        return { tops: btns.map((r) => Math.round(r.top)), inside: btns.every((r) => r.left >= pop.left && r.right <= pop.right), focus: root.activeElement?.className, onScreen: pop.bottom <= innerHeight };
      });
      expect(m.tops[0], "Discard wrapped under Keep writing").toBe(m.tops[1]);
      expect(m.inside).toBe(true);
      expect(m.focus).toBe("bs-confirm-keep");
      expect(m.onScreen, "the question pushed the form off the screen").toBe(true);
      await p.keyboard.press("Escape");
      expect(await inWidget(p, (root) => ({ confirm: !!root.querySelector(".bs-confirm"), title: (root.querySelector(".bs-title") as HTMLTextAreaElement).value, focus: root.activeElement?.className })))
        .toEqual({ confirm: false, title: "Checkout button hidden", focus: "bs-title" });
    } finally { await p.context().close(); }
  });
});

describe("data-mask leaves out every match", () => {
  it("in the page, in an open shadow root, in a same-origin iframe, and when re-rendered mid-capture", async () => {
    const p = await openPage(browser, 1280, { embed: 'data-mask=".secret"' });
    try {
      await p.evaluate(() => {
        const box = (left: number, color: string) => `position:fixed;left:${left}px;top:200px;width:60px;height:60px;background:${color}`;
        const light = document.createElement("div"); light.className = "secret"; light.style.cssText = box(40, "rgb(255,0,0)");
        const host = document.createElement("div"); host.style.cssText = "position:fixed;left:140px;top:200px;width:60px;height:60px";
        const sr = host.attachShadow({ mode: "open" });
        const inner = document.createElement("div"); inner.className = "secret"; inner.style.cssText = "width:60px;height:60px;background:rgb(0,255,0)";
        sr.appendChild(inner);
        const frame = document.createElement("iframe"); frame.style.cssText = "position:fixed;left:240px;top:200px;width:60px;height:60px;border:0";
        frame.srcdoc = '<body style="margin:0"><div class="secret" style="width:60px;height:60px;background:rgb(0,0,255)"></div></body>';
        const late = document.createElement("div"); late.className = "secret"; late.id = "late"; late.style.cssText = box(340, "rgb(255,0,255)");
        const control = document.createElement("div"); control.style.cssText = box(440, "rgb(0,128,128)");
        document.body.append(light, host, frame, late, control);
        // A framework re-render: the masked node is replaced by a fresh one just after the press.
        document.addEventListener("click", () => setTimeout(() => {
          const old = document.getElementById("late")!; const fresh = old.cloneNode() as HTMLElement; old.replaceWith(fresh);
        }, 0), { once: true, capture: true });
      });
      await p.waitForFunction(() => (document.querySelector("iframe") as HTMLIFrameElement)?.contentDocument?.querySelector(".secret"));
      await p.locator(".bs-primary").click();
      await p.locator(".bs-surface").waitFor();
      const colors = await inWidget(p, (root) => {
        const c = root.querySelector("canvas.bs-frozen") as HTMLCanvasElement;
        const scale = c.width / innerWidth;
        const ctx = c.getContext("2d")!;
        return [70, 170, 270, 370, 470].map((x) => [...ctx.getImageData(Math.round(x * scale), Math.round(230 * scale), 1, 1).data.slice(0, 3)]);
      });
      expect(colors[0], "light DOM").not.toEqual([255, 0, 0]);
      expect(colors[1], "open shadow root").not.toEqual([0, 255, 0]);
      expect(colors[2], "same-origin iframe").not.toEqual([0, 0, 255]);
      expect(colors[3], "re-rendered after the press").not.toEqual([255, 0, 255]);
      expect(colors[4], "control: an unmasked box in the same capture is drawn").toEqual([0, 128, 128]);
    } finally { await p.context().close(); }
  });
});

describe("a right-to-left page", () => {
  it("the title isn't under the thumbnail, and typed RTL text still runs right to left", async () => {
    const p = await openPage(browser, 1280);
    try {
      await p.evaluate(() => { document.documentElement.dir = "rtl"; });
      await p.locator(".bs-primary").click();
      await p.locator(".bs-surface").click({ position: { x: 300, y: 300 } });
      await p.locator(".bs-title").waitFor();
      const m = await inWidget(p, (root) => {
        const t = root.querySelector(".bs-title") as HTMLElement;
        const r = t.getBoundingClientRect();
        const hits = [0.05, 0.5, 0.95].map((f) => root.elementFromPoint(r.left + r.width * f, r.top + r.height / 2)?.className);
        return { hits, dir: t.getAttribute("dir"), descDir: root.querySelector(".bs-desc")!.getAttribute("dir") };
      });
      expect(m.hits, "part of the title is covered").toEqual(["bs-title", "bs-title", "bs-title"]);
      expect(m.dir).toBe("auto");
      expect(m.descDir).toBe("auto");
    } finally { await p.context().close(); }
  });
});

describe("a page with body { zoom }", () => {
  it("keeps the form on screen and the screenshot lined up with the page", async () => {
    const p = await openPage(browser, 1280);
    try {
      await p.evaluate(() => {
        document.body.style.zoom = "1.5";
        const b = document.createElement("div");
        // 100px CSS at zoom 1.5: on screen from 150 to 300 across and down.
        b.style.cssText = "position:fixed;left:100px;top:100px;width:100px;height:100px;background:rgb(0,128,128)";
        document.body.appendChild(b);
        window.dispatchEvent(new Event("resize"));
      });
      await p.locator(".bs-primary").click();
      await p.locator(".bs-surface").waitFor();
      const pixel = await inWidget(p, (root) => {
        const c = root.querySelector("canvas.bs-frozen") as HTMLCanvasElement;
        const s = c.width / innerWidth;
        return [...c.getContext("2d")!.getImageData(Math.round(225 * s), Math.round(225 * s), 1, 1).data.slice(0, 3)];
      });
      expect(pixel, "the screenshot doesn't show the page as it was on screen").toEqual([0, 128, 128]);
      await p.locator(".bs-surface").click({ position: { x: 1100, y: 700 } });
      await p.locator(".bs-title").waitFor();
      await p.waitForTimeout(100);
      const box = await inWidget(p, (root) => { const r = root.querySelector(".bs-popover")!.getBoundingClientRect(); const s = root.querySelector(".bs-send")!.getBoundingClientRect(); return { right: r.right, bottom: r.bottom, sendBottom: s.bottom, vw: innerWidth, vh: innerHeight }; });
      expect(box.right, "the form runs off the right edge").toBeLessThanOrEqual(box.vw);
      expect(box.sendBottom, "Submit is below the screen").toBeLessThanOrEqual(box.vh);
    } finally { await p.context().close(); }
  });
});

describe("a page enforcing Trusted Types", () => {
  it("still mounts the widget and defines window.BurnsideSteps", async () => {
    const p = await openPage(browser, 1280, { csp: "require-trusted-types-for 'script'" });
    try {
      const m = await p.evaluate(() => ({ api: typeof (window as unknown as { BurnsideSteps?: unknown }).BurnsideSteps, root: !!document.querySelector("[data-burnside-steps]") }));
      expect(m).toEqual({ api: "object", root: true });
      expect(await inWidget(p, (root) => root.querySelectorAll(".bs-rail svg").length), "the icons are missing").toBe(2);
    } finally { await p.context().close(); }
  });
});
