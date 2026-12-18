/**
 * Every panel screen, laid out by a real Chromium at 1280px and 375px in both themes, checked for
 * what jsdom cannot see: horizontal scroll, stack children with no gap between them, axe with
 * contrast, text in the display serif, and color swatches the height of their input.
 *
 * Not part of `pnpm test`: `pnpm --dir admin test:browser`, after
 * `pnpm --dir admin exec playwright-core install chromium-headless-shell`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { authGeometry, checkPage, kitFile, knownAxeMatched, KNOWN_AXE, openPanel, SELECT_WIDTHS, squeezedSelects, type Finding } from "./layout-checks";
import { SCREENS } from "./fixtures";

const STYLES = ["tokens.css", "themes/burnside.css", "themes/dark.css", "ui.css", "admin/styles.css"];
const WIDTHS = [1280, 375] as const;
const THEMES = ["light", "dark"] as const;

let browser: Browser;
let harnessJs: string;
let files: Record<string, string | Buffer>;

beforeAll(async () => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL("./harness.ts", import.meta.url))],
    bundle: true, format: "iife", write: false, target: ["es2020"],
  });
  harnessJs = out.outputFiles[0]!.text;
  files = {
    "tokens.css": readFileSync(kitFile("tokens.css")),
    "themes/burnside.css": readFileSync(kitFile("themes/burnside.css")),
    "themes/dark.css": readFileSync(kitFile("themes/dark.css")),
    "ui.css": readFileSync(kitFile("ui.css")),
    "admin/styles.css": readFileSync(new URL("../../styles.css", import.meta.url)),
    "identity/burnside/icon.svg": readFileSync(kitFile("identity/burnside/icon.svg")),
    "identity/burnside/wordmark-short-light.svg": readFileSync(kitFile("identity/burnside/wordmark-short-light.svg")),
    "identity/burnside/wordmark-short-dark.svg": readFileSync(kitFile("identity/burnside/wordmark-short-dark.svg")),
  };
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); });

/** Renders `screen` and runs its scenario's interaction. Throws if the page threw while doing it. */
async function open(screen: string, width: number, theme: "light" | "dark"): Promise<Page> {
  const s = SCREENS[screen];
  if (!s) throw new Error(`no fixture scenario named ${screen}`);
  // Dates on screen follow the viewer's zone, and the fixtures' dates are pinned to UTC.
  const page = await (await browser.newContext({ timezoneId: "UTC" })).newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await openPanel(page, { styles: STYLES, harnessJs, fixtures: s.fixtures, theme, width, files });
  await page.evaluate((name) => window.__render(name), screen);
  await s.after?.(page);
  // The state the scenario is named for, so a fixture that drifted fails here rather than passing
  // every check on a plainer screen. Closed on failure: the caller never gets the page to close.
  try { await s.ready(page); } catch (e) { await page.context().close(); throw new Error(`${screen} never reached its state: ${(e as Error).message}`); }
  if (errors.length) throw new Error(`${screen} threw: ${errors.join("; ")}`);
  return page;
}

async function findingsFor(screen: string, width: number, theme: "light" | "dark", inject?: (page: Page) => Promise<unknown>): Promise<Finding[]> {
  const page = await open(screen, width, theme);
  try {
    await inject?.(page);
    return await checkPage(page);
  } finally {
    await page.context().close();
  }
}

async function onScreen<T>(screen: string, width: number, fn: (page: Page) => Promise<T>): Promise<T> {
  const page = await open(screen, width, "light");
  try { return await fn(page); } finally { await page.context().close(); }
}

it("the harness renders exactly the screens the fixtures describe", async () => {
  const page = await open("projects", 1280, "light");
  try {
    const names = await page.evaluate(() => window.__screens);
    expect([...names].sort()).toEqual(Object.keys(SCREENS).sort());
  } finally {
    await page.context().close();
  }
});

// An exception that no longer matches is a stale one: it would hide a future violation at that node.
describe("every recorded axe exception still matches", () => {
  // Skipped while the list is empty. An entry added to KNOWN_AXE is checked here, and fails when
  // its node stops matching.
  it.skipIf(KNOWN_AXE.length === 0)("each entry still matches its node", async () => {
    for (const k of KNOWN_AXE) {
      const page = await open(k.seenOn, 1280, "light");
      try {
        await checkPage(page);
        expect(await knownAxeMatched(page), `remove ${k.id} at ${k.target} from KNOWN_AXE`).toContain(`${k.id} at ${k.target}`);
      } finally {
        await page.context().close();
      }
    }
  });
});

