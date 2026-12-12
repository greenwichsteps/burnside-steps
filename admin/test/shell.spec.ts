import { describe, it, expect, vi, afterEach } from "vitest";

// The sidebar shell: what the sidebar says about the plan, what a host may add
// to it, and confirmThen's two focus moves, which the sidebar's screens rely on.
//
// dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
async function load() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return { shell: await import("../shell"), panel: await import("../panel") };
}

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200 });
  }));
}

const HOST = {
  apiBase: "/admin/api",
  tabs: [],
  signOut: () => {},
  buildSnippet: (p: string) => `<script data-project="${p}"></script>`,
};

/** A host's plan line: the shell renders whatever the host says about the count and the cap. */
const usageLine = (u: { used: number; max: number }) => `${u.used} of ${u.max} projects`;

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the sidebar's plan box, and what a host adds to the sidebar", () => {
  it("self-host adds no screen of its own", async () => {
    const { shell } = await load();
    const { tabs } = await import("../tabs");
    const html = shell.shell({ ...HOST, tabs } as never, "projects", "");
    expect(html, "control: the sidebar did not render").toContain('id="nav-p"');
    expect(tabs).toEqual([]);
  });

  it("self-host shows no plan line", async () => {
    const first = await load();
    stubApi({
      "/projects": { projects: Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, origins: ["https://a.test"], teamId: "t" })) },
      "/entitlements": { maxProjects: null, removeBranding: true },
    });
    await first.panel.renderPanel(HOST as never);
    expect(document.querySelectorAll("#ds-panel .ds-list > li").length, "control: the 7 projects rendered").toBe(7);
    expect(document.getElementById("nav-usage")).toBeNull();
    const box = document.querySelector(".app-plan");
    expect(box, "control: the plan box rendered").toBeTruthy();
    expect(box!.textContent!.trim(), "the plan box says something on a self-hosted relay").toBe("");
  });

  it("a host that supplies usageLine shows its plan line", async () => {
    const first = await load();
    stubApi({
      "/projects": { projects: [{ id: "a", name: "A", origins: ["https://a.test"], teamId: "t" }, { id: "b", name: "B", origins: ["https://b.test"], teamId: "t" }] },
      "/entitlements": { maxProjects: 3, removeBranding: false },
    });
    await first.panel.renderPanel({ ...HOST, usageLine } as never);
    expect(document.getElementById("nav-usage")?.textContent).toBe("2 of 3 projects");
  });

  it("shows usage once the Projects list has counted", async () => {
    const first = await load();
    stubApi({
      "/projects": { projects: [{ id: "acme", name: "Acme", origins: ["https://acme.test"], teamId: "t" }] },
      "/entitlements": { maxProjects: 3 },
    });
    await first.panel.renderPanel({ ...HOST, usageLine } as never);
    expect(document.getElementById("nav-usage")?.textContent).toBe("1 of 3 projects");

    // A fresh module has counted nothing, and no screen but Projects fetches to count. The positive
    // half above is this half's control: the same id, rendered by the same shell.
    const fresh = await load();
    stubApi({ "/integrations": { linear: { connections: [] } } });
    await fresh.panel.renderIntegrations({ ...HOST, usageLine } as never);
    expect(document.querySelector(".ds-app__sidebar"), "control: the shell did not render").toBeTruthy();
    expect(document.getElementById("nav-usage"), "a usage line with nothing counted").toBeNull();
  });

  it("puts the host's extra and the account in the sidebar", async () => {
    const { shell } = await load();
    const host = { ...HOST, account: { email: "a@b.c" }, navExtra: () => '<button id="x-extra">X</button>' };
    shell.mountShell(host as never, "projects", `<header class="ds-pagehead"><div><h1 class="ds-pagehead__title" id="page-title" tabindex="-1">Projects</h1></div></header>`);
    const side = document.querySelector(".ds-app__sidebar")!;
    expect(side, "no sidebar").toBeTruthy();
    const extra = document.getElementById("x-extra")!;
    const email = [...side.querySelectorAll(".ds-note")].find((n) => n.textContent === "a@b.c");
    const out = document.getElementById("nav-out")!;
    expect(side.contains(extra), "the host's extra is not in the sidebar").toBe(true);
    expect(email, "the account's email is not in the sidebar").toBeTruthy();
    expect(side.contains(out)).toBe(true);
    expect(extra.compareDocumentPosition(out) & Node.DOCUMENT_POSITION_FOLLOWING, "Sign out comes before the extra").toBeTruthy();
    expect(email!.compareDocumentPosition(out) & Node.DOCUMENT_POSITION_FOLLOWING, "Sign out comes before the email").toBeTruthy();
  });
});

