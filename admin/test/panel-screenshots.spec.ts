import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The screen an operator answers a data-subject request from.
//
// An API is not an answer: without somewhere to search from, an operator asked to erase one
// person's screenshot has no way to find it.

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

function stubApi(routes: Record<string, unknown>, status: Record<string, number> = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: key ? (status[key] ?? 200) : 200 });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, upgradeHint: "go Pro on the Billing screen", buildSnippet: () => "" };
const SHOT = (over: Record<string, unknown> = {}) => ({
  handle: "11111111-2222-3333-4444-555555555555", size: 40960,
  meta: { tenantId: "t1", projectId: "acme", submissionId: "SUB-7", submittedAt: 1_756_000_000_000 },
  ...over,
});

describe("renderScreenshots", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("shows which report and project each screenshot belongs to", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const html = document.body.innerHTML;
    // Without these an operator cannot tell one screenshot from another, and the screen is a list
    // of opaque uuids rather than a way to find one person's data.
    expect(html).toContain("SUB-7");
    expect(html).toContain("acme");
  });

  it("passes a report id to the server rather than filtering what it already fetched", async () => {
    const calls = stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    (document.getElementById("shot-submission") as HTMLInputElement).value = "SUB-7";
    document.getElementById("shot-search")!.dispatchEvent(new Event("click"));
    await vi.waitFor(() => {
      const q = calls.map((c) => c.url).filter((u) => u.includes("/shots"));
      expect(q.at(-1), "the filter never reached the server").toContain("submission=SUB-7");
    });
  });

  it("passes a project filter to the server", async () => {
    const calls = stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [{ id: "acme", name: "Acme" }] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    (document.getElementById("shot-project") as HTMLSelectElement).value = "acme";
    document.getElementById("shot-search")!.dispatchEvent(new Event("click"));
    await vi.waitFor(() => {
      expect(calls.map((c) => c.url).filter((u) => u.includes("/shots")).at(-1)).toContain("project=acme");
    });
  });

  // A partial answer that looks complete is the failure that matters here: an operator who
  // believes they have seen everything reports back that there is nothing left.
  it("says when it is not showing everything", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: true }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const text = document.body.textContent ?? "";
    expect(text.toLowerCase()).toMatch(/not showing|more than|narrow/);
  });

  it("does not claim truncation when it is showing everything", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    expect((document.body.textContent ?? "").toLowerCase()).not.toMatch(/not showing|narrow/);
  });

  // A stored screenshot may carry no metadata. Rendering a blank project cell would read
  // as "this belongs to no project"; it actually means we cannot say whose it is, and an operator
  // deciding whether to delete it needs that difference.
  it("marks an unattributable screenshot as unattributable", async () => {
    stubApi({ "/shots": { shots: [{ handle: "abc", size: 10 }], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    // Both missing. One missing alone is "names whichever of project and report is missing" below.
    const row = (document.body.textContent ?? "").toLowerCase();
    // Said plainly, at the row's own weight; with both missing, in one phrase.
    expect(row, "the project and report are blank rather than declared not recorded").toContain("project and report not recorded");
    expect(document.querySelector(".app-shotrow em, .app-shotrow strong"), "louder than a real project's name").toBeNull();
  });

  // The tab renders in every screen's shell, so an unwired one looks identical to a working one
  // until it is clicked. Reached from Projects, which is where a person actually starts.
  it("is reachable from the nav", async () => {
    stubApi({ "/projects": { projects: [] }, "/entitlements": {}, "/shots": { shots: [SHOT()], truncated: false } });
    const { renderPanel } = await mountApp();
    await renderPanel(HOST);
    document.getElementById("nav-s")!.dispatchEvent(new Event("click"));
    await vi.waitFor(() => {
      expect(document.getElementById("shot-search"), "clicking Screenshots did nothing").toBeTruthy();
    });
  });

  it("asks before deleting, and does not delete on the first click", async () => {
    const calls = stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    document.getElementById("shotdel_0_")!.dispatchEvent(new Event("click"));
    expect(calls.some((c) => c.init?.method === "DELETE"), "the first click deleted it").toBe(false);
    expect((document.body.textContent ?? "").toLowerCase()).toMatch(/can't be undone/);
  });

  it("deletes on the second click", async () => {
    const calls = stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const id = "shotdel_0_";
    document.getElementById(id)!.dispatchEvent(new Event("click"));
    document.getElementById(`${id}-confirm`)!.dispatchEvent(new Event("click"));
    await vi.waitFor(() => {
      const del = calls.find((c) => c.init?.method === "DELETE");
      expect(del, "the confirmed delete never reached the server").toBeTruthy();
      expect(del!.url).toContain("/shots/11111111-2222-3333-4444-555555555555");
    });
  });

  it("explains a relay that stores no screenshots instead of showing the server's token", async () => {
    stubApi({ "/shots": { error: "no screenshot storage configured" }, "/projects": { projects: [] } }, { "/shots": 404 });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const text = document.body.textContent ?? "";
    expect(text, "the raw wire token reached the screen").not.toContain("no screenshot storage configured");
    expect(text).toContain("Feedback still arrives without images");
  });

  it("says the list is empty rather than rendering nothing", async () => {
    stubApi({ "/shots": { shots: [], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    expect((document.body.textContent ?? "").toLowerCase()).toMatch(/no screenshots/);
  });

  it("rows are list items with their own Delete", async () => {
    stubApi({ "/shots": { shots: [SHOT(), SHOT({ handle: "second-one", meta: { projectId: "beta", submissionId: "SUB-8" } })], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const list = document.querySelector("ul.ds-list[aria-label='Screenshots']")!;
    expect(list, "no Screenshots list").toBeTruthy();
    const rows = [...list.querySelectorAll(":scope > li.ds-list__row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("SUB-7");
    expect(rows[1]!.textContent).toContain("SUB-8");
    // Each row owns exactly one Delete, and it is that row's.
    for (const r of rows) expect(r.querySelectorAll("button").length).toBe(1);
    expect(rows[0]!.querySelector("button")!.textContent).toBe("Delete");
    expect(rows[1]!.querySelector("button")!.id).toBe("shotdel_1_");
  });

  it("no input uses a placeholder as its only description", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const field = document.getElementById("shot-submission")!;
    expect(field.hasAttribute("placeholder"), "the hint lives in a placeholder").toBe(false);
    const help = field.closest(".ds-field")!.querySelector(".ds-help")!;
    expect(help.textContent).toBe("Shown at the end of each issue Burnside Steps files.");
    expect(field.getAttribute("aria-describedby")).toBe(help.id);
    expect(help.id).toBeTruthy();
  });

  // Handles are [A-Za-z0-9_-]{1,64}. Under a scheme built from the handle (`del-${h}`), handle `a`
  // and handle `a-confirm` collide: `del-a-confirm` is both row 2's Delete and row 1's confirm button.
  it("a handle that spells another row's confirm id deletes only its own row", async () => {
    const calls = stubApi({ "/shots": { shots: [SHOT({ handle: "a" }), SHOT({ handle: "a-confirm" })], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const rows = document.querySelectorAll(".ds-list__row");
    expect(rows).toHaveLength(2);
    // Open the first row's confirmation, which adds its confirm button next to the second row's Delete.
    rows[0]!.querySelector("button")!.dispatchEvent(new Event("click"));
    const ids = [...document.querySelectorAll("button")].map((b) => b.id);
    expect(ids.length, "precondition: the confirmation opened").toBeGreaterThan(2);
    expect(new Set(ids).size, "two buttons share an id").toBe(ids.length);
    rows[0]!.querySelector<HTMLElement>("button.ds-btn--danger")!.dispatchEvent(new Event("click"));
    await vi.waitFor(() => {
      const del = calls.filter((c) => c.init?.method === "DELETE");
      expect(del).toHaveLength(1);
      expect(del[0]!.url).toMatch(/\/shots\/a$/);
    });
  });

  it("after a delete the list re-renders and focus is on the page title, not body", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    document.getElementById("shotdel_0_")!.dispatchEvent(new Event("click"));
    const go = document.getElementById("shotdel_0_-confirm")!;
    go.focus();
    expect(document.activeElement, "precondition: focus starts on the control that will be destroyed").toBe(go);
    go.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("page-title"));
  });

  it("a storage 404 and a server error are messages, not empty states", async () => {
    stubApi({ "/shots": { error: "no screenshot storage configured" }, "/projects": { projects: [] } }, { "/shots": 404 });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    expect(document.querySelector("#ds-panel .ds-message:not(.ds-message--danger)")!.textContent).toContain("Feedback still arrives without images");
    stubApi({ "/shots": { error: "boom" }, "/projects": { projects: [] } }, { "/shots": 500 });
    await renderScreenshots(HOST);
    expect(document.querySelector("#ds-panel .ds-message--danger"), "a 500 is not marked as a problem").toBeTruthy();
  });

  it("the cap note is a neutral message and the empty state uses a note, not a help", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: true }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const cap = [...document.querySelectorAll("#ds-panel .ds-message")].find((m) => /isn.t showing/.test(m.textContent!))!;
    expect(cap).toBeTruthy();
    expect(cap.classList.contains("ds-message--danger")).toBe(false);
    stubApi({ "/shots": { shots: [], truncated: false }, "/projects": { projects: [] } });
    await renderScreenshots(HOST);
    const empty = document.querySelector("#ds-panel .ds-empty")!;
    expect(empty.querySelector(".ds-note")).toBeTruthy();
    expect(empty.querySelector(".ds-help")).toBeNull();
  });

  // axe's p-as-heading flags a <p> styled as a title. The page title is the h1 and this
  // screen has no other heading, so the empty state's title is an h2 and the outline stays valid.
  it("the empty state's title is an h2 under the page's h1, keeping its class", async () => {
    stubApi({ "/shots": { shots: [], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const title = document.querySelector("#ds-panel .ds-empty .ds-empty__title")!;
    expect(title, "control: the empty state rendered").toBeTruthy();
    expect(title.tagName).toBe("H2");
    expect(title.textContent).toBe("No screenshots yet");
    expect([...document.querySelectorAll("#ds-panel h1, #ds-panel h2, #ds-panel h3")].map((h) => h.tagName)).toEqual(["H1", "H2"]);
  });

  // Search re-renders the whole shell, so focus on the control that was pressed is destroyed.
  it("Search by click puts focus on the rebuilt Search button, not body", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const before = document.getElementById("shot-search")!;
    before.focus();
    expect(document.activeElement, "precondition: focus starts on Search").toBe(before);
    before.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(document.getElementById("shot-search")).not.toBe(before));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("shot-search"));
  });

  it("Search by Enter puts focus on the rebuilt report id field, not body", async () => {
    stubApi({ "/shots": { shots: [SHOT()], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const before = document.getElementById("shot-submission")!;
    before.focus();
    expect(document.activeElement, "precondition: focus starts on the field").toBe(before);
    before.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(document.getElementById("shot-submission")).not.toBe(before));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("shot-submission"));
  });

  it("names whichever of project and report is missing", async () => {
    stubApi({ "/shots": { shots: [SHOT({ meta: { tenantId: "t1", projectId: "acme", submittedAt: 1 } }), SHOT({ handle: "h2", meta: { tenantId: "t1", submissionId: "SUB-9", submittedAt: 1 } })], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    const rows = [...document.querySelectorAll(".app-shotrow p:first-child")].map((p) => p.textContent);
    expect(rows).toEqual(["acme · report not recorded", "Project not recorded · report SUB-9"]);
  });

  it("with nothing stored and nothing searched for, shows no search form", async () => {
    stubApi({ "/shots": { shots: [], truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
    expect(document.getElementById("shot-search")).toBeNull();
    expect(document.querySelector(".ds-empty__title")!.textContent).toBe("No screenshots yet");
  });
});

// The caption explains a row on screen, so it is said only when a listed screenshot is missing its
// project or report.
describe("the note about screenshots without a project or report", () => {
  const NOTE = "Some screenshots don't show their project or report.";
  const noted = () => [...document.querySelectorAll(".ds-note")].some((p) => p.textContent === NOTE);
  const listed = () => document.querySelectorAll('[aria-label="Screenshots"] > .ds-list__row').length;
  const render = async (shots: unknown[]) => {
    stubApi({ "/shots": { shots, truncated: false }, "/projects": { projects: [] } });
    const { renderScreenshots } = await mountApp();
    await renderScreenshots(HOST);
  };

  it.each([
    ["its report", { projectId: "acme", submittedAt: 1 }],
    ["its project", { submissionId: "SUB-9", submittedAt: 1 }],
    ["both", undefined],
  ])("is shown when one listed screenshot is missing %s", async (_what, meta) => {
    await render([SHOT(), SHOT({ handle: "h2", meta })]);
    expect(listed(), "control: both screenshots are listed").toBe(2);
    expect(noted(), "a row is missing its project or report and nothing says why").toBe(true);
  });

  it("is not shown when every listed screenshot has both", async () => {
    await render([SHOT(), SHOT({ handle: "h2" })]);
    expect(listed(), "control: both screenshots are listed").toBe(2);
    expect(noted(), "the note hedges a list where every row is complete").toBe(false);
  });
});