// Each check, shown to report on a layout broken in exactly its way, and shown NOT to report on the
// same screen unbroken: without the control, a check that reports on everything passes here too.
describe("the checks catch a broken layout", () => {
  const css = (rule: string) => (page: Page) => page.addStyleTag({ content: rule });
  const cases: { check: Finding["check"]; screen: string; inject: (page: Page) => Promise<unknown>; what: string }[] = [
    { check: "gap", screen: "projects", what: "stack margins zeroed", inject: css(".ds-stack > * + * { margin-block-start: 0 !important }") },
    { check: "scroll", screen: "projects", what: "a main column wider than the phone", inject: css(".ds-app__main { min-width: 900px }") },
    { check: "font", screen: "projects", what: "the page title in the display face", inject: css(".ds-pagehead__title { font-family: var(--ds-font-display) }") },
    { check: "axe", screen: "projects", what: "an unlabeled input in main", inject: (page) => page.evaluate(() => { document.querySelector("main")!.append(document.createElement("input")); }) },
    { check: "swatch", screen: "project-edit-key", what: "tag swatches shorter than their inputs", inject: css(".tag-color { block-size: 20px !important; align-self: auto !important }") },
    // The accent's half of the swatch check: it has no row to stretch in, so it is compared with
    // the page's first input.
    { check: "swatch", screen: "project-edit-key", what: "the accent swatch shorter than an input", inject: css("#accent { block-size: 20px !important }") },
    { check: "hidden", screen: "project-edit-key", what: "a hidden note drawn as a block", inject: css("#tags-empty { display: block !important }") },
  ];
  const controls = new Map<string, Promise<Finding[]>>();
  const control = (screen: string) => {
    if (!controls.has(screen)) controls.set(screen, findingsFor(screen, 375, "light"));
    return controls.get(screen)!;
  };
  for (const c of cases) {
    it(`${c.check}: ${c.what} on ${c.screen} at 375 light`, async () => {
      const broken = (await findingsFor(c.screen, 375, "light", c.inject)).filter((f) => f.check === c.check);
      expect(broken.length, `the ${c.check} check did not report the injected break`).toBeGreaterThan(0);
      const clean = (await control(c.screen)).filter((f) => f.check === c.check);
      expect(clean, `the ${c.check} check reports on the unbroken screen`).toEqual([]);
    });
  }
});

describe("every panel screen lays out cleanly", () => {
  for (const screen of Object.keys(SCREENS)) {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        it(`${screen} at ${width} ${theme}`, async () => {
          expect(await findingsFor(screen, width, theme)).toEqual([]);
        });
      }
    }
  }
});

/**
 * The pixels of a Playwright PNG screenshot: 8-bit RGB or RGBA, not interlaced, which is what it
 * writes.
 */
function decodePng(png: Buffer): { width: number; height: number; at: (x: number, y: number) => [number, number, number] } {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), depth = png[24], type = png[25], interlace = png[28];
  if (depth !== 8 || (type !== 2 && type !== 6) || interlace !== 0) throw new Error(`unexpected PNG: depth ${depth}, type ${type}, interlace ${interlace}`);
  const chunks: Buffer[] = [];
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o), kind = png.toString("ascii", o + 4, o + 8);
    if (kind === "IDAT") chunks.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const bpp = type === 6 ? 4 : 3, stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!, row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp]! : 0, b = y ? px[(y - 1) * stride + x]! : 0, c = x >= bpp && y ? px[(y - 1) * stride + x - bpp]! : 0;
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1
        : (() => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; })();
      px[y * stride + x] = (row[x]! + pred) & 0xff;
    }
  }
  return { width, height, at: (x, y) => [px[y * stride + x * bpp]!, px[y * stride + x * bpp + 1]!, px[y * stride + x * bpp + 2]!] };
}

