import { describe, it, expect, vi, afterEach } from "vitest";

// Screens load before they draw, so a slow screen opened first could draw over a quick one opened
// second: click a project, then Integrations, and the project page would appear last.

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" };
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("two screens opened in a row", () => {
  it("shows the one opened last, even when the first answers later", async () => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      const u = String(url);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith("/entitlements")) { await held; return json({ maxProjects: Infinity }); }
      if (u.endsWith("/projects")) return json({ projects: [{ id: "acme", name: "Acme", origins: [], mode: "on", destination: { kind: "github", owner: "o", repo: "r" } }] });
      if (u.endsWith("/integrations")) return json({ linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } });
      return json({});
    }));
    const { renderProjectPage, renderIntegrations } = await import("../panel");
    const slow = renderProjectPage(HOST as never, "acme");
    await renderIntegrations(HOST as never);
    expect(document.getElementById("page-title")?.textContent, "control: Integrations didn't draw").toBe("Integrations");
    release();
    await slow;
    await settle();
    expect(document.getElementById("page-title")?.textContent, "the slower screen drew over the newer one").toBe("Integrations");
  });
});

// A sidebar click shows at once; otherwise nothing changes until the next screen has loaded.
describe("a sidebar click", () => {
  it("marks the item current and says it's loading, before the screen arrives", async () => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let hold = false;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      const u = String(url);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith("/integrations")) { if (hold) await held; return json({ linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } }); }
      if (u.endsWith("/projects")) return json({ projects: [] });
      if (u.endsWith("/entitlements")) return json({ maxProjects: Infinity });
      return json({});
    }));
    const { renderPanel } = await import("../panel");
    await renderPanel(HOST as never);
    await settle();
    hold = true;
    (document.getElementById("nav-i") as HTMLButtonElement).click();
    await settle();
    expect(document.getElementById("nav-i")!.getAttribute("aria-current")).toBe("page");
    expect(document.getElementById("nav-p")!.hasAttribute("aria-current")).toBe(false);
    expect(document.getElementById("ds-panel")!.textContent).toMatch(/Loading/);
    release();
    await settle();
    expect(document.getElementById("page-title")?.textContent).toBe("Integrations");
  });
});