// The "self-host shows no plan line" test above builds its own host, so it cannot see app.ts. This
// reads app.ts itself: its host must not set usageLine. Comments stripped, the pattern built from
// parts.
describe("self-host's own host", () => {
  it("supplies no plan line", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync(`${process.cwd()}/app.ts`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code, "control: the host literal was read").toContain("apiBase:");
    expect(code).not.toMatch(new RegExp("usage" + "Line"));
  });
});

describe("the sidebar's other controls", () => {
  it("runs Projects from the brand", async () => {
    const { panel } = await load();
    stubApi({ "/integrations": { linear: { connections: [] } }, "/projects": { projects: [] }, "/entitlements": { maxProjects: 3 } });
    await panel.renderIntegrations(HOST as never);
    expect(document.getElementById("new"), "control: Projects is already showing").toBeNull();
    document.getElementById("nav-home")!.click();
    await vi.waitFor(() => expect(document.getElementById("new"), "the brand did not open Projects").toBeTruthy());
  });

  it("marks no item current for a screen the sidebar does not list", async () => {
    const { shell } = await load();
    const html = shell.shell(HOST as never, "upgrade", "");
    expect(html, "control: the sidebar did not render").toContain('id="nav-p"');
    expect(html).not.toContain("aria-current");
  });
});

describe("confirmThen", () => {
  async function setUp(within = false) {
    document.body.innerHTML = `<div id="app"><div class="row"><button type="button" id="t">Delete</button></div><div id="slot"></div></div>`;
    vi.resetModules();
    const { confirmThen } = await import("../confirm");
    const done = vi.fn();
    confirmThen("t", {
      consequence: "This goes.", confirmLabel: "Delete it", failure: "It did not go.",
      run: async () => 200, done,
      ...(within ? { within: document.getElementById("slot")! } : {}),
    });
    return done;
  }

  it("moves focus to Keep it when it asks", async () => {
    await setUp();
    const t = document.getElementById("t")!;
    t.focus();
    t.click();
    expect(document.getElementById("t-confirm"), "control: the confirmation did not open").toBeTruthy();
    expect(document.activeElement?.id).toBe("t-keep");
  });

  it("gives the focused Keep it the consequence as its description", async () => {
    await setUp();
    document.getElementById("t")!.click();
    const focused = document.activeElement as HTMLElement;
    expect(focused.id, "control: focus is on Keep it").toBe("t-keep");
    const described = focused.getAttribute("aria-describedby");
    expect(described, "Keep it has no description").toBeTruthy();
    expect(document.getElementById(described!)?.textContent).toBe("This goes.");
  });

  it("returns focus to the trigger when kept", async () => {
    await setUp();
    const before = document.getElementById("t")!;
    before.click();
    document.getElementById("t-keep")!.click();
    expect(document.getElementById("t-confirm"), "Keep it left the confirmation open").toBeNull();
    expect(document.activeElement?.id, "focus was dropped when the region was restored").toBe("t");
    // The region was rebuilt, so this is the restored trigger rather than one focus survived on.
    expect(document.activeElement === before).toBe(false);
    // And re-armed: it asks again rather than doing nothing.
    document.getElementById("t")!.click();
    expect(document.getElementById("t-confirm"), "the restored trigger is not re-armed").toBeTruthy();
  });

  it("replaces only the region it was given", async () => {
    await setUp(true);
    document.getElementById("t")!.click();
    const slot = document.getElementById("slot")!;
    expect(slot.querySelector("#t-confirm"), "the slot does not hold the confirmation").toBeTruthy();
    expect(document.getElementById("t"), "the trigger's row was replaced too").toBeTruthy();
  });
});