// What needs a real layout. Each is a property the five checks do not state on their own; the
// numbers in the comments were measured in this Chromium.
describe("measured in a real layout", () => {
  const box = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; });

  // The scroll check compares scrollWidth with innerWidth. With classic scrollbars a long page's
  // vertical bar takes a gutter out of the layout width, and overflow narrower than the gutter would
  // pass; this Chromium overlays them (clientWidth === innerWidth on a page taller than the window).
  it("the browser's scrollbars take no width, so the scroll check sees all of an overflow", async () => {
    for (const width of WIDTHS) {
      const [inner, client, tall] = await onScreen("project-edit-key", width, (p) => p.evaluate(() => [innerWidth, document.documentElement.clientWidth, document.documentElement.scrollHeight > innerHeight]));
      expect(tall, "control: the page is not taller than the viewport").toBe(true);
      expect(client, `a scrollbar gutter at ${width}`).toBe(inner);
    }
  });

  // On a phone the sidebar is one bar, not a block of wrapped items above every screen, and Menu
  // opens the rest over the page without moving it.
  it("on a phone the sidebar is one bar, and Menu opens the menu over the page", async () => {
    await onScreen("projects", 375, async (page) => {
      const before = await page.evaluate(() => ({ side: document.querySelector(".ds-app__sidebar")!.getBoundingClientRect().height, title: document.getElementById("page-title")!.getBoundingClientRect().top, menu: getComputedStyle(document.getElementById("app-menu")!).display }));
      expect(before.side, "the bar is taller than one row").toBeLessThanOrEqual(64);
      expect(before.menu, "the menu shows before it's opened").toBe("none");
      await page.click("#nav-menu");
      const after = await page.evaluate(() => {
        const menu = document.getElementById("app-menu")!.getBoundingClientRect();
        const items = [...document.querySelectorAll("#app-menu .ds-sidenav__item")].map((i) => i.getBoundingClientRect());
        const hit = items.map((r) => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".ds-sidenav__item") != null);
        return { title: document.getElementById("page-title")!.getBoundingClientRect().top, menuH: menu.height, heights: items.map((r) => r.height), hit, sameLeft: new Set(items.map((r) => Math.round(r.left))).size };
      });
      expect(after.menuH, "control: the menu didn't open").toBeGreaterThan(100);
      expect(after.title, "opening the menu moved the page").toBe(before.title);
      expect(after.hit.every(Boolean), "an item is under something else").toBe(true);
      expect(Math.min(...after.heights), "an item is under 44px").toBeGreaterThanOrEqual(44);
      expect(after.sameLeft, "the items aren't one list").toBe(1);
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => getComputedStyle(document.getElementById("app-menu")!).display)).toBe("none");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("nav-menu");
    });
    await onScreen("projects", 1280, async (page) => {
      const m = await page.evaluate(() => ({ toggle: getComputedStyle(document.getElementById("nav-menu")!).display, menu: getComputedStyle(document.getElementById("app-menu")!).display }));
      expect(m).toEqual({ toggle: "none", menu: "flex" });
    });
  });

  it("a connect form's status reads at least as large as its steps, and heavier", async () => {
    const m = await onScreen("integrations: none connected", 1280, (p) => p.evaluate(() => {
      const font = (el: Element) => { const c = getComputedStyle(el); return { size: parseFloat(c.fontSize), weight: Number(c.fontWeight) }; };
      return { status: font(document.querySelector(".app-status")!), step: font(document.querySelector(".ds-numbered li")!), how: font(document.querySelector("[id$='-token-how']")!) };
    }));
    expect(m.status.size, "the status is smaller than the steps").toBeGreaterThanOrEqual(m.step.size);
    expect(m.status.weight).toBeGreaterThan(m.step.weight);
    expect(m.how.weight, "the subheading reads as one").toBeGreaterThanOrEqual(700);
  });

  for (const width of WIDTHS) {
    // Integrations: inside each tracker's body the visible children are evenly spaced, an empty
    // message region adds no space, and the three sections sit one loose gap apart.
    for (const screen of ["integrations: none connected", "integrations: linear connected"]) {
      it(`${screen}: an empty message region adds no space, and the sections are evenly spaced, at ${width}`, async () => {
        await onScreen(screen, width, async (page) => {
          const secs = await page.evaluate(() => [...document.querySelectorAll(".ds-settings__section")].map((c) => {
            const body = c.querySelector(".ds-settings__body")!;
            const kids = [...body.children].filter((k) => k.getBoundingClientRect().height > 0).map((k) => k.getBoundingClientRect());
            return { gaps: kids.slice(1).map((k, i) => Math.round(k.top - kids[i]!.bottom)), empty: [...body.querySelectorAll('[role="status"]')].every((m) => m.getBoundingClientRect().height === 0), rect: c.getBoundingClientRect().toJSON() as DOMRect };
          }));
          expect(secs.length).toBe(3);
          for (const c of secs) {
            // A connected body is its status line and its buttons (the badge sits beside the
            // heading), so it has one gap; the not-connected bodies carry the evenness check.
            expect(c.gaps.length, "control: a section body has fewer than two visible children").toBeGreaterThanOrEqual(1);
            expect(c.empty, "control: a message region is not empty").toBe(true);
            expect(new Set(c.gaps).size, `uneven gaps in a section body: ${c.gaps}`).toBe(1);
          }
          const between = secs.slice(1).map((c, i) => Math.round(c.rect.top - secs[i]!.rect.bottom));
          expect(new Set(between).size, `uneven gaps between sections: ${between}`).toBe(1);
        });
      });
    }

    // Screenshots: label 8px above its control in both fields (the .ds-field grid gap).
    it(`screenshots: each label sits the same distance above its control, at ${width}`, async () => {
      await onScreen("screenshots", width, async (page) => {
        const gaps = await page.evaluate(() => [...document.querySelectorAll("main .ds-field")].map((f) => {
          const l = f.querySelector("label")!.getBoundingClientRect(), i = f.querySelector(".ds-input, .ds-select")!.getBoundingClientRect();
          return Math.round(i.top - l.bottom);
        }));
        expect(gaps.length).toBe(2);
        expect(gaps[0]).toBeGreaterThan(0);
        expect(gaps[1]).toBe(gaps[0]);
      });
    });

    // Twice: the real sentence is long enough to wrap under the input with no rule at all, so a
    // short one is what holds `.ds-field--inline > .ds-help { flex: 1 0 100% }` (without it, a short hint
    // sits beside Remove).
    for (const hintText of [null, "Add the scheme."] as const) {
      // On a phone the address takes the whole line and Remove goes under it: beside it the field
      // would show about 15 characters. The hint wraps under the input either way.
      it(`a site address with ${hintText ? "a short" : "an"} error: Remove ${width < 460 ? "goes under" : "stays beside"} the input and the hint wraps under it, at ${width}`, async () => {
        await onScreen("project-edit-invalid", width, async (page) => {
          if (hintText) await page.locator("#origins > .ds-field:first-child [data-field-hint]").evaluate((el, t) => { el.textContent = t; }, hintText);
          const input = await box(page, "#origin-0");
          const del = await box(page, "#origins > .ds-field:first-child .origin-del");
          const hint = await box(page, "#origins > .ds-field:first-child [data-field-hint]");
          if (width < 460) {
            expect(del.top, "Remove is not under the input").toBeGreaterThan(input.bottom);
            const row = await box(page, "#origins > .ds-field:first-child");
            expect(input.right - input.left, "the address doesn't take its row").toBeGreaterThan(row.right - row.left - 1);
          } else {
            expect(del.top, "Remove is not on the input's line").toBeGreaterThanOrEqual(input.top);
            expect(del.bottom, "Remove is not on the input's line").toBeLessThanOrEqual(input.bottom);
            expect(del.left, "Remove overlaps the input").toBeGreaterThan(input.right);
          }
          expect(hint.top, "the hint is not under the input").toBeGreaterThan(input.bottom);
          expect(Math.abs(hint.left - input.left), "the hint does not start under the input").toBeLessThan(1);
        });
      });
    }

    // The Connection select heads the tracker's block, so it lines up with the Tracker
    // fieldset above it rather than sitting indented in a box of its own; the connect form it opens
    // starts on the same edge.
    it(`the Connection select and its connect form start at the Tracker fieldset's left edge, at ${width}`, async () => {
      await onScreen("project page: connect another", width, async (page) => {
        const tracker = await box(page, "#sec-dest-title ~ * fieldset, .ds-settings__section[aria-labelledby='sec-dest-title'] fieldset");
        const select = await box(page, "#linear-connection");
        const token = await box(page, "#pc-linear-token");
        expect(select.height, "control: the select is laid out").toBeGreaterThan(0);
        expect(select.top, "the select is not below the Tracker choices").toBeGreaterThan(tracker.bottom);
        expect(Math.abs(select.left - tracker.left), `select at ${select.left}, fieldset at ${tracker.left}`).toBeLessThan(1);
        expect(token.top, "the connect form is not under the select").toBeGreaterThan(select.bottom);
        expect(Math.abs(token.left - tracker.left), `key field at ${token.left}, fieldset at ${tracker.left}`).toBeLessThan(1);
      });
    });

    // The swatch's color reaches its border on every side: sampled 2px inside each edge's middle
    // (inside the 1px border) and at the center, against the tag's own color, #d1242f.
    it(`a tag swatch is filled to its border with its color, at ${width}`, async () => {
      await onScreen("project-edit-key", width, async (page) => {
        const swatch = page.locator(".tag-row .tag-color").first();
        await swatch.scrollIntoViewIfNeeded();
        const img = decodePng(await swatch.screenshot({ animations: "disabled", caret: "hide" }));
        const w = img.width, h = img.height, mx = w >> 1, my = h >> 1;
        const points: [string, number, number][] = [["center", mx, my], ["top", mx, 2], ["bottom", mx, h - 3], ["left", 2, my], ["right", w - 3, my]];
        const off = points.map(([where, x, y]) => [where, img.at(x, y)] as const)
          .filter(([, [r, g, b]]) => Math.abs(r - 0xd1) > 6 || Math.abs(g - 0x24) > 6 || Math.abs(b - 0x2f) > 6)
          .map(([where, c]) => `${where} rgb(${c.join(",")})`);
        expect(off, "points inside the swatch's border that are not its color").toEqual([]);
      });
    });
  }

  // Desktop: the foot ends 16px (the sidebar's padding; plus its 1px border on a phone) above the
  // sidebar's bottom at 900px tall. Phone: in the open menu the foot follows the nav by the menu's
  // gap, and the nav is a list of items none of which has been stretched.
  it("the sidebar foot sits at the bottom on desktop, and nothing in the open phone menu stretches", async () => {
    const measure = (page: Page) => page.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const side = document.querySelector(".ds-app__sidebar")!, cs = getComputedStyle(side);
      const menu = document.getElementById("app-menu")!, ms = getComputedStyle(menu);
      return { side: r(".ds-app__sidebar").toJSON() as DOMRect, menu: r("#app-menu").toJSON() as DOMRect, nav: r(".ds-sidenav").toJSON() as DOMRect, foot: r(".ds-app__sidebar-foot").toJSON() as DOMRect, gap: parseFloat(ms.rowGap), pad: parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth), menuPad: parseFloat(ms.paddingBottom) + parseFloat(ms.borderBottomWidth), innerHeight,
        navLines: new Set([...document.querySelectorAll(".ds-sidenav .ds-sidenav__item")].map((i) => Math.round(i.getBoundingClientRect().top))).size,
        // An item's own box, from its line and padding, rather than its rendered height: a stretched
        // row stretches its items with it, so measuring them would agree with whatever the row did.
        // Or its minimum height, 44px on a phone for a tap target, when that's taller.
        navItemHeight: (() => { const c = getComputedStyle(document.querySelector(".ds-sidenav .ds-sidenav__item")!); return Math.max(parseFloat(c.minBlockSize) || 0, parseFloat(c.lineHeight) + parseFloat(c.paddingTop) + parseFloat(c.paddingBottom) + parseFloat(c.borderTopWidth) + parseFloat(c.borderBottomWidth)); })(),
        navGap: parseFloat(getComputedStyle(document.querySelector(".ds-sidenav")!).rowGap) };
    });
    const desk = await onScreen("integrations: none connected", 1280, measure);
    expect(desk.side.bottom).toBeCloseTo(desk.innerHeight, 0);
    expect(desk.side.bottom - desk.foot.bottom).toBeCloseTo(desk.pad, 0);
    const phone = await onScreen("integrations: none connected", 375, async (page) => { await page.click("#nav-menu"); return measure(page); });
    expect(phone.foot.top - phone.nav.bottom, "space between the nav and the foot").toBeCloseTo(phone.gap, 0);
    expect(phone.menu.bottom - phone.foot.bottom, "space under the foot").toBeCloseTo(phone.menuPad, 0);
    expect(phone.navLines, "control: the open menu's items aren't one per line").toBeGreaterThanOrEqual(3);
    // The nav is exactly as tall as its lines of items: no row of it has been stretched.
    expect(phone.nav.height).toBeCloseTo(phone.navLines * phone.navItemHeight + (phone.navLines - 1) * phone.navGap, 0);
  });
});

