import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * A screen whose data didn't load must not draw as if there were nothing: Projects would show no
 * rows and the first-run card, and a project would open as a blank form whose Save (a full
 * replace) wipes it. Each says it couldn't load, with Try again. A request that finds the session
 * gone (401 "unauthorized") sends the browser back to sign-in, once someone has signed in.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
 */

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" };
const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "github", owner: "o", repo: "r" } };

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

/** Every route answers 200 except those named in `fail`, which answer `status`. */
function stub(fail: string[], status = 500) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (fail.some((f) => u.endsWith(f))) return json({ error: status === 401 ? "unauthorized" : "boom" }, status);
    if (u.endsWith("/projects")) return json({ projects: [PROJECT] });
    if (u.endsWith("/entitlements")) return json({ maxProjects: Infinity, theming: true, removeBranding: true });
    if (u.endsWith("/integrations")) return json({ linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } });
    return json({});
  }));
}

async function load() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return import("../panel");
}

const text = () => document.getElementById("app")!.textContent ?? "";

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("a screen whose data didn't load", () => {
  it("Projects says so, with no first-run card and no empty list", async () => {
    stub(["/projects"]);
    const { renderPanel } = await load();
    await renderPanel(HOST as never);
    await settle();
    expect(text()).toMatch(/couldn't load this page/i);
    expect(document.getElementById("first-run"), "an unread list was drawn as a new account").toBeNull();
    expect(document.getElementById("load-retry")).not.toBeNull();
  });

  it("Projects says so when the plan didn't load, rather than guessing it", async () => {
    stub(["/entitlements"]);
    const { renderPanel } = await load();
    await renderPanel(HOST as never);
    await settle();
    expect(text()).toMatch(/couldn't load this page/i);
  });

  it("a project's page never draws a form it could save over the project", async () => {
    stub(["/projects"]);
    const { renderProjectPage } = await load();
    await renderProjectPage(HOST as never, "acme");
    await settle();
    expect(text()).toMatch(/couldn't load this page/i);
    expect(document.getElementById("save"), "a Save button on a project that didn't load").toBeNull();
  });

  it("Try again loads the screen again, and shows it once it loads", async () => {
    stub(["/projects"]);
    const { renderPanel } = await load();
    await renderPanel(HOST as never);
    await settle();
    stub([]);
    (document.getElementById("load-retry") as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('[data-open="acme"]'), "the list didn't come back").not.toBeNull();
  });
});

describe("a session that ends while signed in", () => {
  it("sends the browser back to sign-in once, and only for 401 unauthorized", async () => {
    await load();
    const { apiFor, onSessionEnded } = await import("../dom");
    const ended = vi.fn();
    const api = apiFor("/admin/api");

    stub(["/projects"], 401);
    await api("/projects");
    expect(ended, "fired before anyone signed in, so the sign-in screen could loop").not.toHaveBeenCalled();

    onSessionEnded(ended);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "invalid" }), { status: 401 })));
    await api("/login");
    expect(ended, "a wrong password counted as a session ending").not.toHaveBeenCalled();

    stub(["/projects"], 401);
    await api("/projects");
    await api("/projects");
    expect(ended).toHaveBeenCalledTimes(1);
    onSessionEnded(null);
  });
});
