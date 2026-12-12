import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Every navigation control and Sign out is a button. An `<a>` with no href is not focusable and
// exposes role `generic`, so without a tabindex, role="button" or keydown handler a keyboard or
// screen-reader user who signed in could never reach Integrations or Screenshots, and could never
// sign out: the panel would be mouse-only, on the surface a self-hoster administers their relay
// from.
//
// The sidebar's nav is a list of buttons in a <nav>, the current one marked aria-current.
// Covers: every nav control is a focusable, named button; every section is reachable by
// keyboard; the current screen is announced as current; focus is never dropped to <body> after a
// navigation (it goes back to the activated sidebar item, or to the new page's title for in-page
// navigation).
//
// What jsdom cannot see: real focus rings, real screen-reader output, and layout. The layout is
// measured in Chromium by browser/panel-layout.browser.ts.

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200 });
  }));
}

afterEach(() => vi.unstubAllGlobals());

const SELF_HOST = {
  apiBase: "/admin/api",
  tabs: [],
  signOut: () => {},
  buildSnippet: (projectId: string) => `<script data-project="${projectId}"></script>`,
};

const ROUTES = {
  "/projects": { projects: [] },
  "/entitlements": { maxProjects: 3 },
  "/integrations": { linear: { connections: [] } },
  "/shots": { shots: [], truncated: false },
};

async function renderShell() {
  const panel = await mountApp();
  stubApi(ROUTES);
  await panel.renderPanel(SELF_HOST as never);
  return panel;
}

type Panel = Awaited<ReturnType<typeof mountApp>>;
// Each screen and the sidebar item that must be current on it.
const SCREENS: [string, (p: Panel) => Promise<unknown>][] = [
  ["nav-p", (p) => p.renderPanel(SELF_HOST as never)],
  ["nav-i", (p) => p.renderIntegrations(SELF_HOST as never)],
  ["nav-s", (p) => p.renderScreenshots(SELF_HOST as never)],
];

describe("admin shell keyboard accessibility", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("renders every navigation control as a focusable button, not a bare anchor", async () => {
    await renderShell();
    for (const id of ["nav-p", "nav-i", "nav-s", "nav-out", "nav-home"]) {
      const el = document.getElementById(id);
      expect(el, `${id} is missing`).toBeTruthy();
      // The property, stated two ways: an anchor without href satisfies neither.
      expect(el!.tagName, `${id} must be a button`).toBe("BUTTON");
      expect(el!.getAttribute("type"), `${id} must not submit a form`).toBe("button");
    }
  });

  it.each(SCREENS)("marks the current screen and only it (%s)", async (id, render) => {
    const panel = await mountApp();
    stubApi(ROUTES);
    await render(panel);
    const marked = [...document.querySelectorAll(".ds-app__sidebar [aria-current]")];
    expect(marked.map((e) => e.id), "exactly one sidebar item is current, and it is this screen's").toEqual([id]);
    expect(marked[0]!.getAttribute("aria-current")).toBe("page");
    // No tab semantics alongside aria-current. The positive half above is this negative's
    // control: the shell rendered, with its nav.
    expect(document.querySelector('[role="tablist"],[role="tab"],[aria-selected]'), "the nav carries tab semantics").toBeNull();
  });

  it("puts every section in the tab order", async () => {
    await renderShell();
    const items = [...document.querySelectorAll<HTMLButtonElement>(".ds-sidenav__item")];
    expect(items.length, "control: found too few sidebar items to mean anything").toBeGreaterThanOrEqual(4);
    for (const el of items) {
      const tabindex = el.getAttribute("tabindex");
      expect(tabindex === null || Number(tabindex) >= 0, `${el.id} is out of the tab order (tabindex ${tabindex})`).toBe(true);
      expect(el.disabled, `${el.id} is disabled`).toBe(false);
    }
  });

  // Activation re-renders the shell, destroying the control the user is standing on. Without
  // restoration, focus falls to <body> and the user is silently returned to the top of the
  // document on every activation -- usable with a mouse, unusable without one.
  it("returns focus to the activated section after the re-render replaces it", async () => {
    await renderShell();
    const before = document.getElementById("nav-i")!;
    before.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(document.activeElement?.id, "focus was dropped to the body by the re-render").toBe("nav-i");
    // Proving it is the REBUILT control and not the stale one, which is what makes this a real
    // restoration rather than focus that merely survived.
    expect(document.activeElement === before, "the shell was re-rendered, so this must be a new node").toBe(false);
  });

  it.each(SCREENS)("names the page it shows (%s)", async (id, render) => {
    const panel = await mountApp();
    stubApi(ROUTES);
    await render(panel);
    const main = document.getElementById("ds-panel")!;
    const title = document.getElementById(main.getAttribute("aria-labelledby") ?? "");
    expect(title?.tagName, "the page is not labeled by its heading").toBe("H1");
    expect(title!.textContent!.trim()).toBe(document.getElementById(id)!.textContent!.trim());
  });

  it("moves focus to the new page's title after in-page navigation", async () => {
    const panel = await renderShell();
    expect(document.activeElement, "control: something already held focus").toBe(document.body);
    const { navigate } = panel;
    await navigate(() => panel.renderIntegrations(SELF_HOST as never));
    expect(document.activeElement?.id).toBe("page-title");
    expect(document.activeElement?.textContent, "focus is on a title, but not the new page's").toBe("Integrations");
  });

  it("signs out on activation", async () => {
    const panel = await mountApp();
    stubApi(ROUTES);
    let signedOut = false;
    await panel.renderPanel({ ...SELF_HOST, signOut: () => { signedOut = true; } } as never);

    document.getElementById("nav-out")!.click();
    expect(signedOut, "the only way out of the panel must be operable").toBe(true);
  });
});