// The sign-in family: the mark in the corner above the title, the title centered on the column.
// Screenshots' search row: just above 720px the sidebar is back and the row is at its narrowest. At
// every width the Project select is wide enough for the option it shows.
describe("the Screenshots search's Project select shows its text", () => {
  for (const width of SELECT_WIDTHS) {
    it(`at ${width}`, async () => {
      expect(await onScreen("screenshots", width, squeezedSelects)).toEqual([]);
    });
  }
  it("the check reports a select squeezed by a row that never stacks, at 800", async () => {
    const found = await onScreen("screenshots", 800, async (page) => {
      await page.addStyleTag({ content: ".ds-fieldrow { container-type: normal !important }" });
      return squeezedSelects(page);
    });
    expect(found.length, "the check did not report the squeezed select").toBe(1);
  });
});

describe("the sign-in screens' geometry", () => {
  for (const screen of ["sign in", "unreachable"]) {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        it(`${screen} at ${width} ${theme}: the mark is above and left of the title, and the title is centered`, async () => {
          const page = await open(screen, width, theme);
          try { expect((await authGeometry(page)).problems).toEqual([]); } finally { await page.context().close(); }
        });
      }
    }
  }

  // The check shown to fail, on a layout broken in each of its ways, and to pass on the same screen
  // unbroken.
  const css = (rule: string) => (page: Page) => page.addStyleTag({ content: rule });
  const breaks = [
    { what: "the title left-aligned", inject: css(".ds-auth__box > .ds-h1 { text-align: left !important }"), expect: /not within 2px/ },
    { what: "the mark moved below the title", inject: css(".ds-auth__mark { position: relative; top: 2000px }"), expect: /below the heading/ },
    { what: "the mark pushed right of the title", inject: css(".auth__header { padding-left: 1200px }"), expect: /right of the heading/ },
  ];
  for (const b of breaks) {
    it(`the geometry check reports ${b.what}, on sign in at 1280 light`, async () => {
      const page = await open("sign in", 1280, "light");
      try {
        expect((await authGeometry(page)).problems, "control: the unbroken screen already reports").toEqual([]);
        await b.inject(page);
        expect((await authGeometry(page)).problems.join("; ")).toMatch(b.expect);
      } finally { await page.context().close(); }
    });
  }
});

