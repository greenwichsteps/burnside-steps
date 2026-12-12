import { describe, it, expect, vi, afterEach } from "vitest";

// Details of the shared screens: the project page's sections, the upgrade notes and their links,
// Integrations' buttons and the Screenshots rows. The host has an upgrade screen, so the notes that
// link to it render.

const UPGRADE = `go Pro on the <button type="button" class="ds-link linklike" data-nav="nav-b">Billing screen</button>`;
function host(render = vi.fn()) {
  return {
    apiBase: "/admin/api",
    tabs: [{ id: "nav-b", label: "Billing", path: "billing", render }],
    signOut: () => {},
    upgradeHint: UPGRADE,
    plans: { limited: "the free plan", full: "Pro" },
    buildSnippet: (p: string) => `<script data-project="${p}"></script>`,
  };
}

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200 });
  }));
}

async function page() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../project-page");
}
async function list() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../projects-list");
}

const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "github", owner: "acme", repo: "web" } };
const order = () => [...document.querySelectorAll<HTMLElement>(".ds-settings__section")].map((s) => s.getAttribute("aria-labelledby")!.replace(/^sec-|-title$/g, ""));

afterEach(() => vi.unstubAllGlobals());

describe("the project page's Install section", () => {
  it("comes straight after the success message when a project has just been created", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await page();
    await renderProjectPage(host() as never, "acme", { justCreated: true });
    expect(order()[0]).toBe("install");
    const msg = document.getElementById("created-msg")!;
    const install = document.querySelector('[aria-labelledby="sec-install-title"]')!;
    // Nothing but the message stands between the page head and the snippet.
    expect(msg.nextElementSibling?.querySelector(".ds-settings__section")).toBe(install);
  });

  it("is second on an existing project, after Project", async () => {
    stubApi({ "/projects": { projects: [PROJECT] } });
    const { renderProjectPage } = await page();
    await renderProjectPage(host() as never, "acme");
    expect(order().slice(0, 2)).toEqual(["project", "install"]);
  });

  // On create Install would hold only the consent box, so it's absent until the project exists,
  // and the box is in Who sees the widget on create and edit alike, so it never moves.
  it("has no Install on create, and the consent box is in the same place on create and edit", async () => {
    stubApi({});
    const { renderProjectPage } = await page();
    await renderProjectPage(host() as never, null);
    expect(order()).not.toContain("install");
    const sectionOf = () => document.getElementById("requireConsent")!.closest(".ds-settings__section")!.getAttribute("aria-labelledby");
    expect(sectionOf()).toBe("sec-who-title");
    stubApi({ "/projects": { projects: [PROJECT] } });
    await renderProjectPage(host() as never, "acme");
    expect(order(), "control: an existing project has Install").toContain("install");
    expect(sectionOf()).toBe("sec-who-title");
  });
});

describe("Widget color without Pro", () => {
  it("locks the swatch and says how to get it, with a working link to the upgrade screen", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: false } });
    const render = vi.fn();
    const { renderProjectPage } = await page();
    await renderProjectPage(host(render) as never, "acme");
    const accent = document.getElementById("accent") as HTMLInputElement;
    expect(accent.disabled).toBe(true);
    const note = document.getElementById("accent-locked")!;
    expect(note.textContent).toBe("Widget color is part of Pro. To change it, go Pro on the Billing screen.");
    note.querySelector<HTMLButtonElement>("[data-nav]")!.click();
    await vi.waitFor(() => expect(render).toHaveBeenCalled());
  });

  it("says nothing about Pro when theming is included", async () => {
    stubApi({ "/projects": { projects: [PROJECT] }, "/entitlements": { theming: true } });
    const { renderProjectPage } = await page();
    await renderProjectPage(host() as never, "acme");
    expect(document.getElementById("accent-locked")).toBeNull();
  });
});

