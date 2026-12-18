/**
 * Layout checks for the shared panel, run in a real Chromium.
 *
 * The node suite runs in jsdom, which loads no stylesheet and lays nothing out, so every claim
 * about spacing, overflow, type or contrast it makes is a claim about markup. These checks look at
 * the rendered page instead. This module runs on the Node side and takes the styles, harness and
 * fixtures as arguments, so another host of the panel can run the same checks on its own pages.
 *
 * Every check is held to failing by `panel-layout.browser.ts` ("the checks catch a broken
 * layout"): a check that cannot report is not a guard.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { Page } from "playwright-core";

export type Finding = { check: "scroll" | "gap" | "axe" | "font" | "swatch" | "hidden"; detail: string };

const ORIGIN = "https://panel.test";

/**
 * Resolves a file of the design system. Anchored at admin/package.json, which declares the kit, so
 * every suite that imports this module resolves the copy the panel is built with.
 */
export function kitFile(rel: string): string {
  const adminRequire = createRequire(new URL("../../package.json", import.meta.url));
  return adminRequire.resolve(`@greenwichsteps/design-system/${rel}`);
}

const TYPES: Record<string, string> = {
  css: "text/css", js: "text/javascript", svg: "image/svg+xml", png: "image/png", woff2: "font/woff2", json: "application/json",
};

/**
 * Serves one panel page from https://panel.test/ and nothing else: `/` is a page linking `styles`
 * in order (each a key of `files`), then `#app`, then the harness. A path in `files` is that
 * file; any other path on the origin goes to `fixtures` as JSON, so the panel's API calls are
 * answered by the scenario. Any other origin is aborted, so a screen that reaches for the network
 * fails loudly rather than rendering on whatever came back.
 */