// On a phone the wizard's column must not stay as wide as its longest command: the card's
// overflow: hidden clips it, so its Copy buttons sit past the right edge and take no click.
describe("the setup wizard at phone and desktop width", () => {
  for (const screen of ["wizard: secret", "wizard: secret, node", "wizard: claim"]) {
    for (const width of WIDTHS) {
      it(`${screen} at ${width}: nothing runs past the right edge, and every button takes a click`, async () => {
        const m = await onScreen(screen, width, (page) => page.evaluate(() => {
          const main = document.querySelector(".mk .ds-shell__main")!.getBoundingClientRect();
          const missed = [...document.querySelectorAll<HTMLElement>(".mk button")].filter((b) => b.offsetParent).map((b) => {
            const r = b.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return r.right <= innerWidth && (hit === b || b.contains(hit)) ? null : `${b.textContent} at ${Math.round(r.left)}-${Math.round(r.right)}`;
          });
          return { mainRight: main.right, missed };
        }));
        expect(m.mainRight, "the column runs past the window").toBeLessThanOrEqual(width);
        expect(m.missed.filter(Boolean), "buttons off screen or covered").toEqual([]);
      });
    }
  }
});

// The kit's margin reset can leave the modal in the window's top-left corner, over the nav.
describe("the Leave without saving question", () => {
  for (const width of WIDTHS) {
    it(`at ${width}: opens in the middle of the window, and its buttons take a click`, async () => {
      const m = await onScreen("project page: unsaved changes", width, (page) => page.evaluate(() => {
        const d = document.querySelector("dialog.ds-modal[open]")!.getBoundingClientRect();
        const hits = [...document.querySelectorAll<HTMLElement>("dialog.ds-modal[open] button")].map((b) => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit === b || b.contains(hit) ? null : b.textContent;
        });
        return { dx: d.left + d.width / 2 - innerWidth / 2, dy: d.top + d.height / 2 - innerHeight / 2, left: d.left, top: d.top, hits };
      }));
      expect(Math.abs(m.dx), `center ${m.dx.toFixed(1)}px off across (left ${m.left})`).toBeLessThanOrEqual(1);
      expect(Math.abs(m.dy), `center ${m.dy.toFixed(1)}px off down (top ${m.top})`).toBeLessThanOrEqual(1);
      expect(m.hits.filter(Boolean), "buttons a click doesn't reach").toEqual([]);
    });
  }
});

