import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// The self-host admin follows the OS's light or dark setting. The kit's dark theme keys
// off data-theme, so linking dark.css alone does nothing; app.ts sets it before anything renders.

async function boot() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
  await import("../app");
  await new Promise((r) => setTimeout(r, 20));
}
function os(dark: boolean) {
  const listeners: (() => void)[] = [];
  const mql = { matches: dark, addEventListener: (_: string, f: () => void) => listeners.push(f) };
  vi.stubGlobal("matchMedia", vi.fn(() => mql));
  return { flip: (to: boolean) => { mql.matches = to; listeners.forEach((f) => f()); } };
}
afterEach(() => { vi.unstubAllGlobals(); document.documentElement.removeAttribute("data-theme"); });

describe("the admin's theme", () => {
  it.each([[true, "dark"], [false, "light"]])("follows the OS (dark: %s)", async (dark, theme) => {
    os(dark);
    await boot();
    expect(document.documentElement.getAttribute("data-theme")).toBe(theme);
  });

  it("follows it when it changes, without a reload", async () => {
    const o = os(false);
    await boot();
    o.flip(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("still boots where matchMedia does not exist, in light", async () => {
    vi.stubGlobal("matchMedia", undefined);
    await boot();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.getElementById("app")!.innerHTML).not.toBe("");
  });

  // By path from the package root: under jsdom, Vite rewrites `new URL(path, import.meta.url)` to
  // an http URL.
  it("links the dark theme it switches to, and tells the browser's own controls", () => {
    expect(readFileSync("index.html", "utf8")).toContain("/themes/dark.css");
    // The kit tells the browser's own controls and scrollbars: light on the root, dark wherever
    // data-theme="dark" is set.
    const require = createRequire(resolve("package.json"));
    const kit = (p: string) => readFileSync(require.resolve(`@greenwichsteps/design-system/${p}`), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(kit("ui.css")).toMatch(/(^|\n)html\s*\{[^}]*color-scheme:\s*light/);
    expect(kit("themes/dark.css")).toMatch(/\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/);
  });

  // The wizard's mark is a pinned pair; the kit's ui.css hides the copy that does not match, choosing
  // by the attribute's absence as well as its value, so light is the default before app.ts runs.
  it("shows exactly one wizard wordmark per theme, light by default", () => {
    const require = createRequire(resolve("package.json"));
    const ui = readFileSync(require.resolve("@greenwichsteps/design-system/ui.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(ui).toMatch(/:root\[data-theme="dark"\] \.ds-only-light,\s*:root:not\(\[data-theme="dark"\]\) \.ds-only-dark \{ display: none; \}/);
    const brandbar = readFileSync("wizard.ts", "utf8").match(/<header class="brandbar">([\s\S]*?)<\/header>/)?.[1] ?? "";
    expect(brandbar.match(/<img class="wm ds-only-light" src="\/identity\/burnside\/wordmark-short-light\.svg"/g) ?? [], "one light copy").toHaveLength(1);
    expect(brandbar.match(/<img class="wm ds-only-dark" src="\/identity\/burnside\/wordmark-short-dark\.svg"/g) ?? [], "one dark copy").toHaveLength(1);
  });
});
