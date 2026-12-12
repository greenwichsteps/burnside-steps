import { describe, it, expect, vi, afterEach } from "vitest";
import { installDialogPolyfill, escape } from "./dialog-polyfill";

/**
 * Leaving a project page with unsaved edits asks first. Four ways out are guarded: a sidebar item,
 * navigate() (the breadcrumb), signing out, and closing or reloading the tab.
 * Every "no dialog" assertion has a positive control: the same route with a dirty page opens one.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
 */
installDialogPolyfill();

type Call = { url: string; method: string };

async function load() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return { page: await import("../project-page"), shell: await import("../shell") };
}

function stubApi(projects: object[], saveStatus = 200) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u, method });
    if (method !== "GET" && u.includes("/projects")) return new Response(JSON.stringify(saveStatus === 200 ? {} : { error: "nope" }), { status: saveStatus });
    if (u.includes("/entitlements")) return new Response(JSON.stringify({ maxProjects: 3 }), { status: 200 });
    if (u.includes("/integrations")) return new Response(JSON.stringify({ linear: { connections: [] } }), { status: 200 });
    if (u.includes("/projects")) return new Response(JSON.stringify({ projects }), { status: 200 });
    return new Response("{}", { status: 200 });
  }));
  return calls;
}

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (p: string) => `<script data-project="${p}"></script>` } as never;
const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "github", owner: "acme", repo: "web" } };
const flush = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const dialog = () => document.querySelector<HTMLDialogElement>("dialog.ds-modal");
const isOpen = () => !!dialog()?.hasAttribute("open");
const type = (id: string, value: string) => { const el = $(id); el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); };
const title = () => document.getElementById("page-title")?.textContent;
const button = (label: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === label)!;

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

async function editPage() {
  const m = await load();
  stubApi([PROJECT]);
  await m.page.renderProjectPage(HOST, "acme");
  return m;
}

describe("leaving the project page by the sidebar", () => {
  it("a clean page navigates with no dialog", async () => {
    await editPage();
    $("nav-i").click(); await flush();
    expect(dialog() && isOpen(), "a dialog opened on a clean page").toBeFalsy();
    expect(title()).toBe("Integrations");
  });

  it("a dirty page opens the dialog instead (control for the case above)", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(true);
    expect(title(), "navigated before the question was answered").toBe("Acme");
    const d = dialog()!;
    expect(d.querySelector("h2")?.textContent).toBe("Leave without saving?");
    expect(d.textContent).toContain("Your changes to this project haven't been saved.");
    expect(button("Keep editing")).toBeTruthy();
    expect(button("Leave without saving").className).toContain("ds-btn--danger");
    expect(document.activeElement, "Keep editing is the default focus").toBe(button("Keep editing"));
  });

  it("Keep editing leaves the page and its edits as they were, focus on the sidebar item", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    button("Keep editing").click(); await flush();
    expect(isOpen()).toBe(false);
    expect($("name").value).toBe("Acme 2");
    expect(title()).toBe("Acme");
    expect(document.activeElement).toBe($("nav-i"));
  });

  it("Escape answers the same as Keep editing", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    escape(dialog()!); await flush();
    expect(isOpen()).toBe(false);
    expect($("name").value).toBe("Acme 2");
    expect(document.activeElement).toBe($("nav-i"));
  });

  it("still asks the second time after Keep editing", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    button("Keep editing").click(); await flush();
    $("nav-s").click(); await flush();
    expect(isOpen()).toBe(true);
    expect(dialog(), "a second dialog element was made").toBe(document.querySelectorAll("dialog.ds-modal")[0]);
    expect(document.querySelectorAll("dialog.ds-modal").length).toBe(1);
  });

  it("Leave without saving carries on to the page that was asked for", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    button("Leave without saving").click(); await flush();
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Integrations");
    expect(document.activeElement, "sidebar rule: focus on the item that was activated").toBe($("nav-i"));
  });

  it("the guard does not outlive the page: Integrations then Projects asks nothing", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    button("Leave without saving").click(); await flush();
    $("nav-p").click(); await flush();
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Projects");
  });
});