// The "Get set up" card: its heading is larger than each step and as heavy, and
// each step's number (a counter on the step title) starts at the heading's left edge.
describe("the first-run checklist's type", () => {
  for (const width of WIDTHS) {
    it(`at ${width}: the heading is larger than the steps, as heavy, and the numbers start at its left edge`, async () => {
      const m = await onScreen("projects: first run, step 3, open", width, (page) => page.evaluate(() => {
        const c = (el: Element, pseudo?: string) => getComputedStyle(el, pseudo);
        const textLeft = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; };
        const h2 = document.querySelector("#first-run-title")!;
        const titles = [...document.querySelectorAll("#first-run ol > li h3")];
        return {
          heading: { size: parseFloat(c(h2).fontSize), weight: Number(c(h2).fontWeight), left: textLeft(h2) },
          steps: titles.map((h) => ({ size: parseFloat(c(h).fontSize), weight: Number(c(h).fontWeight), left: h.getBoundingClientRect().left, number: c(h, "::before").content })),
        };
      }));
      expect(m.steps).toHaveLength(3);
      m.steps.forEach((s, i) => {
        expect(m.heading.size, "the heading is not larger than a step title").toBeGreaterThan(s.size);
        expect(m.heading.weight, "the heading is lighter than a step title").toBeGreaterThanOrEqual(s.weight);
        expect(s.number, "no number drawn on the step title").toMatch(/counter\(app-step\)/);
        expect(Math.abs(s.left - m.heading.left), `step ${i + 1} starts at ${s.left}, the heading at ${m.heading.left}`).toBeLessThanOrEqual(1);
      });
    });

    // Folded, the card is one line: the heading and its count.
    it(`at ${width}: folded once a project exists, the card is about one line tall`, async () => {
      const h = await onScreen("projects: first run, step 3", width, (page) => page.evaluate(() => {
        const card = document.querySelector("#first-run")!.getBoundingClientRect().height;
        const sum = document.querySelector("#first-run summary")!.getBoundingClientRect().height;
        const pad = parseFloat(getComputedStyle(document.querySelector("#first-run")!).paddingTop) * 2;
        return { card, sum, pad };
      }));
      expect(h.card - h.pad - h.sum, "the folded card holds more than its summary").toBeLessThanOrEqual(4);
    });

    // The Copy button keeps its own column: no code runs under it.
    it(`at ${width}: the snippet's Copy button covers none of the code`, async () => {
      const r = await onScreen("projects: first run, step 3, open", width, (page) => page.evaluate(() => {
        const block = document.querySelector("#first-run .ds-code")!;
        const code = block.querySelector("code")!.getBoundingClientRect();
        const btn = block.querySelector(".ds-code__copy")!.getBoundingClientRect();
        return { codeRight: code.right, btnLeft: btn.left, codeBottom: code.bottom, btnTop: btn.top };
      }));
      // On a phone Copy goes under the code, which would otherwise wrap mid-word round it.
      if (width < 460) expect(r.codeBottom, "the code runs under the Copy button").toBeLessThanOrEqual(r.btnTop);
      else expect(r.codeRight, "the code runs under the Copy button").toBeLessThanOrEqual(r.btnLeft);
    });
  }
});

// The project row's status pill sits on the name's line. Desktop only: on a phone a long
// name and a pill do not fit one line, and the pill wraps under the name.
describe("the project row's status pill", () => {
  it("at 1280: the pill shares the name's line, after it", async () => {
    const m = await onScreen("projects", 1280, (page) => page.evaluate(() => {
      const row = document.querySelector(".ds-list__row:last-child")!;
      const n = row.querySelector(".ds-list__link")!.getBoundingClientRect();
      const b = row.querySelector(".ds-badge")!.getBoundingClientRect();
      return { nameMid: (n.top + n.bottom) / 2, badgeMid: (b.top + b.bottom) / 2, nameRight: n.right, badgeLeft: b.left };
    }));
    expect(Math.abs(m.nameMid - m.badgeMid), "the pill is not on the name's line").toBeLessThanOrEqual(2);
    expect(m.badgeLeft).toBeGreaterThan(m.nameRight);
  });
});

// The brand's top meets the page title's above 720px, and so does the page head's action.
describe("the shell's top line", () => {
  it("at 1280: brand, page title and New project share one top", async () => {
    const m = await onScreen("projects", 1280, (page) => page.evaluate(() => {
      const brand = [...document.querySelectorAll("#nav-home img")].find((i) => getComputedStyle(i).display !== "none")!.getBoundingClientRect().top;
      const title = document.getElementById("page-title")!;
      return { brand, title: title.getBoundingClientRect().top, action: document.getElementById("new")!.getBoundingClientRect().top };
    }));
    expect(Math.abs(m.brand - m.title), `brand top ${m.brand}, title top ${m.title}`).toBeLessThanOrEqual(4);
    expect(Math.abs(m.action - m.title), `New project top ${m.action}, title top ${m.title}`).toBeLessThanOrEqual(1);
  });
});

// One left edge down the sidebar: the brand, the nav's text, and the foot's notes and actions all
// start where a nav item's text does.
describe("the sidebar's left edge", () => {
  for (const width of WIDTHS) {
    it(`at ${width}: brand, nav text, notes and footer actions share one left edge`, async () => {
      // On a phone the nav and foot are in the menu, measured open.
      const m = await onScreen("projects", width, async (page) => { if (width < 721) await page.click("#nav-menu"); return page.evaluate(() => {
        // The text's own box, not the element's: an item's padding is what puts its text in line.
        const textLeft = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; };
        const edge = (el: Element) => el.tagName === "IMG" ? el.getBoundingClientRect().left : textLeft(el);
        const brand = document.querySelector("#nav-home img, #nav-home")!;
        const navFirst = document.querySelector(".ds-sidenav .ds-sidenav__item")!;
        const mid = (el: Element) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const shown = [...document.querySelectorAll(".ds-app__sidebar-foot .ds-note, .ds-app__sidebar-foot button")].filter((e) => e.getBoundingClientRect().width > 0);
        // On a phone each of the foot's groups is a wrapping row (styles.css), so only an item that
        // starts a line is on the edge.
        const foot = shown.filter((e) => !shown.some((o) => o !== e && Math.abs(mid(o) - mid(e)) < 8 && o.getBoundingClientRect().left < e.getBoundingClientRect().left));
        return { nav: textLeft(navFirst), others: [["brand", edge(brand)], ...foot.map((e) => [e.id || e.textContent!.trim().slice(0, 20), textLeft(e)])] as [string, number][] };
      }); });
      // The nav is one column at both widths, so its first item's text is the edge.
      for (const [what, left] of m.others) expect(Math.abs(left - m.nav), `${what} starts at ${left.toFixed(1)}, the nav text at ${m.nav.toFixed(1)}`).toBeLessThanOrEqual(1);
    });
  }
});