describe("the plan limit on Projects", () => {
  const three = Array.from({ length: 3 }, (_, i) => ({ ...PROJECT, id: `p${i}` }));

  it("keeps New project looking like the page's main button, disabled", async () => {
    stubApi({ "/projects": { projects: three }, "/entitlements": { maxProjects: 3 } });
    const { renderPanel } = await list();
    await renderPanel(host() as never);
    const btn = document.getElementById("new") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.classList.contains("ds-btn--accent")).toBe(true);
  });

  it("shows the note as a message under the page head, before the list", async () => {
    stubApi({ "/projects": { projects: three }, "/entitlements": { maxProjects: 3 } });
    const { renderPanel } = await list();
    await renderPanel(host() as never);
    const help = document.getElementById("cap-help")!;
    expect(help.classList.contains("ds-message")).toBe(true);
    expect(help.compareDocumentPosition(document.querySelector(".ds-list")!) & Node.DOCUMENT_POSITION_FOLLOWING, "the note is not before the list").toBeTruthy();
  });

  it("links the upgrade screen it names", async () => {
    stubApi({ "/projects": { projects: three }, "/entitlements": { maxProjects: 3 } });
    const render = vi.fn();
    const { renderPanel } = await list();
    await renderPanel(host(render) as never);
    document.querySelector<HTMLButtonElement>("#cap-help [data-nav]")!.click();
    await vi.waitFor(() => expect(render).toHaveBeenCalled());
  });
});

describe("Integrations, a connected tracker", () => {
  async function connected() {
    stubApi({ "/integrations": { linear: { connections: [{ id: "default", last4: "abcd", viewer: "Jane Doe", addedAt: Date.UTC(2026, 10, 24, 12), projects: [] }] }, github: { connections: [] }, gitlab: { connections: [] } }, "/projects": { projects: [] } });
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    const { renderIntegrations } = await import("../panel");
    await renderIntegrations(host() as never);
  }

  it("says Connected in the success tone", async () => {
    await connected();
    const badge = document.querySelector('[aria-labelledby="sec-linear-title"] .ds-badge')!;
    expect(badge.textContent).toBe("Connected");
    expect(badge.classList.contains("ds-badge--success")).toBe(true);
  });

  it("keeps Disconnect secondary until its confirmation, in an .app-actions row", async () => {
    await connected();
    const off = document.getElementById("linear-disconnect")!;
    expect(off.className).toBe("ds-btn ds-btn--secondary");
    const row = off.parentElement!;
    expect(row.className).toBe("app-actions");
  });
});

describe("Screenshots", () => {
  const SHOTS = { shots: [
    { handle: "h1", size: 41_000, meta: { projectId: "acme", submissionId: "SUB-7", submittedAt: Date.UTC(2025, 7, 24, 12) } },
    { handle: "h2", size: 2_000, meta: { projectId: "gone" } },
  ], truncated: false };
  async function screen() {
    stubApi({ "/shots": SHOTS, "/projects": { projects: [PROJECT] } });
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    const { renderScreenshots } = await import("../panel");
    await renderScreenshots(host() as never);
  }
  const rows = () => [...document.querySelectorAll<HTMLElement>('[aria-label="Screenshots"] > .ds-list__row')];

  it("shows each image, so the operator sees what they delete", async () => {
    await screen();
    const img = rows()[0]!.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/admin/api/shots/h1");
    expect(img.getAttribute("loading")).toBe("lazy");
    // The thumbnail opens the full image, so the description is the link's name.
    const link = img.closest("a")!;
    expect(link.getAttribute("href")).toBe("/admin/api/shots/h1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("aria-label")).toBe("Screenshot from report SUB-7, full size (opens in a new tab)");
    expect(img.getAttribute("alt"), "the link and its image would both be announced").toBe("");
  });

  it("names the project, falling back to its id when the project is gone", async () => {
    await screen();
    expect(rows()[0]!.querySelector("strong")!.textContent).toBe("Acme");
    expect(rows()[1]!.querySelector("strong")!.textContent).toBe("gone");
  });

  it("does not print the storage handle", async () => {
    await screen();
    expect(rows()[0]!.querySelector(".ds-note")!.textContent).toBe("Aug 24, 2025 · 40 KB");
  });

  // The alignment itself is measured by the browser suite; this pins the markup it depends on.
  it("styles the project filter as every other dropdown, in the aligned search row", async () => {
    await screen();
    expect(document.getElementById("shot-project")!.className).toBe("ds-select");
    const row = document.querySelector(".app-searchrow")!;
    expect([...row.children].map((c) => c.id || c.querySelector("select, input")!.id)).toEqual(["shot-project", "shot-submission", "shot-search"]);
  });
});
