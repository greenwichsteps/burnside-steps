/**
 * Popover details that only a real layout shows: a dropped space, a close button too near the
 * title, an inherited cursor, a misaligned counter. jsdom has no layout.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inWidget, launch, openPopover } from "../helpers/popover-page";

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

let browser: Browser;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

describe("the name control keeps the space in 'as <name>'", () => {
  it("renders a gap between the 'as' text and the name", async () => {
    const p = await openPopover(browser, 1280);
    try {
      await p.locator(".bs-pop-name").click();
      await p.locator(".bs-name").fill("Jane Doe");
      await p.locator(".bs-name").press("Enter");
      const gap = await inWidget(p, (root) => {
        const btn = root.querySelector(".bs-pop-name")!;
        const text = btn.firstChild!;
        const r = document.createRange();
        r.selectNodeContents(text);
        const t = r.getBoundingClientRect();
        const b = btn.querySelector("b")!.getBoundingClientRect();
        return { textRight: t.right, nameLeft: b.left, text: btn.textContent, width: t.width };
      });
      expect(gap.text).toBe("as Jane Doe");
      expect(gap.width, "the text box was measured").toBeGreaterThan(0);
      expect(gap.nameLeft - gap.textRight, "gap between 'as' and the name").toBeGreaterThan(0);
    } finally { await p.context().close(); }
  });
});

describe("the close button has its own space above the title", () => {
  for (const width of [1280, 375]) {
    it(`leaves at least 8px between the close button and the title text, at ${width}px`, async () => {
      const p = await openPopover(browser, width);
      try {
        const m = await inWidget(p, (root) => {
          const close = root.querySelector(".bs-pop-close")!.getBoundingClientRect();
          const title = root.querySelector<HTMLElement>(".bs-title")!;
          const t = title.getBoundingClientRect();
          // The input's text starts below its own top padding.
          const textTop = t.top + parseFloat(getComputedStyle(title).paddingTop);
          const thumb = root.querySelector(".bs-pop-thumb")!.getBoundingClientRect();
          const card = root.querySelector(".bs-popover")!.getBoundingClientRect();
          return { closeBottom: close.bottom, textTop, thumbTopInCard: thumb.top - card.top, thumbRightInCard: card.right - thumb.right };
        });
        expect(m.textTop - m.closeBottom, `close bottom ${m.closeBottom}, text top ${m.textTop}`).toBeGreaterThanOrEqual(8);
        expect(m.thumbTopInCard, "thumbnail stays in the top-right").toBeLessThanOrEqual(14);
        expect(m.thumbRightInCard).toBeLessThanOrEqual(14);
      } finally { await p.context().close(); }
    });
  }
});

describe("the popover does not inherit the annotator's crosshair", () => {
  it("gives each kind of control its own cursor", async () => {
    const p = await openPopover(browser, 1280);
    try {
      const c = await inWidget(p, (root) => {
        const cur = (sel: string) => getComputedStyle(root.querySelector(sel)!).cursor;
        return {
          root: cur(".bs-popover"), send: cur(".bs-send"), title: cur(".bs-title"), desc: cur(".bs-desc"),
          close: cur(".bs-pop-close"), thumb: cur(".bs-pop-thumb"), name: cur(".bs-pop-name"), foot: cur(".bs-pop-foot"),
        };
      });
      expect(c.root, "plain text and the card itself").toBe("default");
      expect(c.send).toBe("pointer");
      expect(c.close).toBe("pointer");
      expect(c.name).toBe("pointer");
      expect(c.title).toBe("text");
      expect(c.desc).toBe("text");
    } finally { await p.context().close(); }
  });

  it("keeps the credit text on the default cursor, the thumbnail on pointer, and the locked screenshot on default", async () => {
    const p = await openPopover(browser, 1280);
    try {
      const c = await inWidget(p, (root) => {
        const cur = (sel: string) => { const el = root.querySelector(sel); return el ? getComputedStyle(el).cursor : "absent"; };
        return { credit: cur(".bs-pop-credit"), thumb: cur(".bs-pop-thumb"), surface: cur(".bs-surface") };
      });
      // The credit is plain text, not a link; it must read as text, not as a target.
      expect(c.credit).toBe("default");
      expect(c.thumb).toBe("pointer");
      // Once the form is up the pin is locked, so the surface no longer aims anything and
      // a crosshair there would invite a click that does nothing.
      expect(c.surface).toBe("default");
    } finally { await p.context().close(); }
  });
});

describe("the 'N left' counter sits under the title field", () => {
  for (const withThumb of [true, false]) {
    it(`aligns with the title's right edge, ${withThumb ? "with" : "without"} a thumbnail`, async () => {
      const p = await openPopover(browser, 1280);
      try {
        // No capture means no thumbnail; removing it yields the same DOM the comment-only path renders.
        if (!withThumb) await inWidget(p, (root) => root.querySelector(".bs-pop-thumb")!.remove());
        await p.locator(".bs-title").fill("x".repeat(110));
        const m = await inWidget(p, (root) => {
          const t = root.querySelector(".bs-title")!.getBoundingClientRect();
          const c = root.querySelector(".bs-title-count")!;
          const r = c.getBoundingClientRect();
          // Right edge of the counter's TEXT, since the box may be wider than the words in it.
          const range = document.createRange();
          range.selectNodeContents(c);
          return { titleRight: t.right, titleBottom: t.bottom, countBoxRight: r.right, textRight: range.getBoundingClientRect().right, countTop: r.top, text: c.textContent };
        });
        expect(m.text).toBe("10 left");
        expect(Math.abs(m.countBoxRight - m.titleRight), `box right ${m.countBoxRight} vs title ${m.titleRight}`).toBeLessThanOrEqual(1);
        expect(Math.abs(m.textRight - m.titleRight), `text right ${m.textRight} vs title ${m.titleRight}`).toBeLessThanOrEqual(1);
        expect(m.countTop - m.titleBottom, "directly under the title").toBeLessThanOrEqual(6);
        expect(m.countTop - m.titleBottom).toBeGreaterThanOrEqual(0);
      } finally { await p.context().close(); }
    });
  }
});

describe("the screenshot thumbnail opens a large view", () => {
  const state = (p: import("playwright-core").Page) => inWidget(p, (root) => {
    const v = root.querySelector(".bs-viewer");
    const a = root.activeElement;
    const f = v?.querySelector(".bs-viewer-frame")?.getBoundingClientRect();
    return {
      open: !!v,
      focusInViewer: !!v && !!a && v.contains(a),
      focusIsThumb: !!a && a.classList.contains("bs-pop-thumb"),
      popoverOpen: !!root.querySelector(".bs-popover"),
      frameWidth: f?.width ?? 0,
      closeLabel: v?.querySelector("button")?.getAttribute("aria-label") ?? null,
      pin: !!v?.querySelector(".bs-viewer-pin"),
      canvas: !!v?.querySelector("canvas"),
    };
  });

  it("is a button named 'View screenshot'", async () => {
    const p = await openPopover(browser, 1280);
    try {
      const t = await inWidget(p, (root) => { const e = root.querySelector(".bs-pop-thumb")!; return { tag: e.tagName, label: e.getAttribute("aria-label") }; });
      expect(t).toEqual({ tag: "BUTTON", label: "View screenshot" });
    } finally { await p.context().close(); }
  });

  for (const key of ["Enter", "Space", "click"]) {
    it(`opens by ${key}, keeps focus inside, is wider than 60% of the viewport, and Escape closes only the view`, async () => {
      const p = await openPopover(browser, 1280);
      try {
        const thumb = p.locator(".bs-pop-thumb");
        if (key === "click") await thumb.click(); else { await thumb.focus(); await p.keyboard.press(key === "Space" ? " " : key); }
        await p.locator(".bs-viewer").waitFor();
        let s = await state(p);
        expect(s.open && s.canvas && s.pin, "the view shows the screenshot and its pin").toBe(true);
        expect(s.focusInViewer, "focus moved into the view").toBe(true);
        expect(s.frameWidth, "view width").toBeGreaterThan(1280 * 0.6);
        expect(s.closeLabel).toBe("Close screenshot");
        // Tabbing must not leave the view, either direction.
        await p.keyboard.press("Tab");
        expect((await state(p)).focusInViewer, "Tab left the view").toBe(true);
        await p.keyboard.press("Shift+Tab");
        expect((await state(p)).focusInViewer, "Shift+Tab left the view").toBe(true);
        await p.keyboard.press("Escape");
        s = await state(p);
        expect(s.open, "Escape closes the view").toBe(false);
        expect(s.popoverOpen, "Escape must not also close the popover").toBe(true);
        expect(s.focusIsThumb, "focus returns to the thumbnail").toBe(true);
        // A second Escape is the popover's own and closes it. Waited for explicitly, and a thrown
        // error here is a failure, not a pass.
        await p.keyboard.press("Escape");
        await p.locator(".bs-title").waitFor({ state: "detached" });
        expect(await p.locator(".bs-title").count(), "the popover closed").toBe(0);
      } finally { await p.context().close(); }
    });
  }

  it("closes with its button and returns focus to the thumbnail", async () => {
    const p = await openPopover(browser, 1280);
    try {
      await p.locator(".bs-pop-thumb").click();
      await p.locator(".bs-viewer-close").click();
      const s = await state(p);
      expect(s.open).toBe(false);
      expect(s.focusIsThumb).toBe(true);
      expect(s.popoverOpen).toBe(true);
    } finally { await p.context().close(); }
  });

  for (const colorScheme of ["light", "dark"] as const) {
    it(`has no axe violations with the view open (${colorScheme})`, async () => {
      const p = await openPopover(browser, 1280, { colorScheme });
      try {
        await p.locator(".bs-pop-thumb").click();
        await p.locator(".bs-viewer").waitFor();
        await p.addScriptTag({ content: axeSource });
        const out = await p.evaluate(async () => {
          // @ts-expect-error injected by the test
          const res = await window.axe.run(document, { resultTypes: ["violations"], rules: { region: { enabled: false } } });
          // @ts-expect-error injected by the test
          const sawViewer = (await window.axe.run(document, { runOnly: ["aria-dialog-name"], resultTypes: ["passes"] })).passes.length;
          return { v: res.violations.map((x: { id: string; nodes: { html: string }[] }) => `${x.id}: ${x.nodes[0]!.html.slice(0, 100)}`), sawViewer };
        });
        expect(out.v).toEqual([]);
        expect(out.sawViewer, "axe inspected the dialog").toBeGreaterThan(0);
      } finally { await p.context().close(); }
    });
  }

  it("is modal to screen readers: aria-modal, and everything behind it inert, restored exactly", async () => {
    const p = await openPopover(browser, 1280);
    try {
      // Something already inert before the view opens must still be inert after it closes.
      await inWidget(p, (root) => { root.querySelector(".bs-pop-foot")!.setAttribute("inert", ""); });
      await p.locator(".bs-pop-thumb").click();
      await p.locator(".bs-viewer").waitFor();
      const open = await inWidget(p, (root) => {
        const q = (s: string) => root.querySelector<HTMLElement>(s)!;
        return {
          modal: q(".bs-viewer").getAttribute("aria-modal"),
          title: q(".bs-title").matches(":is([inert], [inert] *)"), desc: q(".bs-desc").matches(":is([inert], [inert] *)"),
          send: q(".bs-send").matches(":is([inert], [inert] *)"), surface: q(".bs-surface").matches(":is([inert], [inert] *)"),
          close: q(".bs-viewer-close").matches(":is([inert], [inert] *)"),
        };
      });
      expect(open).toEqual({ modal: "true", title: true, desc: true, send: true, surface: true, close: false });
      await p.keyboard.press("Escape");
      const after = await inWidget(p, (root) => {
        const q = (s: string) => root.querySelector<HTMLElement>(s)!;
        return {
          title: q(".bs-title").matches(":is([inert], [inert] *)"), desc: q(".bs-desc").matches(":is([inert], [inert] *)"),
          surface: q(".bs-surface").matches(":is([inert], [inert] *)"), thumb: q(".bs-pop-thumb").matches(":is([inert], [inert] *)"),
          foot: q(".bs-pop-foot").hasAttribute("inert"), focus: root.activeElement?.className,
        };
      });
      expect(after).toEqual({ title: false, desc: false, surface: false, thumb: false, foot: true, focus: "bs-pop-thumb" });
    } finally { await p.context().close(); }
  });

  it("draws the thumbnail without stretching it: the pin dot sits where the pin is in the visible crop", async () => {
    // Placed near the right edge, where a stretched drawing and a cropped one disagree most.
    const p = await openPopover(browser, 1280, { pinAt: { x: 1000, y: 400 } });
    try {
      const m = await inWidget(p, (root) => {
        const thumb = root.querySelector<HTMLElement>(".bs-pop-thumb")!;
        const tb = thumb.getBoundingClientRect();
        const dot = root.querySelector<HTMLElement>(".bs-pop-thumb-pin")!.getBoundingClientRect();
        const surface = root.querySelector(".bs-surface")!.getBoundingClientRect();
        // The pin was placed at (1000,400) on the surface.
        const px = (1000 - surface.left) / surface.width;
        return { px, dotXFrac: (dot.left + dot.width / 2 - tb.left) / tb.width, boxRatio: tb.width / tb.height, srcRatio: surface.width / surface.height, tbW: tb.width };
      });
      // The surface is wider than the 64x45 box, so the crop keeps the full height and shows a window
      // of the width, centered on the pin and held inside the image. The dot is the pin's place in it.
      const visible = m.boxRatio / m.srcRatio;
      expect(m.srcRatio).toBeGreaterThan(m.boxRatio);
      const start = Math.min(Math.max(m.px - visible / 2, 0), 1 - visible);
      const expected = (m.px - start) / visible;
      expect(Math.abs(m.dotXFrac - expected) * m.tbW, `dot at ${m.dotXFrac}, expected ${expected}`).toBeLessThanOrEqual(1);
    } finally { await p.context().close(); }
  });

  for (const width of [1280, 375]) {
    it(`keeps the close button off the image, at ${width}px`, async () => {
      const p = await openPopover(browser, width);
      try {
        await p.locator(".bs-pop-thumb").click();
        await p.locator(".bs-viewer").waitFor();
        const r = await inWidget(p, (root) => {
          const f = root.querySelector(".bs-viewer-frame")!.getBoundingClientRect();
          const c = root.querySelector(".bs-viewer-close")!.getBoundingClientRect();
          return { overlap: c.left < f.right && c.right > f.left && c.top < f.bottom && c.bottom > f.top, fTop: f.top, cBottom: c.bottom, w: f.width };
        });
        expect(r.overlap, `close bottom ${r.cBottom}, image top ${r.fTop}`).toBe(false);
        expect(r.w).toBeGreaterThan(width * 0.6);
      } finally { await p.context().close(); }
    });
  }
});