describe("form details, in a real layout", () => {
  it("a radio group's fieldset draws no box", async () => {
    const m = await onScreen("project-edit-linear", 1280, (page) => page.evaluate(() => {
      const f = document.querySelector("fieldset.ds-field")!;
      const cs = getComputedStyle(f);
      const legend = f.querySelector("legend")!.getBoundingClientRect();
      const first = f.querySelector("label")!.getBoundingClientRect();
      return { border: cs.borderTopWidth, left: f.getBoundingClientRect().left, legendLeft: legend.left, gap: first.top - legend.bottom };
    }));
    expect(m.border).toBe("0px");
    expect(m.legendLeft, "the legend is inset as if the box were there").toBe(m.left);
    expect(m.gap, "the legend runs into the first option").toBeGreaterThanOrEqual(6);
  });

  it("at 1280 the project form's Save is in view and clickable before any scrolling", async () => {
    const hit = await onScreen("project-edit-linear", 1280, (page) => page.evaluate(() => {
      const save = document.getElementById("save")!;
      const r = save.getBoundingClientRect();
      const tall = document.documentElement.scrollHeight > innerHeight;
      return { tall, inView: r.bottom <= innerHeight && r.top >= 0, hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === save };
    }));
    expect(hit.tall, "control: the form is taller than the window").toBe(true);
    expect(hit.inView).toBe(true);
    expect(hit.hit, "something covers Save").toBe(true);
  });

  for (const width of WIDTHS) {
    it(`at ${width} the Screenshots search lines up: labels on one line, Search level with the inputs`, async () => {
      const m = await onScreen("screenshots", width, (page) => page.evaluate(() => {
        const top = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().top;
        return { pLabel: top('label[for="shot-project"]'), rLabel: top('label[for="shot-submission"]'), select: top("#shot-project"), input: top("#shot-submission"), search: top("#shot-search"),
          selectH: document.getElementById("shot-project")!.getBoundingClientRect().height, inputH: document.getElementById("shot-submission")!.getBoundingClientRect().height };
      }));
      if (width === 1280) {
        expect(Math.abs(m.pLabel - m.rLabel), JSON.stringify(m)).toBeLessThanOrEqual(1);
        expect(Math.abs(m.select - m.input), JSON.stringify(m)).toBeLessThanOrEqual(1);
        expect(Math.abs(m.search - m.input) <= 4, JSON.stringify(m)).toBe(true);
      } else {
        expect(m.input, "on a phone the fields stack").toBeGreaterThan(m.select);
      }
      expect(Math.abs(m.selectH - m.inputH), "the dropdown is not the inputs' height").toBeLessThanOrEqual(2);
    });
  }

  it("at 800 a long project name in the Screenshots filter does not push the page sideways", async () => {
    const m = await onScreen("screenshots", 800, async (page) => {
      await page.evaluate(() => {
        const o = document.createElement("option");
        o.textContent = "A project with a very long name indeed, for the marketing site";
        document.getElementById("shot-project")!.appendChild(o);
      });
      return page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth, input: document.getElementById("shot-submission")!.getBoundingClientRect().width }));
    });
    expect(m.scroll, JSON.stringify(m)).toBeLessThanOrEqual(m.width);
    expect(m.input, "the report id field is squeezed out").toBeGreaterThanOrEqual(120);
  });
});

// The sticky save bar must not cover what it is saving: a field reached by Tab below the window's
// edge scrolls into view above the bar, not under it (WCAG 2.4.11).
describe("the sticky save bar", () => {
  it("at 1280 a field tabbed into below the fold lands above the save bar", async () => {
    const m = await onScreen("project-edit-linear", 1280, async (page) => {
      // The last tag's name field: far below a 900px window on this form.
      const target = await page.evaluate(() => {
        const inputs = [...document.querySelectorAll<HTMLInputElement>("#tags .ds-input")];
        const el = inputs[inputs.length - 1]!;
        el.setAttribute("data-probe", "");
        // Start on the control just before it, so the move is a real Tab, as a keyboard user makes it.
        const all = [...document.querySelectorAll<HTMLElement>("input, select, button, a[href], textarea")].filter((x) => !(x as HTMLInputElement).disabled && x.getBoundingClientRect().width > 0);
        all[all.indexOf(el) - 1]!.setAttribute("data-probe-prev", "");
        return { before: el.getBoundingClientRect().top };
      });
      await page.evaluate(() => { document.querySelector<HTMLElement>("[data-probe-prev]")!.focus({ preventScroll: true }); scrollTo(0, 0); });
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-probe")), "control: Tab reached the field").toBe(true);
      return page.evaluate(() => {
        const f = document.querySelector("[data-probe]")!.getBoundingClientRect();
        const bar = document.querySelector(".ds-savebar")!.getBoundingClientRect();
        return { fieldBottom: f.bottom, barTop: bar.top };
      }).then((r) => ({ before: target.before, ...r }));
    });
    expect(m.before, "control: the field starts below the window").toBeGreaterThan(900);
    expect(m.fieldBottom, JSON.stringify(m)).toBeLessThanOrEqual(m.barTop);
  });
});

