import { describe, it, expect, vi, afterEach } from "vitest";

// The plan line cannot wait for Projects to count projects: a first screen elsewhere, such as a
// refresh on Integrations, shows it too.

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; history.replaceState(null, "", "/"); });

describe("the sidebar's plan line", () => {
  it("is there on a first screen other than Projects", async () => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      const u = String(url);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith("/projects")) return json({ projects: [{ id: "a" }, { id: "b" }] });
      if (u.endsWith("/entitlements")) return json({ maxProjects: 3 });
      if (u.endsWith("/integrations")) return json({ linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } });
      return json({});
    }));
    history.replaceState(null, "", "/#integrations");
    const { renderStart } = await import("../shell");
    const usageLine = (u: { used: number; max: number }) => `${u.used} of ${u.max} projects`;
    await renderStart({ apiBase: "/api", tabs: [], signOut: () => {}, buildSnippet: () => "", usageLine } as never);
    await settle();
    expect(document.getElementById("page-title")?.textContent, "control: Integrations didn't open").toBe("Integrations");
    expect(document.getElementById("nav-usage")?.textContent).toBe("2 of 3 projects");
  });
});