export async function openPanel(page: Page, opts: {
  styles: string[];
  harnessJs: string;
  fixtures: (path: string, method: string) => { status: number; body: unknown };
  theme: "light" | "dark";
  width: number;
  files: Record<string, string | Buffer>;
}): Promise<void> {
  for (const s of opts.styles) if (!(s in opts.files)) throw new Error(`openPanel: style ${s} is not in files`);
  const links = opts.styles.map((s) => `<link rel="stylesheet" href="/${s}">`).join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Panel</title>${links}</head>` +
    `<body><div id="app"></div><script src="/harness.js"></script></body></html>`;

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript", body: opts.harnessJs });
    const rel = decodeURIComponent(url.pathname.slice(1));
    if (rel in opts.files) {
      const ext = rel.split(".").pop() ?? "";
      return route.fulfill({ contentType: TYPES[ext] ?? "application/octet-stream", body: opts.files[rel]! });
    }
    const reply = opts.fixtures(url.pathname + url.search, route.request().method());
    return route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.body) });
  });
  const theme = opts.theme;
  // An init script runs before the parser has made <html>, so the attribute goes on as it appears.
  await page.addInitScript((t) => {
    const set = () => { const de = document.documentElement; if (de) de.dataset.theme = t; return !!de; };
    if (!set()) new MutationObserver((_, o) => { if (set()) o.disconnect(); }).observe(document, { childList: true });
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: opts.width, height: 900 });
  await page.goto(`${ORIGIN}/`, { waitUntil: "load" });
}

const require = createRequire(import.meta.url);
let axeSource: string | undefined;

/** The part of axe-core's API the page script calls, as it sees it on `window`. */
type AxeInPage = {
  getRules(): { ruleId: string; tags: string[] }[];
  run(context: Document, options: object): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }>;
};

/** Runs every check on the page as it stands. An empty array is a clean page. */
export async function checkPage(page: Page): Promise<Finding[]> {
  // Fonts first: a fallback face measured before the real one lands is a different layout.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const layout = await page.evaluate((): { check: "scroll" | "gap" | "font" | "swatch" | "hidden"; detail: string }[] => {
    const out: { check: "scroll" | "gap" | "font" | "swatch" | "hidden"; detail: string }[] = [];
    const name = (el: Element) => {
      const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : "";
      return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls}`;
    };

    // scroll
    const de = document.documentElement;
    if (de.scrollWidth > innerWidth) out.push({ check: "scroll", detail: `scrollWidth ${de.scrollWidth} > innerWidth ${innerWidth}` });

    // gap. An element that renders nothing (display none, hidden, or no height, which is what an
    // empty live region is) is not a neighbor: the gap is measured between the ones either side.
    // A sticky element (the project page's save bar) is drawn where it sticks, not where it
    // sits in the stack, so for this measurement it is put back in the flow, then restored.
    const stuck = [...document.querySelectorAll<HTMLElement>(".ds-stack > *")].filter((el) => getComputedStyle(el).position === "sticky");
    for (const el of stuck) el.style.setProperty("position", "static", "important");
    for (const stack of document.querySelectorAll(".ds-stack")) {
      // The sidebar foot's groups are laid out as rows on a phone: their children sit side
      // by side on purpose. Only they are exempt, so any other stack turned into a row still fails.
      if (stack.matches(".ds-app__sidebar-foot > .ds-stack") && getComputedStyle(stack).flexDirection.startsWith("row")) continue;
      const kids = [...stack.children].filter((el) => {
        const cs = getComputedStyle(el);
        return cs.display !== "none" && cs.visibility !== "hidden" && el.getBoundingClientRect().height > 0;
      });
      for (let i = 1; i < kids.length; i++) {
        const prev = kids[i - 1]!.getBoundingClientRect();
        const next = kids[i]!.getBoundingClientRect();
        const gap = next.top - prev.bottom;
        if (gap < 0.5) out.push({ check: "gap", detail: `${name(kids[i - 1]!)} -> ${name(kids[i]!)}: ${gap.toFixed(1)}px in ${name(stack)}` });
      }
    }
    for (const el of stuck) el.style.removeProperty("position");

    // hidden. An element marked hidden draws nothing and takes no space. The browser's own [hidden]
    // rule loses to any stylesheet rule that sets display, so a component's display (a close
    // button's grid, a .ds-btn's inline-flex, a hint's block) would bring it back. Read from the
    // element itself, not its box: inside a hidden ancestor it has no box either way.
    // hidden="until-found" keeps its box on purpose, for find-in-page.
    for (const el of document.querySelectorAll("[hidden]")) {
      if (el.getAttribute("hidden")?.toLowerCase() === "until-found") continue;
      const d = getComputedStyle(el).display;
      if (d !== "none") out.push({ check: "hidden", detail: `${name(el)} is marked hidden but displays as ${d}` });
    }

    // font. The display face is the first name in --ds-font-display; no text in the app is set in it.
    const first = (list: string) => (list.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "").toLowerCase();
    const display = first(getComputedStyle(de).getPropertyValue("--ds-font-display"));
    if (!display) out.push({ check: "font", detail: "--ds-font-display is not set, so the check has nothing to compare" });
    else {
      for (const el of document.querySelectorAll(".ds-app *")) {
        const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /\S/.test(n.textContent ?? ""));
        if (own && first(getComputedStyle(el).fontFamily) === display) out.push({ check: "font", detail: `${name(el)} is set in ${display}` });
      }
    }

    // swatch
    const h = (el: Element) => el.getBoundingClientRect().height;
    for (const row of document.querySelectorAll(".tag-row")) {
      const color = row.querySelector('input[type="color"]');
      const input = row.querySelector(".ds-input");
      if (!color || !input) { out.push({ check: "swatch", detail: `${name(row)} lacks a color or name input` }); continue; }
      if (Math.abs(h(color) - h(input)) > 1) out.push({ check: "swatch", detail: `${name(row)}: color ${h(color).toFixed(1)}px vs name ${h(input).toFixed(1)}px` });
    }
    const accent = document.getElementById("accent");
    const firstInput = document.querySelector(".ds-input");
    if (accent && firstInput && Math.abs(h(accent) - h(firstInput)) > 1) {
      out.push({ check: "swatch", detail: `#accent ${h(accent).toFixed(1)}px vs ${name(firstInput)} ${h(firstInput).toFixed(1)}px` });
    }
    return out;
  });

  axeSource ??= readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async (known) => {
    const axe = (window as unknown as { axe: AxeInPage }).axe;
    // Every rule axe ships, the ones off by default included (color-contrast, target-size,
    // duplicate-id...), except WCAG AAA. AAA is not the standard this product is held to: its 7:1
    // contrast fails the kit's muted text and accent buttons, which pass AA's 4.5:1, so with it on
    // the check reports the palette rather than a layout.
    const rules = Object.fromEntries(axe.getRules().map((r) => [r.ruleId, { enabled: !r.tags.includes("wcag2aaa") }]));
    const res = await axe.run(document, { rules, resultTypes: ["violations"] });
    const matched: string[] = [];
    const out = res.violations.map((v) => {
      const nodes = v.nodes.filter((n) => {
        const k = known.find((x) => x.id === v.id && x.target === n.target.join(" "));
        if (k) matched.push(`${k.id} at ${k.target}`);
        return !k;
      });
      return { id: v.id, target: nodes.length ? JSON.stringify(nodes[0]!.target) : null };
    }).filter((v) => v.target !== null);
    (window as unknown as { __knownAxeMatched: string[] }).__knownAxeMatched = matched;
    return out;
  }, KNOWN_AXE);
  return [...layout, ...violations.map((v): Finding => ({ check: "axe", detail: `${v.id} at ${v.target}` }))];
}