describe("the checklist's step 3 and Integrations, measured", () => {
  for (const width of WIDTHS) {
    it(`at ${width}: the snippet box has the same gap above it as below it`, async () => {
      const g = await onScreen("projects: first run, step 3, open", width, (page) => page.evaluate(() => {
        const step = document.querySelectorAll("#first-run ol > li")[2]!;
        const title = step.querySelector(".ds-cluster")!.getBoundingClientRect();
        const code = step.querySelector(".ds-code")!;
        const box = code.getBoundingClientRect();
        const next = code.nextElementSibling!.getBoundingClientRect();
        return { above: box.top - title.bottom, below: next.top - box.bottom };
      }));
      expect(Math.abs(g.above - g.below), JSON.stringify(g)).toBeLessThanOrEqual(1);
    });

    it(`at ${width}: the numbers of the steps to get a key start at the content's left edge, and wrapped lines hang`, async () => {
      const rows = await onScreen("integrations: none connected", width, (page) => page.evaluate(() =>
        // The form sits in its own box under the "Not connected." line, so the list is one level down.
        [...document.querySelectorAll(".ds-settings__body > .ds-stack > .ds-stack > ol.ds-numbered")].map((ol) => {
          const li = ol.querySelector("li")!;
          const before = getComputedStyle(li, "::before");
          const r = document.createRange(); r.selectNodeContents(li);
          return {
            content: before.content, position: before.position, left: before.left,
            liLeft: li.getBoundingClientRect().left,
            textLeft: r.getBoundingClientRect().left,
            bodyLeft: ol.nextElementSibling!.getBoundingClientRect().left,
          };
        })));
      expect(rows).toHaveLength(3);
      for (const m of rows) {
        expect(m.content, "no number drawn by the list").toMatch(/counter\(/);
        expect([m.position, m.left], "the number is not pinned to the item's left edge").toEqual(["absolute", "0px"]);
        expect(Math.abs(m.liLeft - m.bodyLeft), `the item starts at ${m.liLeft}, the content at ${m.bodyLeft}`).toBeLessThanOrEqual(1);
        expect(m.textLeft - m.liLeft, "the text does not clear the number").toBeGreaterThan(8);
      }
    });

    it(`at ${width}: Connected sits on the tracker heading's line, after it`, async () => {
      const b = await onScreen("integrations: linear connected", width, (page) => page.evaluate(() => {
        const h = document.querySelector("#sec-linear-title")!.getBoundingClientRect();
        const p = document.querySelector('[aria-labelledby="sec-linear-title"] .ds-badge')!.getBoundingClientRect();
        return { hTop: h.top, hBottom: h.bottom, hRight: h.right, mid: (p.top + p.bottom) / 2, left: p.left };
      }));
      expect(b.mid, JSON.stringify(b)).toBeGreaterThan(b.hTop);
      expect(b.mid, JSON.stringify(b)).toBeLessThan(b.hBottom);
      expect(b.left, "the badge is not after the heading").toBeGreaterThan(b.hRight);
      // At 1280 the body's column also starts on the heading's line, so "after it" alone passes a
      // badge left at the top of the body; beside it means one row gap away.
      expect(b.left - b.hRight, "the badge is not beside the heading").toBeLessThanOrEqual(24);
    });
  }
});

// The sign-in's controls, laid out by a real browser: each is what a click at its center
// hits (measuring boxes alone would pass a control covered by its neighbor), at both widths and in
// both themes. The overflow and axe checks run on these screens with every other one above.
describe("Connect Linear's controls take a click", () => {
  const SIGN_IN_SCREENS: [screen: string, controls: string[]][] = [
    ["integrations: Connect Linear", ["#linear-oauth", "#linear-paste"]],
    ["integrations: Connect Linear, key form open", ["#linear-oauth", "#linear-token", "#linear-connect"]],
    ["integrations: signed in and revoked", ["#linear-oooooooooo-rename", "#linear-oooooooooo-reconnect", "#linear-oooooooooo-disconnect", "#linear-rrrrrrrrrr-rename", "#linear-rrrrrrrrrr-reconnect", "#linear-rrrrrrrrrr-disconnect", "#linear-add"]],
    ["project page: sign-in revoked", ["#linear-connection", "#linear-reconnect"]],
  ];
  for (const [screen, controls] of SIGN_IN_SCREENS) {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        it(`${screen} at ${width} ${theme}`, async () => {
          const page = await open(screen, width, theme);
          try {
            const r = await page.evaluate((sels) => sels.map((sel) => {
              const el = document.querySelector<HTMLElement>(sel);
              if (!el) return `${sel} missing`;
              el.scrollIntoView({ block: "center", inline: "center" });
              const b = el.getBoundingClientRect();
              if (b.width === 0 || b.height === 0) return `${sel} has no box`;
              if (b.left < 0 || b.right > innerWidth) return `${sel} spans ${b.left}-${b.right} of ${innerWidth}`;
              const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
              return hit === el || el.contains(hit) ? null : `${sel} -> ${hit?.tagName}#${hit?.id}.${hit?.className}`;
            }), controls);
            expect(r.filter(Boolean), "controls a click at their center does not reach").toEqual([]);
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
            expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
          } finally {
            await page.context().close();
          }
        });
      }
    }
  }

  // The notes a sign-in's row carries sit inside the row, clear of the next row's text.
  for (const width of WIDTHS) {
    it(`a revoked row's sentence and its person stay inside the row, at ${width}`, async () => {
      const page = await open("integrations: signed in and revoked", width, "light");
      try {
        const r = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('ul[aria-label="Linear connections"] > li')].map((li) => {
          const row = li.getBoundingClientRect();
          return [...li.querySelectorAll<HTMLElement>(".ds-note, .ds-message")].map((n) => {
            const b = n.getBoundingClientRect();
            return b.left >= row.left - 0.5 && b.right <= row.right + 0.5 && b.top >= row.top - 0.5 && b.bottom <= row.bottom + 0.5 ? null : `${n.textContent} outside its row`;
          });
        }).flat());
        expect(r.length, "control: the rows have notes").toBeGreaterThan(3);
        expect(r.filter(Boolean)).toEqual([]);
      } finally {
        await page.context().close();
      }
    });
  }
});