describe("what counts as dirty", () => {
  it("typing and then typing it back is clean", async () => {
    await editPage();
    type("name", "Acme 2");
    type("name", "Acme");
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Integrations");
  });

  it("create mode is clean until the operator types something", async () => {
    const m = await load();
    stubApi([]);
    await m.page.renderProjectPage(HOST, null);
    $("nav-i").click(); await flush();
    expect(isOpen(), "a fresh create page asked").toBe(false);
    expect(title()).toBe("Integrations");

    await m.page.renderProjectPage(HOST, null);
    type("name", "Blog");
    $("nav-i").click(); await flush();
    expect(isOpen(), "control: typing a name did not make the create page dirty").toBe(true);
  });

  it("a tag counts once it is named, a blank added row does not", async () => {
    await editPage();
    $("add-tag").click();
    $("nav-i").click(); await flush();
    expect(isOpen(), "a blank tag row is not saved, so it is not a change").toBe(false);

    await editPage();
    $("add-tag").click();
    document.querySelector<HTMLInputElement>(".tag-name")!.value = "Bug";
    $("nav-i").click(); await flush();
    expect(isOpen(), "control: a named tag did not make the page dirty").toBe(true);
  });
});

describe("saving", () => {
  it("clears dirty, and the next navigation asks nothing", async () => {
    const m = await load();
    const calls = stubApi([PROJECT]);
    // An edit save lands on the list, and leaving the list then asks nothing: the save cleared the
    // dirty state.
    await m.page.renderProjectPage(HOST, "acme");
    type("name", "Acme 2");
    $("save").click(); await flush();
    expect(calls.some((c) => c.method === "PUT")).toBe(true);
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Projects");
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Integrations");
  });

  it("a failed save leaves the page dirty", async () => {
    const m = await load();
    stubApi([PROJECT], 500);
    await m.page.renderProjectPage(HOST, "acme");
    type("name", "Acme 2");
    $("save").click(); await flush();
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(true);
  });

  it("a created project's landing page is clean", async () => {
    const m = await load();
    stubApi([{ ...PROJECT, id: "blog", name: "Blog" }]);
    await m.page.renderProjectPage(HOST, null);
    type("name", "Blog");
    type("origin-0", "https://blog.test");
    $("save").click(); await flush();
    expect($("created-msg"), "did not land on the created page").toBeTruthy();
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Integrations");
  });
});

