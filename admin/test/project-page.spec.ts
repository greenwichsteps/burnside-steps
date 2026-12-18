import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * The project page: one settings page in sections (explanation left, controls right). Create and
 * edit share it; on create the Install section is absent, and the first save lands on the page
 * for the new project with Install first, once the project has an id the snippet can carry. The
 * save payload itself is pinned in panel-editor.spec.ts.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
 */

type Reply = { status?: number; body?: unknown } | (() => Promise<Response>);
type Call = { url: string; method: string; body?: string };

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../project-page");
}

/** Routes `METHOD path` (first key whose path is in the URL); GET /projects serves `projects`. */
function stubApi(projects: object[], routes: Record<string, Reply> = {}) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u, method, body: init?.body ? String(init.body) : undefined });
    const hit = Object.entries(routes).find(([k]) => {
      const [m, path] = k.split(" ");
      return m === method && u.includes(path!);
    });
    if (hit) {
      const r = hit[1];
      if (typeof r === "function") return r();
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
    }
    if (u.includes("/entitlements")) return new Response(JSON.stringify({ maxProjects: 3 }), { status: 200 });
    if (u.includes("/projects")) return new Response(JSON.stringify({ projects }), { status: 200 });
    return new Response("{}", { status: 200 });
  }));
  return calls;
}

const HOST = {
  apiBase: "/admin/api",
  tabs: [],
  signOut: () => {},
  buildSnippet: (p: string) => `<script data-project="${p}"></script>`,
} as never;

