import { describe, it, expect, vi, afterEach } from "vitest";

// A delete that fires on the FIRST click, discards the response and re-renders makes a 403 and a
// success look identical, and says nothing of what is lost: the origins, the destination, the
// tags, the access key, and every site carrying that data-project.

/** Answers 200 to everything, except `refuse.status` to a request made with `refuse.method`. */
function stubApi(routes: Record<string, unknown>, refuse?: { method: string; status: number }) {
  const calls: Array<{ url: string; method?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method });
    const key = Object.keys(routes).find((k) => u.includes(k));
    const status = refuse && init?.method === refuse.method ? refuse.status : 200;
    return new Response(JSON.stringify(key ? routes[key] : {}), { status });
  }));
  return calls;
}

const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", teamId: "t", destination: { kind: "github", owner: "acme", repo: "web" } };
const SELF_HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (p: string) => `<script data-project="${p}"></script>` };

const deletes = (calls: Array<{ method?: string }>) => calls.filter((c) => c.method === "DELETE").length;
const click = (id: string) => (document.getElementById(id) as HTMLButtonElement | null)?.click();

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

// On the project page's danger section.
// Covers: no delete on the first click, the consequence is said, a way back, the second click
// deletes once, and a refusal is said.
const openPage = async () => {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../project-page");
};

describe("deleting a project", () => {
  const open = async (refuse?: { method: string; status: number }) => {
    const calls = stubApi({ "/projects": { projects: [PROJECT] } }, refuse);
    const { renderProjectPage } = await openPage();
    await renderProjectPage(SELF_HOST as never, "acme");
    expect(document.getElementById("page-title")!.textContent, "control: the stored project was loaded").toBe("Acme");
    return calls;
  };

  it("does not delete on the first click", async () => {
    const calls = await open();
    click("del");
    await new Promise((r) => setTimeout(r, 0));
    expect(deletes(calls), "the project was deleted before anyone confirmed anything").toBe(0);
  });

  // Scoped to the danger section: the page's other sections name site addresses and trackers too.
  it("says what is lost, then asks about the named project only once Delete is pressed", async () => {
    await open();
    const section = document.querySelector('[aria-labelledby="sec-danger-title"]')!;
    expect(document.getElementById("del-consequence"), "the question is open before anyone pressed Delete").toBeNull();
    click("del");
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById("del-consequence")?.textContent, "the question doesn't name the project it deletes").toContain("Acme");
    expect(section.textContent, "nothing says what deleting a project takes with it")
      .toMatch(/site addresses, tracker settings, tags, and access key/);
    expect(section.textContent, "nothing says the widget on the operator's sites stops working").toMatch(/stops sending feedback/);
  });

  // In the narrow aside, beside a lone button, the explanation would fill the column.
  it("explains the loss beside its button, and says it once", async () => {
    await open();
    const section = document.querySelector('[aria-labelledby="sec-danger-title"]')!;
    const body = section.querySelector(".ds-settings__body")!;
    expect(body.textContent, "what is lost isn't beside the button").toMatch(/site addresses/);
    expect(section.querySelector(".ds-settings__aside")!.textContent, "what is lost is in the narrow aside").not.toMatch(/site addresses/);
    click("del");
    await new Promise((r) => setTimeout(r, 0));
    expect((section.textContent!.match(/site addresses/g) ?? []).length, "the explanation shows twice once asked").toBe(1);
    expect(section.textContent).toMatch(/can't be undone/);
  });

  it("offers a way to back out", async () => {
    await open();
    click("del");
    await new Promise((r) => setTimeout(r, 0));
    const keep = [...document.querySelectorAll("button")].find((b) => /keep|cancel/i.test(b.textContent ?? ""));
    expect(keep, "a confirmation with no way out is a trap").toBeDefined();
  });

  it("deletes once the second click confirms it", async () => {
    const calls = await open();
    click("del");
    await new Promise((r) => setTimeout(r, 0));
    click("del-confirm");
    await new Promise((r) => setTimeout(r, 0));
    expect(deletes(calls)).toBe(1);
  });

  // A refusal must be visible: with the response thrown away, a 403 re-renders exactly like a
  // success and the project silently stays. Only the DELETE is refused: a 403 on every route would
  // fail the page's own load, and its "couldn't load" text would stand in for the refusal.
  it("says so when the server refuses", async () => {
    const calls = await open({ method: "DELETE", status: 403 });
    click("del");
    await new Promise((r) => setTimeout(r, 0));
    click("del-confirm");
    await new Promise((r) => setTimeout(r, 0));
    expect(deletes(calls), "control: the delete was never sent").toBe(1);
    expect(document.getElementById("del-msg")?.textContent ?? "", "a refused delete looks exactly like a successful one")
      .toMatch(/couldn't delete/i);
  });
});
