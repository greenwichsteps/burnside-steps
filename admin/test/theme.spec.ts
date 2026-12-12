import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";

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
    const css = readFileSync("styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;?\s*\}/);
  });

  it("shows exactly one wizard wordmark per theme, light by default", () => {
    const css = readFileSync("styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/:root\[data-theme="dark"\] \.brandbar \.wm--on-light,\s*:root:not\(\[data-theme="dark"\]\) \.brandbar \.wm--on-dark \{ display: none; \}/);
  });
});