describe("deleting", () => {
  async function dirtyThenDelete() {
    const m = await load();
    stubApi([PROJECT]);
    await m.page.renderProjectPage(HOST, "acme");
    type("name", "Acme 2");
    $("del").click();
    $("del-confirm").click(); await flush();
  }

  it("a dirty page is guarded before the delete (control)", async () => {
    await editPage();
    type("name", "Acme 2");
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(true);
  });

  it("Delete clears the guard: the page it lands on, and the next click, ask nothing", async () => {
    await dirtyThenDelete();
    expect(isOpen(), "the delete's own navigation asked").toBe(false);
    expect(title()).toBe("Projects");
    $("nav-i").click(); await flush();
    expect(isOpen()).toBe(false);
    expect(title()).toBe("Integrations");
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("navigate() is guarded too", () => {
  it("the breadcrumb asks when dirty and goes when clean", async () => {
    await editPage();
    $("crumb-projects").click(); await flush();
    expect(isOpen(), "clean breadcrumb asked").toBe(false);
    expect(title()).toBe("Projects");

    await editPage();
    type("name", "Acme 2");
    $("crumb-projects").focus();
    $("crumb-projects").click(); await flush();
    expect(isOpen(), "control: dirty breadcrumb did not ask").toBe(true);
    expect(title()).toBe("Acme");
    button("Keep editing").click(); await flush();
    expect($("name").value).toBe("Acme 2");
    expect(document.activeElement, "focus returns to the control that tried to leave").toBe($("crumb-projects"));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("Leave through the breadcrumb navigates, and focus follows navigate()'s rule (the title)", async () => {
    await editPage();
    type("name", "Acme 2");
    $("crumb-projects").focus();
    $("crumb-projects").click(); await flush();
    button("Leave without saving").click(); await flush();
    expect(title()).toBe("Projects");
    expect(document.activeElement).toBe($("page-title"));
  });
});

describe("closing or reloading the tab", () => {
  const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

  it("is prevented only while the page is dirty", async () => {
    await editPage();
    expect(unload(), "prevented on a clean page").toBe(false);
    type("name", "Acme 2");
    expect(unload(), "control: not prevented on a dirty page").toBe(true);
    type("name", "Acme");
    expect(unload(), "prevented after the edit was undone").toBe(false);
  });

  it("is not prevented after leaving, or after saving", async () => {
    await editPage();
    type("name", "Acme 2");
    expect(unload()).toBe(true);
    $("nav-i").click(); await flush();
    button("Leave without saving").click(); await flush();
    expect(unload(), "still prevented after leaving").toBe(false);

    const m = await load();
    stubApi([PROJECT]);
    await m.page.renderProjectPage(HOST, "acme");
    type("name", "Acme 3");
    expect(unload(), "control").toBe(true);
    $("save").click(); await flush();
    expect(unload(), "still prevented after saving").toBe(false);
  });
});

describe("the dialog element", () => {
  it("is made once and reused", async () => {
    await editPage();
    type("name", "x");
    $("nav-i").click(); await flush();
    const first = dialog();
    button("Keep editing").click(); await flush();
    $("nav-s").click(); await flush();
    expect(dialog()).toBe(first);
    expect(document.querySelectorAll("dialog").length).toBe(1);
  });
});

describe("signing out", () => {
  const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  async function withSignOut() {
    const m = await load();
    stubApi([PROJECT]);
    const signOut = vi.fn();
    await m.page.renderProjectPage({ ...(HOST as object), signOut } as never, "acme");
    return signOut;
  }

  it("a clean page signs out at once, with no dialog", async () => {
    const signOut = await withSignOut();
    $("nav-out").click();
    expect(signOut, "synchronous: nothing awaited before it").toHaveBeenCalledTimes(1);
    expect(isOpen()).toBe(false);
  });

  it("a dirty page asks first; Keep editing does not sign out", async () => {
    const signOut = await withSignOut();
    type("name", "Acme 2");
    $("nav-out").click(); await flush();
    expect(isOpen(), "control: dirty sign out did not ask").toBe(true);
    expect(signOut).not.toHaveBeenCalled();
    button("Keep editing").click(); await flush();
    expect(signOut).not.toHaveBeenCalled();
    expect($("name").value).toBe("Acme 2");
    expect(document.activeElement).toBe($("nav-out"));
  });

  it("Leave signs out, with no beforeunload prompt left to fire", async () => {
    const signOut = await withSignOut();
    type("name", "Acme 2");
    expect(unload(), "control: dirty page prevents unload").toBe(true);
    let promptedAtSignOut: boolean | null = null;
    signOut.mockImplementation(() => { promptedAtSignOut = unload(); });
    $("nav-out").click(); await flush();
    button("Leave without saving").click(); await flush();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(promptedAtSignOut, "a prompt would fire as the page reloads").toBe(false);
  });
});

// An edit typed while Save was out makes the saved page dirty, so leaving asks. Keep editing must
// leave Save working, or the later edit could never be saved.
describe("an edit made while Save was out", () => {
  it("leaves Save working after Keep editing", async () => {
    await load().then(async (m) => {
      let answer!: (r: Response) => void;
      stubApi([PROJECT]);
      await m.page.renderProjectPage(HOST, "acme");
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) =>
        (init?.method === "PUT" ? new Promise<Response>((r) => { answer = r; }) : realFetch(url as string, init))));
      type("name", "Acme 2");
      $<HTMLButtonElement>("save").click(); await flush();
      type("name", "Acme 3");
      answer(new Response("{}", { status: 200 })); await flush();
      expect(isOpen(), "control: the later edit didn't make the page dirty").toBe(true);
      button("Keep editing").click(); await flush();
      expect(title()).toBe("Acme");
      expect($<HTMLButtonElement>("save").disabled, "Save is stuck disabled").toBe(false);
    });
  });
});

// Saving lands on Projects, which has to say it saved.
describe("after Save changes", () => {
  it("Projects says the project was saved", async () => {
    await editPage();
    type("name", "Acme 2");
    $<HTMLButtonElement>("save").click();
    await flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(title()).toBe("Projects");
    expect(document.getElementById("list-msg")?.textContent).toBe("Saved Acme 2.");
  });
});
