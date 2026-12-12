import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildSnippet } from "../wizard-state";

/**
 * Consent, the operator-facing half.
 *
 * A per-project consent switch beside the embed attribute cannot be a setting the WIDGET reads at
 * runtime: consent has to be decided before the first network call, a server-side setting lives
 * on the server, and reading it requires exactly the request consent is supposed to gate. Anything
 * that gated submissions instead would be an access control, not consent, because the collection
 * has already happened by then.
 *
 * What does work, and is what an operator actually wants, is for the switch to change the SNIPPET.
 * Tick the box once and every copy of the embed the panel hands out carries
 * `data-consent="deferred"`, including the one a colleague copies next month. The setting is stored
 * per project like `mode`, and its only job is to decide what the panel emits.
 */

describe("the embed snippet", () => {
  it("says nothing about consent by default, so no existing project changes", () => {
    expect(buildSnippet("https://r.example.com", "acme")).not.toContain("data-consent");
  });

  it("carries the attribute when the project requires consent", () => {
    expect(buildSnippet("https://r.example.com", "acme", undefined, true))
      .toContain('data-consent="deferred"');
  });

  it("carries both a mode and consent without either displacing the other", () => {
    const s = buildSnippet("https://r.example.com", "acme", "manual", true);
    expect(s).toContain('data-mode="manual"');
    expect(s).toContain('data-consent="deferred"');
  });

  // The snippet is pasted into an HTML document, so the mode and consent attributes have to leave
  // it one closed tag.
  it("is one well-formed script tag with a mode and consent", () => {
    const s = buildSnippet("https://r.example.com", "acme", "key", true);
    expect(s.match(/<script/g), "more than one script tag").toHaveLength(1);
    expect(s.trim().endsWith("</script>")).toBe(true);
  });
});

// The project page's Install section. Install is shown only for a project that has an id, so every
// case opens an existing project; a new one gains it after its first save (project-page.spec.ts).
// Covers: the setting is offered, reflects the stored value, updates the shown snippet without a
// save, and is sent on save.
describe("the project page", () => {
  const HOST = {
    apiBase: "/admin/api", tabs: [], signOut: () => {},
    buildSnippet: (projectId: string, mode?: string, consent?: boolean) =>
      buildSnippet("https://r.example.com", projectId, mode, consent),
  };

  const mount = async (project: Record<string, unknown> | null) => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    // `{ projects: [...] }`, the shape the project page reads.
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) =>
      new Response(JSON.stringify(
        String(u).includes("entitlements") ? { maxProjects: 3 } : { projects: project ? [project] : [] },
      ), { status: 200 })));
    const page = await import("../project-page");
    await page.renderProjectPage(HOST as never, project ? String(project.id) : null);
    return page;
  };

  beforeEach(() => { document.body.innerHTML = ""; });
  afterEach(() => vi.unstubAllGlobals());

  it("offers the setting", async () => {
    await mount({ id: "acme", origins: [], teamId: "t" });
    expect(document.getElementById("requireConsent"), "no way for an operator to ask for this").toBeTruthy();
  });

  // The setting only works if the site calls start() once the visitor agrees, and the dashboard is
  // the one place a developer is told so.
  it("names the call the site must make once the visitor agrees", async () => {
    await mount({ id: "acme", origins: [], teamId: "t" });
    expect(document.getElementById("requireConsent-help")?.textContent).toContain("window.BurnsideSteps.start()");
  });

  it("reflects a project that already requires it", async () => {
    await mount({ id: "acme", origins: [], teamId: "t", requireConsent: true });
    expect((document.getElementById("requireConsent") as HTMLInputElement).checked).toBe(true);
  });

  it("is off for a project that does not", async () => {
    await mount({ id: "acme", origins: [], teamId: "t" });
    expect((document.getElementById("requireConsent") as HTMLInputElement).checked).toBe(false);
  });

  // The snippet is the entire point of the setting, so it has to follow the box without a save:
  // an operator ticks it and copies, in that order.
  it("updates the shown snippet the moment the box is ticked", async () => {
    await mount({ id: "acme", origins: [], teamId: "t" });
    expect(document.getElementById("installSnippet")!.textContent).not.toContain("data-consent");
    const box = document.getElementById("requireConsent") as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(document.getElementById("installSnippet")!.textContent, "the snippet ignored the setting")
      .toContain('data-consent="deferred"');
  });

  it("sends the setting when the project is saved", async () => {
    await mount({ id: "acme", origins: ["https://acme.test"], teamId: "t" });
    (document.getElementById("requireConsent") as HTMLInputElement).checked = true;
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: unknown, init?: RequestInit) => {
      if (init) calls.push(init);
      return new Response("{}", { status: 200 });
    }));
    document.getElementById("save")!.dispatchEvent(new Event("click"));
    await vi.waitFor(() => {
      const put = calls.find((c) => c.method === "PUT" || c.method === "POST");
      expect(put, "nothing was saved").toBeTruthy();
      expect(JSON.parse(String(put!.body)), "the setting was dropped on save")
        .toMatchObject({ requireConsent: true });
    });
  });
});
