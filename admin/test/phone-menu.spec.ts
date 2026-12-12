import { describe, it, expect, vi, afterEach } from "vitest";

// The sidebar's phone menu: the brand and Menu in one bar, everything else in the menu
// it opens. The layout is the kit's and is measured in the browser suite; this is the behavior.

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}
afterEach(() => vi.unstubAllGlobals());

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, upgradeHint: "x", buildSnippet: () => "" };
const flush = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

async function render() {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const body = u.endsWith("/projects") ? { projects: [] } : u.endsWith("/integrations") ? { linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  const { renderPanel } = await mountApp();
  await renderPanel(HOST as never);
}
const $ = (id: string) => document.getElementById(id)!;
const sidebar = () => document.querySelector(".ds-app__sidebar")!;

describe("the phone menu", () => {
  it("puts the brand and Menu in the bar, and the nav and its foot in the menu Menu controls", async () => {
    await render();
    const bar = document.querySelector(".ds-app__bar")!;
    expect(bar.contains($("nav-home"))).toBe(true);
    expect(bar.contains($("nav-menu"))).toBe(true);
    const menu = $("app-menu");
    expect(menu.classList.contains("ds-app__menu")).toBe(true);
    expect($("nav-menu").getAttribute("aria-controls")).toBe("app-menu");
    expect(menu.querySelector(".ds-sidenav")).not.toBeNull();
    expect(menu.contains($("nav-out")), "Sign out is in the menu").toBe(true);
  });

  it("Menu opens and closes it, saying which", async () => {
    await render();
    const menu = $("nav-menu");
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    menu.click();
    expect(sidebar().classList.contains("is-open")).toBe(true);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    menu.click();
    expect(sidebar().classList.contains("is-open")).toBe(false);
    expect(menu.getAttribute("aria-expanded")).toBe("false");
  });

  it("Esc closes it and puts focus back on Menu", async () => {
    await render();
    $("nav-menu").click();
    $("nav-i").focus();
    $("nav-i").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sidebar().classList.contains("is-open")).toBe(false);
    expect(document.activeElement?.id).toBe("nav-menu");
  });

  it("choosing a screen closes it", async () => {
    await render();
    $("nav-menu").click();
    $("nav-i").click();
    await flush();
    expect(sidebar().classList.contains("is-open")).toBe(false);
    expect($("nav-menu").getAttribute("aria-expanded")).toBe("false");
  });

  it("a press on the page under it closes it", async () => {
    await render();
    $("nav-menu").click();
    $("ds-panel").click();
    expect(sidebar().classList.contains("is-open")).toBe(false);
  });
});