/**
 * Every visible `.ds-select` narrower than the option it shows, which cuts that text off, one
 * sentence each. A select in a row of fields may shrink, and a long option it is not showing may be
 * cut; the chosen one may not. What the chosen option needs is measured on a copy of the select
 * beside it, holding only that option, at max-content, then the copy is removed.
 */
export async function squeezedSelects(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLSelectElement>("select.ds-select")].filter((s) => s.getBoundingClientRect().width > 0).flatMap((s) => {
    const has = s.getBoundingClientRect().width;
    const copy = s.cloneNode(false) as HTMLSelectElement;
    copy.removeAttribute("id");
    copy.append(s.options[s.selectedIndex]!.cloneNode(true));
    copy.style.setProperty("inline-size", "max-content", "important");
    copy.style.setProperty("min-inline-size", "max-content", "important");
    copy.style.setProperty("position", "absolute", "important");
    s.after(copy);
    const needs = copy.getBoundingClientRect().width;
    copy.remove();
    return has + 0.5 < needs ? [`select#${s.id}: ${has.toFixed(1)}px of the ${needs.toFixed(1)}px "${s.options[s.selectedIndex]!.text}" needs`] : [];
  }));
}

/** Window widths from a small phone to a wide desktop, with every step where the app shell or a row of fields changes shape. */
export const SELECT_WIDTHS = [320, 375, 460, 600, 650, 700, 721, 760, 800, 850, 900, 1000, 1440] as const;

/**
 * The sign-in and unreachable screens' layout, measured: the brand mark sits above the
 * title and no further right than its text, and the title's text is centered on the column to
 * within 2px. Text rather than the heading's box: the box is as wide as the column, so it is
 * centered whatever the text does. Returns what it measured, and a sentence for each that failed.
 */
export async function authGeometry(page: Page): Promise<{ problems: string[]; shownCount: number; wrongInk: boolean; mark: { left: number; right: number; bottom: number }; text: { left: number; right: number; top: number }; columnCenter: number; textCenter: number }> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const m = await page.evaluate(() => {
    // The mark is a light/dark pair with one hidden per theme; measure the one that is drawn, and
    // report it if the theme rule shows both or neither.
    const shown = [...document.querySelectorAll(".ds-auth > header img")].filter((i) => getComputedStyle(i).display !== "none");
    const mark = (shown[0] ?? document.querySelector(".ds-auth > header img")!).getBoundingClientRect();
    const shownCount = shown.length;
    // Which ink the page is in: data-theme where the page sets it, the OS where it cannot (a page
    // with no script). The drawn mark must be that ink's variant.
    const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    const wrongInk = shown.some((i) => (i as HTMLImageElement).src.includes(dark ? "-light." : "-dark."));
    const h1 = document.querySelector(".ds-auth > main h1")!;
    const range = document.createRange();
    range.selectNodeContents(h1);
    const text = range.getBoundingClientRect();
    const box = h1.getBoundingClientRect();
    const column = document.querySelector(".ds-auth > main")!.getBoundingClientRect();
    return {
      shownCount, wrongInk,
      mark: { left: mark.left, right: mark.right, bottom: mark.bottom },
      text: { left: text.left, right: text.right, top: box.top },
      columnCenter: (column.left + column.right) / 2, textCenter: (text.left + text.right) / 2,
    };
  });
  const problems: string[] = [];
  if (m.shownCount !== 1) problems.push(`${m.shownCount} header marks are drawn; one per theme`);
  if (m.wrongInk) problems.push("the header mark drawn is the other theme's ink");
  if (m.mark.bottom > m.text.top + 0.5) problems.push(`the mark's bottom ${m.mark.bottom.toFixed(1)} is below the heading's top ${m.text.top.toFixed(1)}`);
  if (m.mark.left > m.text.left + 0.5) problems.push(`the mark's left ${m.mark.left.toFixed(1)} is right of the heading text's left ${m.text.left.toFixed(1)}`);
  if (Math.abs(m.textCenter - m.columnCenter) > 2) problems.push(`the heading text's center ${m.textCenter.toFixed(1)} is not within 2px of the column's ${m.columnCenter.toFixed(1)}`);
  return { problems, ...m };
}

/**
 * Axe violations accepted rather than fixed, each matched by rule AND exact node, so the rule still
 * reports everywhere else. `seenOn` is the screen the suites render to check the entry still matches.
 */
export const KNOWN_AXE: { id: string; target: string; seenOn: string }[] = [
];

/**
 * The KNOWN_AXE entries the last checkPage on this page filtered out, as "id at target". An entry
 * that stops matching (its node was fixed) is a stale exception, and the suites assert
 * each entry still matches on its `seenOn` screen so it is removed rather than left to hide a
 * future violation at the same node.
 */
export async function knownAxeMatched(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __knownAxeMatched?: string[] }).__knownAxeMatched ?? []);
}