const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "github", owner: "acme", repo: "web" } };
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const headings = (root: ParentNode = document) => [...root.querySelectorAll(".ds-settings__section h2")].map((h) => h.textContent);
const originRows = () => [...document.querySelectorAll<HTMLElement>("#origins > .ds-field")];
const click = async (id: string) => { await ($<HTMLButtonElement>(id).onclick as (() => Promise<void>) | null)?.(); };

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the project page", () => {
  it("lays the sections out in order", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect(headings()).toEqual(["Project", "Install", "Site addresses", "Where feedback goes", "Who sees the widget", "Tags", "Widget color", "Badge", "Delete project"]);

    await renderProjectPage(HOST, null);
    // No Install on create: the snippet needs an id, and the consent box is in Who sees the widget.
    expect(headings()).toEqual(["Project", "Site addresses", "Where feedback goes", "Who sees the widget", "Tags", "Widget color", "Badge"]);
  });

  it("shows the last-feedback pill beside the title on edit and none on create", async () => {
    stubApi([{ ...PROJECT, lastFeedbackAt: Date.UTC(2026, 0, 5, 12) }]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    const head = document.querySelector<HTMLElement>(".ds-pagehead")!;
    const pill = head.querySelector<HTMLElement>(".ds-badge");
    expect(pill?.textContent).toBe("Last feedback on Jan 5, 2026");
    expect(pill?.classList.contains("ds-badge--success")).toBe(true);

    await renderProjectPage(HOST, null);
    expect(document.querySelector(".ds-pagehead")?.textContent, "control: the create page did not render").toContain("New project");
    expect(document.querySelector(".ds-pagehead .ds-badge")).toBeNull();
  });

  it("explains every choice of who sees the button", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    const texts = ["on", "query", "manual", "key"].map((m) => {
      const ids = $(`mode-${m}`).getAttribute("aria-describedby") ?? "";
      expect(ids, `#mode-${m} is described by nothing`).not.toBe("");
      return ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join(" ").trim();
    });
    for (const t of texts) expect(t, "a choice's description resolves to no text").not.toBe("");
    expect(new Set(texts).size, `two choices share a description: ${JSON.stringify(texts)}`).toBe(4);
  });

  it("shows access key fields only for the access key choice", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect($("mode-on").checked, "control: the project is in mode on").toBe(true);
    expect($("accessSection").style.display).toBe("none");
    $("mode-key").click();
    expect($("accessSection").style.display).toBe("");
  });

  it("adds, removes and renumbers site addresses", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage, readOrigins } = await mountApp();
    await renderProjectPage(HOST, null);
    expect(originRows()).toHaveLength(1);
    $("origin-0").value = "https://one.test";
    $("add-origin").click();
    expect(originRows()).toHaveLength(2);
    $("origin-1").value = "https://two.test";
    originRows()[0]!.querySelector<HTMLButtonElement>(".origin-del")!.click();
    const rows = originRows();
    expect(rows).toHaveLength(1);
    const input = rows[0]!.querySelector<HTMLInputElement>("input")!;
    expect(input.id).toBe("origin-0");
    expect(input.getAttribute("aria-label")).toBe("Site address 1");
    expect(rows[0]!.querySelector(".origin-del")!.getAttribute("aria-label")).toBe("Remove site address 1");
    expect(input.value).toBe("https://two.test");
    expect(readOrigins($("origins"))).toEqual(["https://two.test"]);
  });

  it("never leaves zero rows", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect($("origin-0").value, "control: the stored address was prefilled").toBe("https://acme.test");
    originRows()[0]!.querySelector<HTMLButtonElement>(".origin-del")!.click();
    expect(originRows()).toHaveLength(1);
    expect($("origin-0").value).toBe("");
  });

  it("stops at fifty addresses", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    for (let i = 1; i < 49; i++) $("add-origin").click();
    expect(originRows()).toHaveLength(49);
    expect($<HTMLButtonElement>("add-origin").disabled, "disabled before the fiftieth row").toBe(false);
    $("add-origin").click();
    expect(originRows()).toHaveLength(50);
    expect($<HTMLButtonElement>("add-origin").disabled).toBe(true);
    originRows()[0]!.querySelector<HTMLButtonElement>(".origin-del")!.click();
    expect($<HTMLButtonElement>("add-origin").disabled, "a removal under the cap leaves Add disabled").toBe(false);
  });

  it("derives the id from the name until the id is typed in", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    const name = $("name");
    const id = $("id");
    name.value = "My Site";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(id.value).toBe("my-site");
    id.value = "custom";
    id.dispatchEvent(new Event("input", { bubbles: true }));
    name.value = "Something Else";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(id.value).toBe("custom");
  });

  // A second Save while the first is in flight would send a second POST, which can hit the
  // cap gate and report a failure for a project that was in fact created.
  it("sends one request for a double Save", async () => {
    let answer!: (r: Response) => void;
    const calls = stubApi([], { "POST /projects": () => new Promise<Response>((r) => { answer = r; }) });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    $("name").value = "Acme";
    $("id").value = "acme";
    $("save").click();
    $("save").click();
    await flush();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect($<HTMLButtonElement>("save").disabled, "Save stays live while its request is in flight").toBe(true);
    answer(new Response("{}", { status: 500 }));
    await flush();
    expect($<HTMLButtonElement>("save").disabled, "Save was left disabled after a failure").toBe(false);
    expect(document.activeElement?.id).toBe("save");
    expect($("msg").querySelector(".ds-message--danger"), "the failure was not said").toBeTruthy();
  });

  it("puts focus in the new row after Add, and in the row that took the place of a removed one", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    await click("add-origin");
    expect(document.activeElement?.id, "Add left focus elsewhere").toBe("origin-1");
    await click("add-origin");
    $("origin-1").value = "middle";
    $("origin-2").value = "last";
    originRows()[1]!.querySelector<HTMLButtonElement>(".origin-del")!.click();
    expect(document.activeElement?.id).toBe("origin-1");
    expect($("origin-1").value, "focus is on the row that moved up").toBe("last");
    originRows()[1]!.querySelector<HTMLButtonElement>(".origin-del")!.click();
    expect(document.activeElement?.id, "removing the last row put focus nowhere").toBe("origin-0");
  });

  it("shows only the chosen tracker's fields", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    const shown = () => ["linear", "github", "gitlab"].filter((k) => $(`dest-${k}`).style.display !== "none");
    expect(shown()).toEqual(["github"]);
    $("destKind-gitlab").click();
    expect(shown()).toEqual(["gitlab"]);
    $("destKind-linear").click();
    expect(shown()).toEqual(["linear"]);
  });

  // `.ds-check` is inline-flex, and a stack's margin does nothing to an inline box: inline, the
  // three tracker choices would run together on one line.
  // Each choice is a block of its own, as the "who sees the button" choices are.
  it("puts each radio choice on its own line in its stack", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    const radios = [...document.querySelectorAll('input[type="radio"]')];
    expect(radios.length, "control: no radios rendered").toBeGreaterThanOrEqual(7);
    // The tracker choice is tiles in a grid; every other radio is a .ds-check.
    const tiles = radios.filter((r) => r.closest(".ds-choice"));
    expect(tiles.map((r) => (r as HTMLInputElement).value), "the tracker choice is not three tiles").toEqual(["linear", "github", "gitlab"]);
    for (const r of tiles) expect(r.closest(".ds-choice")!.parentElement!.classList.contains("ds-choices")).toBe(true);
    const checks = radios.filter((r) => !r.closest(".ds-choice"));
    expect(checks.every((r) => r.closest(".ds-check")), "a radio that is neither a tile nor a .ds-check").toBe(true);
    const bare = checks.map((r) => r.closest(".ds-check")!).filter((label) => label.parentElement!.classList.contains("ds-stack")).map((l) => l.textContent!.trim());
    expect(bare, "choices laid out inline, straight in a stack").toEqual([]);
  });

  it("lands on the list's title after saving an existing project", async () => {
    stubApi([PROJECT], { "PUT /projects": { body: {} } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    await click("save");
    expect(document.querySelector('ul.ds-list[aria-label="Projects"]'), "the list did not render").toBeTruthy();
    expect($("page-title").textContent).toBe("Projects");
    expect(document.activeElement?.id).toBe("page-title");
  });

  it("sends the consent setting with Create, before any snippet exists", async () => {
    const calls = stubApi([], { "POST /projects": { body: {} } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    const box = $("requireConsent");
    expect(box, "no way to ask for consent before the first save").toBeTruthy();
    expect(document.getElementById(box.getAttribute("aria-describedby")!)!.textContent, "the help promises a snippet that is not on the page")
      .not.toMatch(/snippet below/);
    $("name").value = "Acme";
    $("id").value = "acme";
    box.checked = true;
    await click("save");
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(post!.body!)).toMatchObject({ id: "acme", requireConsent: true });
  });

  // The relay refuses a create whose id is taken, rather than overwrite that project.
  it("marks the Id field when the id is taken, and stays on the form", async () => {
    stubApi([], { "POST /projects": { status: 409, body: { error: "project id taken" } } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    $("name").value = "Acme";
    $("id").value = "acme";
    await click("save");
    expect($("id").getAttribute("aria-invalid"), "the Id field isn't marked").toBe("true");
    expect(document.getElementById("app")!.textContent).toMatch(/Another project already uses this id/);
    expect($("save").textContent, "it left the create form").toBe("Create project");
  });

  // The relay's project list is built from an eventually consistent KV list, so the GET after a
  // create can miss the project it just made. The page must show what was saved, not a blank form.
  it("shows what was saved when the list does not have the new project yet", async () => {
    stubApi([], { "POST /projects": { body: {} } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    $("name").value = "Acme";
    $("id").value = "acme";
    $("origin-0").value = "https://acme.test";
    $("destKind-github").click();
    $("ghRepo").value = "acme/web";
    await click("save");
    expect($("page-title").textContent).toBe("Acme");
    expect($("name").value).toBe("Acme");
    expect($("origin-0").value).toBe("https://acme.test");
    expect($("destKind-github").checked).toBe(true);
    expect($("ghRepo").value).toBe("acme/web");
    // The page has no token field to type one into; a key goes through the connect form.
    expect($("ghToken"), "the page has a token field").toBeNull();
  });

  // The live region must exist, empty, before its text arrives, or a screen reader may not announce
  // it; and the title takes focus first, so the message is not read over by the focus move.
  it("says the project was created after the page and its title are in place", async () => {
    const created = { id: "acme", name: "Acme", origins: ["https://acme.test"], destination: { kind: "linear", teamId: "T" } };
    stubApi([created], { "POST /projects": { body: {} } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    $("name").value = "Acme";
    $("id").value = "acme";
    const seen: (string | null)[] = [];
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, o?: FocusOptions) {
      if (this.id === "page-title") seen.push(document.getElementById("created-msg")?.textContent ?? null);
      return focus.call(this, o);
    });
    await click("save");
    vi.restoreAllMocks();
    expect(seen, "the title of the created page was never focused").toEqual([""]);
    expect($("created-msg").textContent).toBe("Project created. Add the snippet below to your site.");
  });

  it("shows the snippet first, after the first save", async () => {
    const created = { id: "acme", name: "Acme", origins: ["https://acme.test"], destination: { kind: "linear", teamId: "T" } };
    stubApi([created], { "POST /projects": { body: {} } });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    expect($("installSnippet"), "control: a new project shows no snippet before it is saved").toBeNull();
    $("name").value = "Acme";
    $("id").value = "acme";
    $("origin-0").value = "https://acme.test";
    await click("save");
    expect($("installSnippet")).toBeTruthy();
    expect($("installSnippet").textContent).toContain('data-project="acme"');
    const first = document.querySelector(".ds-settings")!;
    const top = first.querySelector(".ds-settings__section h2");
    expect(top?.textContent).toBe("Install");
    expect($("created-msg").querySelector(".ds-message--success")?.textContent).toBe("Project created. Add the snippet below to your site.");
    expect($("msg").textContent, "the savebar's region keeps Save results, not the created message").toBe("");
    expect(
      $("created-msg").compareDocumentPosition($("sec-install-title")) & Node.DOCUMENT_POSITION_FOLLOWING,
      "the created message must precede the Install section it points at",
    ).toBeTruthy();
    expect(document.activeElement?.id).toBe("page-title");
  });


  // A row is checked once it has been left, then on every keystroke; Save checks them all.
  describe("checking before Save", () => {
    const fire = (el: HTMLElement, type: string) => el.dispatchEvent(new Event(type, { bubbles: type === "input" }));
    const sent = (calls: Call[]) => calls.filter((c) => c.method === "POST" || c.method === "PUT");

    it("marks a bad address after the field is left, and clears it on the next keystroke", async () => {
      stubApi([]);
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, null);
      const o = $("origin-0");
      o.value = "acme.test";
      fire(o, "input");
      expect(o.hasAttribute("aria-invalid"), "marked before the field was ever left").toBe(false);
      fire(o, "blur");
      fire(o, "input");
      expect(o.getAttribute("aria-invalid")).toBe("true");
      const hint = document.getElementById(o.getAttribute("aria-describedby")!.split(" ").pop()!)!;
      expect(hint.textContent).toBe("Start each site address with https:// and leave off anything after the domain and port, like https://example.com.");
      o.value = "https://acme.test";
      fire(o, "input");
      expect(o.hasAttribute("aria-invalid"), "still marked after a valid value").toBe(false);
    });

    it("marks the row that is bad, not the first, and puts the hint under its input", async () => {
      stubApi([{ ...PROJECT, origins: ["https://acme.test", "https://two.test"] }]);
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, "acme");
      $("origin-1").value = "two.test";
      await click("save");
      expect($("origin-1").getAttribute("aria-invalid")).toBe("true");
      expect($("origin-0").hasAttribute("aria-invalid"), "the first row was marked for the second row's fault").toBe(false);
      expect(document.activeElement?.id).toBe("origin-1");
      const row = originRows()[1]!;
      const hint = row.querySelector("[data-field-hint]")!;
      expect(hint.parentElement, "the hint sits inside the row").toBe(row);
      expect(hint.textContent).toContain("Start each site address with https://");
    });

    it("renumbering keeps an error on the row it belongs to", async () => {
      stubApi([{ ...PROJECT, origins: ["https://a.test", "https://b.test", "https://c.test"] }]);
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, "acme");
      $("origin-2").value = "c.test";
      await click("save");
      originRows()[0]!.querySelector<HTMLElement>(".origin-del")!.click();
      expect($("origin-1").getAttribute("aria-invalid")).toBe("true");
      expect($("origin-0").hasAttribute("aria-invalid")).toBe(false);
    });

    it("does not send a project with a bad address", async () => {
      const calls = stubApi([]);
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, null);
      $("name").value = "Acme";
      $("id").value = "acme";
      $("origin-0").value = "https://acme.test/";
      await click("save");
      expect(sent(calls)).toEqual([]);
      expect(document.activeElement?.id).toBe("origin-0");
      expect($("msg").textContent).toBe("");
      expect($("origin-0").getAttribute("aria-invalid")).toBe("true");
    });

    it("does not send a bad id", async () => {
      const calls = stubApi([]);
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, null);
      $("name").value = "Acme";
      $("id").value = "Bad Id";
      await click("save");
      expect(sent(calls)).toEqual([]);
      expect(document.activeElement?.id).toBe("id");
      expect(document.getElementById("id-hint")!.textContent).toBe("A project id can use lowercase letters, numbers, and hyphens, up to forty characters.");
      expect($("msg").textContent).toBe("");
    });

    it("marks every bad field and focuses the first in page order", async () => {
      const calls = stubApi([]);
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, null);
      $("name").value = "Acme";
      $("id").value = "Bad Id";
      $("origin-0").value = "acme.test";
      await click("add-origin");
      $("origin-1").value = "ftp://acme.test";
      await click("save");
      expect(sent(calls)).toEqual([]);
      expect(document.activeElement?.id, "focus went past the id").toBe("id");
      for (const f of ["id", "origin-0", "origin-1"]) expect($(f).getAttribute("aria-invalid"), `${f} was not marked`).toBe("true");
    });

    it("sends a valid project, so the checks are not a wall", async () => {
      const calls = stubApi([], { "POST /projects": { body: {} } });
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, null);
      $("name").value = "Acme";
      $("id").value = "acme";
      $("origin-0").value = "https://acme.test";
      await click("save");
      expect(sent(calls).length).toBe(1);
    });

    it("puts a server error on its field", async () => {
      stubApi([], { "POST /projects": { status: 400, body: { error: "teamId required" } } });
      const { renderProjectPage } = await mountApp();
      await renderProjectPage(HOST, null);
      $("name").value = "Acme";
      $("id").value = "acme";
      await click("save");
      expect(document.activeElement?.id).toBe("teamId");
      expect($("teamId").closest(".ds-field")!.hasAttribute("data-invalid")).toBe(true);
      expect($("msg").textContent).toBe("");
    });
  });

  it("renders a hostile name as text", async () => {
    const name = `<img src=x onerror=alert(1)>`;
    stubApi([{ ...PROJECT, name }]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect(document.querySelector("img[src=x]")).toBeNull();
    expect($("page-title").textContent).toBe(name);
    expect(document.querySelector('nav[aria-label="Breadcrumb"] li[aria-current="page"]')!.textContent).toBe(name);
  });

  // A project saved with the Linear pair at the top level and no destination.
  it("prefills a project saved with a top-level Linear team and no destination", async () => {
    stubApi([{ id: "old", origins: ["https://old.test"], teamId: "T1", linearProjectId: "P1" }]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "old");
    expect($("destKind-linear").checked).toBe(true);
    expect($("teamId").value).toBe("T1");
    expect($("linearProjectId").value).toBe("P1");
  });

  it("breadcrumb returns to the list", async () => {
    stubApi([PROJECT]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect($("page-title").textContent, "control: the project page is showing").toBe("Acme");
    await click("crumb-projects");
    expect(document.querySelector('ul.ds-list[aria-label="Projects"]'), "the list did not render").toBeTruthy();
    expect($("page-title").textContent).toBe("Projects");
    expect(document.activeElement?.id).toBe("page-title");
  });
});

