import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// admin/dom.ts captures `app` at module load: `export const app =
// document.getElementById("app")!`. So the #app node must exist BEFORE panel.ts
// is imported, and modules must be reset between tests that re-import.
async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

// The screens call global fetch through apiFor(host.apiBase), so stubbing fetch is enough; no
// module mocking required.
function stubApi(routes: Record<string, unknown>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200 });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const SELF_HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (projectId: string, mode?: string) => `<script data-project="${projectId}"${mode ? ` data-mode="${mode}"` : ""}></script>` };

// Covers: the list shows every project the API returns, reads them from the host's API base,
// offers New project when there are none, and the shell carries the three nav destinations.
// The row markup itself (names, destinations, one control per row) is held by projects-list.spec.ts.
describe("renderPanel", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("lists every project returned by the API", async () => {
    // Read from the name buttons, not the page text: the hidden snippet carries each id too, so a
    // text match would pass with no row rendered at all.
    stubApi({ "/projects": { projects: [
      { id: "acme", name: "Acme", origins: ["https://acme.example"], teamId: "team-1" },
      { id: "demo", name: "Demo", origins: ["https://demo.example"], teamId: "team-2" },
    ] } });
    const { renderPanel } = await mountApp();
    await renderPanel(SELF_HOST);
    const names = [...document.querySelectorAll(".ds-list__row .app-row__name")].map((b) => [b.getAttribute("data-open"), b.textContent]);
    expect(names).toEqual([["acme", "Acme"], ["demo", "Demo"]]);
  });

  it("reads the project list from the admin API base", async () => {
    const calls = stubApi({ "/projects": { projects: [] } });
    const { renderPanel } = await mountApp();
    await renderPanel(SELF_HOST);
    expect(calls.some((c) => c.url.includes("/admin/api/projects"))).toBe(true);
  });

  it("offers a way to create a project when none exist", async () => {
    stubApi({ "/projects": { projects: [] } });
    const { renderPanel } = await mountApp();
    await renderPanel(SELF_HOST);
    // The button itself: the empty state's own sentence also mentions creating one.
    const btn = document.getElementById("new") as HTMLButtonElement;
    expect(btn.textContent).toBe("New project");
    expect(btn.disabled).toBe(false);
  });

  it("exposes the three nav destinations", async () => {
    stubApi({ "/projects": { projects: [] } });
    const { renderPanel } = await mountApp();
    await renderPanel(SELF_HOST);
    // From the sidebar's items, not the page text: the page's own title is "Projects".
    const items = [...document.querySelectorAll(".ds-sidenav .ds-sidenav__item")].map((b) => b.textContent);
    for (const dest of ["Projects", "Integrations", "Screenshots"]) {
      expect(items, `${dest} missing from nav`).toContain(dest);
    }
  });
});
