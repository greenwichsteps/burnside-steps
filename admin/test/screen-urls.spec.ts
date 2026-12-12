import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// The screen you are on is in the URL's hash, so a refresh or a bookmark lands on it.

const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "linear", teamId: "t" } };

function host(render = vi.fn()) {
  return {
    apiBase: "/admin/api",
    tabs: [{ id: "nav-b", label: "Billing", path: "billing", render }],
    signOut: () => {},
    upgradeHint: "",
    buildSnippet: (p: string) => p,
  };
}

async function load() {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const body = u.endsWith("/projects") ? { projects: [PROJECT] } : u.endsWith("/integrations") ? { linear: { connections: [{ id: "default", last4: "abcd", projects: [] }] } } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

const title = () => document.getElementById("page-title")?.textContent;
const go = (hash: string) => history.replaceState(null, "", `/admin/${hash}`);

beforeEach(() => go(""));
afterEach(() => vi.unstubAllGlobals());

describe("each screen writes itself into the URL", () => {
  it("Integrations is #integrations, in place of the current entry, not a new one", async () => {
    const panel = await load();
    const before = history.length;
    await panel.renderIntegrations(host() as never);
    expect(location.hash).toBe("#integrations");
    expect(location.pathname, "the path is the host's own").toBe("/admin/");
    expect(history.length, "a screen change added a history entry").toBe(before);
  });

  it("Screenshots is #screenshots", async () => {
    const panel = await load();
    await panel.renderScreenshots(host() as never);
    expect(location.hash).toBe("#screenshots");
  });

  it("Projects is the bare URL", async () => {
    go("#integrations");
    const panel = await load();
    await panel.renderPanel(host() as never);
    expect(title(), "control: Projects rendered").toBe("Projects");
    expect(location.hash).toBe("");
    expect(location.href.endsWith("/admin/"), location.href).toBe(true);
  });

  it("a host's own screen is its tab's path", async () => {
    const { mountShell } = await import("../shell");
    mountShell(host() as never, "nav-b", `<h1 id="page-title">Billing</h1>`);
    expect(location.hash).toBe("#billing");
  });

  it("an open project is #projects/<id>, and a new one #projects/new", async () => {
    const panel = await load();
    await panel.renderProjectPage(host() as never, "acme");
    expect(location.hash).toBe("#projects/acme");
    await panel.renderProjectPage(host() as never, null);
    expect(location.hash).toBe("#projects/new");
  });

  it("keeps the query string, which a host may need to read", async () => {
    history.replaceState(null, "", "/admin/?welcome=1");
    const panel = await load();
    await panel.renderIntegrations(host() as never);
    expect(location.search).toBe("?welcome=1");
  });
});

describe("renderStart opens the screen the URL names", () => {
  it("#integrations opens Integrations", async () => {
    go("#integrations");
    const panel = await load();
    await panel.renderStart(host() as never);
    expect(title()).toBe("Integrations");
    expect(document.querySelector('[aria-current="page"]')!.id).toBe("nav-i");
  });

  it("#screenshots opens Screenshots", async () => {
    go("#screenshots");
    const panel = await load();
    await panel.renderStart(host() as never);
    expect(title()).toBe("Screenshots");
  });

  it("a host's path opens that tab", async () => {
    go("#billing");
    const render = vi.fn();
    const panel = await load();
    await panel.renderStart(host(render) as never);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("#projects/<id> opens that project", async () => {
    go("#projects/acme");
    const panel = await load();
    await panel.renderStart(host() as never);
    expect(title()).toBe("Acme");
    expect(location.hash).toBe("#projects/acme");
  });

  it("#projects/new opens the new-project form", async () => {
    go("#projects/new");
    const panel = await load();
    await panel.renderStart(host() as never);
    expect(location.hash).toBe("#projects/new");
    expect(document.querySelector("#crumb-projects"), "control: the project page rendered").not.toBeNull();
  });

  it("a project that no longer exists opens Projects and clears the link", async () => {
    go("#projects/gone");
    const panel = await load();
    await panel.renderStart(host() as never);
    expect(title()).toBe("Projects");
    expect(location.hash).toBe("");
  });

  // A crafted link puts any text after #projects/, and that id later
  // builds the Save and Delete request paths. Only a real project id, of a project that exists.
  it("an id that is not a project id opens Projects, and never asks the API about it", async () => {
    for (const h of ["#projects/..%2Fintegrations%2Flinear", "#projects/a/b", "#projects/A B"]) {
      go(h);
      const panel = await load();
      await panel.renderStart(host() as never);
      expect(title(), h).toBe("Projects");
      const asked = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
      expect(asked.filter((u) => /\/projects\/./.test(u)), h).toEqual([]);
    }
  });

  it("says it couldn't load, with no form wearing the id, when the project list does not load", async () => {
    go("#projects/acme");
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => new Response(JSON.stringify(String(url).endsWith("/projects") ? { error: "boom" } : {}), { status: String(url).endsWith("/projects") ? 500 : 200 })));
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    const panel = await import("../panel");
    await panel.renderStart(host() as never);
    expect(document.getElementById("load-failed"), "the failed load is not said").not.toBeNull();
    expect(document.getElementById("save"), "a Save button for an unverified id").toBeNull();
  });

  it("no hash, or one it does not know, opens Projects", async () => {
    for (const h of ["", "#nope", "#projects"]) {
      go(h);
      const panel = await load();
      await panel.renderStart(host() as never);
      expect(title(), h).toBe("Projects");
    }
  });
});