// Each added tag row is numbered by position, and removing a row keeps focus off <body>.
describe("tag rows", () => {
  it("are numbered by position after adds and removes, and removing one moves focus to its neighbor", async () => {
    stubApi([{ ...PROJECT, id: "tagged", tags: [{ id: "bug", name: "Bug" }] }]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "tagged");
    const names = () => [...document.querySelectorAll("#tags .tag-name")].map((e) => e.getAttribute("aria-label"));
    const startCount = names().length;
    await click("add-tag");
    await click("add-tag");
    expect(names()).toEqual(Array.from({ length: startCount + 2 }, (_, i) => `Tag ${i + 1} name`));
    expect(document.activeElement, "a new row doesn't take focus").toBe(document.querySelector("#tags .tag-row:last-child .tag-name"));
    const rows = [...document.querySelectorAll<HTMLElement>("#tags .tag-row")];
    const first = rows[0]!.querySelector<HTMLElement>(".tag-del")!;
    const second = rows[1]!.querySelector<HTMLElement>(".tag-name")!;
    first.focus();
    first.click();
    expect(document.activeElement, "focus fell to the page").toBe(second);
    expect(names()).toEqual(Array.from({ length: startCount + 1 }, (_, i) => `Tag ${i + 1} name`));
  });
});

// One remove control for both lists, a label row over the tags, and defaults you can tell apart.
describe("tag rows, like site address rows", () => {
  it("say Remove in an outlined button, under a Tag and Color label row", async () => {
    stubApi([{ ...PROJECT, id: "tagged", tags: [{ id: "bug", name: "Bug" }] }]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "tagged");
    const del = document.querySelector<HTMLElement>("#tags .tag-row .tag-del")!;
    const originDel = document.querySelector<HTMLElement>(".origin-del")!;
    expect(del.textContent).toBe("Remove");
    expect(del.className, "the two lists' Remove buttons differ").toBe(originDel.className.replace("origin-del", "tag-del"));
    const head = document.querySelector("#tags > .tag-head")!;
    expect([...head.querySelectorAll(".ds-label")].map((l) => l.textContent)).toEqual(["Tag", "Color"]);
    expect(head.getAttribute("aria-hidden"), "the rows' own names are what's read out").toBe("true");
    expect(head.nextElementSibling?.classList.contains("tag-row")).toBe(true);
  });

  it("a new project's three default tags have three different colors", async () => {
    stubApi([]);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, null);
    const colors = [...document.querySelectorAll<HTMLInputElement>("#tags .tag-color")].map((c) => c.value);
    expect(colors).toHaveLength(3);
    expect(new Set(colors).size).toBe(3);
    expect(colors, "a gray that reads as disabled").not.toContain("#888888");
  });
});
