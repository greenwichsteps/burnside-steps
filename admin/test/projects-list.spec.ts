import { describe, it, expect, vi, afterEach } from "vitest";
import { runAxe, AXE_TIMEOUT } from "./helpers/run-axe";

// The Projects list on the sidebar shell: each row names where its feedback goes, and a note
// explains the cap.
//
// dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

type Reply = { status: number; body: unknown };
type Project = Record<string, unknown> & { id: string };

/**
 * Routes by URL substring, in the order given, so "/integrations/linear/default/teams" can be
 * listed ahead of anything it also contains.
 */
function stubApi(projects: Project[], routes: Record<string, Reply> = {}) {
  const calls: Array<{ url: string; method: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: u, method });
    const key = Object.keys(routes).find((k) => u.includes(k));
    if (key) return new Response(JSON.stringify(routes[key]!.body), { status: routes[key]!.status });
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
  upgradeHint: "go Pro on the Billing screen",
  plans: { limited: "the free plan", full: "Pro" },
  usageLine: (u: { used: number; max: number }) => `Free plan · ${u.used} of ${u.max} projects`,
  buildSnippet: (p: string) => `<script data-project="${p}"></script>`,
};

const TEAM_ID = "1a2b3c4d-0000-4000-8000-000000000000";
const WEBSITE_ID = "9e8d7c6b-0000-4000-8000-000000000000";
const TEAMS: Reply = { status: 200, body: { teams: [{ id: TEAM_ID, name: "Acme", key: "ACM", projects: [{ id: WEBSITE_ID, name: "Website" }] }], truncated: false } };
const LINEAR = { id: "acme", name: "Acme", origins: ["https://acme.test"], teamId: TEAM_ID, destination: { kind: "linear", teamId: TEAM_ID, projectId: WEBSITE_ID } };
const GITHUB = { id: "demo", name: "Demo", origins: ["https://demo.test"], teamId: "t", destination: { kind: "github", owner: "acme", repo: "web" } };

const row = (id: string) => document.querySelector<HTMLElement>(`[data-open="${id}"]`)!.closest<HTMLElement>(".ds-list__row")!;
const teamCalls = (calls: Array<{ url: string }>) => calls.filter((c) => /\/integrations\/linear\/[^/]+\/teams$/.test(c.url)).length;
const btn = (id: string) => document.getElementById(id) as HTMLButtonElement;
const press = async (el: HTMLElement) => { await (el.onclick as ((e?: unknown) => unknown) | null)?.call(el, new MouseEvent("click")); };

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("each row says when it last received feedback", () => {
  it("each project row carries its pill", async () => {
    const stamp = Date.UTC(2026, 0, 5, 12);
    stubApi([{ ...GITHUB, lastFeedbackAt: stamp }, { ...LINEAR, id: "quiet" }], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    const pill = (id: string) => row(id).querySelector<HTMLElement>(".ds-list__main .ds-badge");
    expect(pill("demo")?.textContent).toBe("Last feedback on Jan 5, 2026");
    expect(pill("demo")?.classList.contains("ds-badge--success")).toBe(true);
    expect(pill("quiet")?.textContent).toBe("Waiting for first feedback");
    expect(pill("quiet")?.classList.contains("ds-badge--success")).toBe(false);
    expect(row("quiet").textContent).not.toContain("Last feedback");
  });
});

describe("each row says where its feedback goes", () => {
  it("names each project's destination from Linear", async () => {
    stubApi([LINEAR], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("acme").textContent).toContain("Linear · Acme / Website");
  });

  it("says the team name is unavailable when Linear does not answer", async () => {
    // Linear is connected: with nothing connected the page says so, which is a message too.
    stubApi([LINEAR], { "/linear/default/teams": { status: 502, body: { error: "auth failed" } }, "/integrations": { status: 200, body: { linear: { connections: [{ id: "default", last4: "abcd", projects: ["acme"] }] }, github: { connections: [] }, gitlab: { connections: [] } } } });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("acme").textContent).toContain("Linear · team name unavailable");
    // The fallback is the answer, so nothing on the page reports a failure. The row's own fallback
    // says "team name unavailable" in place of a short id; nothing else may.
    expect(document.querySelector(".ds-message"), "a failed teams lookup was reported as an error").toBeNull();
    expect((document.body.textContent ?? "").replace("Linear · team name unavailable", "")).not.toMatch(/could not|unavailable|failed/i);
  });

  it("does not ask Linear when nothing goes to Linear", async () => {
    // GITHUB carries a top-level teamId, as every stored project does, so teamId alone is no signal.
    const none = stubApi([GITHUB], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("demo").textContent, "control: the GitHub row did not render").toContain("GitHub · acme/web");
    expect(teamCalls(none)).toBe(0);

    const one = stubApi([GITHUB, LINEAR], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    expect(teamCalls(one)).toBe(1);
  });

  // A team is named by the key its project files through: two workspaces' teams never mix.
  it("names a project on another connection from that connection's teams", async () => {
    const OTHER_TEAM = "5f5f5f5f-0000-4000-8000-000000000000";
    const other = { ...LINEAR, id: "client", name: "Client", destination: { kind: "linear", teamId: OTHER_TEAM, connection: "bbbbbbbbbb" } };
    const calls = stubApi([LINEAR, other], {
      "/linear/default/teams": TEAMS,
      "/linear/bbbbbbbbbb/teams": { status: 200, body: { teams: [{ id: OTHER_TEAM, name: "Client B team", key: "CB", projects: [] }], truncated: false } },
    });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("client").textContent).toContain("Linear · Client B team");
    expect(row("acme").textContent, "control: the default key's project is still named from its own teams").toContain("Linear · Acme / Website");
    expect(row("acme").textContent, "a team from the other workspace named this row").not.toContain("Client B team");
    expect(teamCalls(calls), "one request per key, not per project").toBe(2);
  });

  it("asks each key's teams once, however many projects use it", async () => {
    const calls = stubApi([LINEAR, { ...LINEAR, id: "acme2" }], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("acme2").textContent, "control: the second row rendered").toContain("Linear · Acme");
    expect(teamCalls(calls)).toBe(1);
  });

  it("names a project saved with a top-level teamId and no destination", async () => {
    // Linear does not know this team.
    const bare = { id: "old", origins: ["https://old.test"], teamId: "1a2b3c4d-9999-4000-8000-000000000000" };
    const calls = stubApi([bare], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("old").textContent).toContain("Linear · team name unavailable");
    expect(teamCalls(calls), "a project with a top-level teamId goes to Linear, so the list asks Linear").toBe(1);

    // And when Linear does know it, the project is named like any other.
    stubApi([{ ...bare, teamId: TEAM_ID, linearProjectId: WEBSITE_ID }], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    expect(row("old").textContent).toContain("Linear · Acme / Website");
  });

  it("says how many more addresses there are", async () => {
    stubApi([{ ...GITHUB, origins: ["https://a.test", "https://b.test", "https://c.test"] }]);
    await (await mountApp()).renderPanel(HOST as never);
    const notes = [...row("demo").querySelectorAll(".ds-note")].map((n) => n.textContent);
    expect(notes).toContain("https://a.test and 2 more");
  });

  it("says when there is no site address", async () => {
    stubApi([{ ...GITHUB, origins: [] }]);
    await (await mountApp()).renderPanel(HOST as never);
    const notes = [...row("demo").querySelectorAll(".ds-note")].map((n) => n.textContent);
    expect(notes).toContain("No site address yet");
  });

  it("names a project without a name by its id", async () => {
    stubApi([{ ...GITHUB, name: undefined }]);
    await (await mountApp()).renderPanel(HOST as never);
    expect(document.querySelector('[data-open="demo"]')!.textContent).toBe("demo");
  });
});

// A row has no actions of its own: Open, Get the code and Delete would repeat its name (which opens
// the project) and the project page's Install and Delete sections.
describe("a row", () => {
  const two = async () => {
    stubApi([LINEAR, GITHUB], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
  };

  it("has one control, its name, which opens the project", async () => {
    await two();
    for (const id of ["acme", "demo"]) {
      const controls = [...row(id).querySelectorAll("button, a, [tabindex]")];
      expect(controls.map((c) => c.getAttribute("data-open")), `${id}: a row control besides its name`).toEqual([id]);
    }
    // Scoped to the page: the sidebar's own Menu button is the phone navigation.
    expect(document.getElementById("ds-panel")!.querySelector(".ds-menu, [aria-controls]"), "a row has a ⋯ menu").toBeNull();
    expect(document.querySelector(".ds-menu"), "control: a kit menu anywhere").toBeNull();
  });

  it("has no axe violations", async () => {
    await two();
    const res = await runAxe(document.body, { resultTypes: ["violations"], rules: { "color-contrast": { enabled: false } } });
    expect(res.violations.map((v) => `${v.id}: ${v.nodes[0]?.html?.slice(0, 120)}`)).toEqual([]);
    const inspected = res.passes.reduce((n, r) => n + r.nodes.length, 0);
    expect(inspected, "axe inspected almost nothing").toBeGreaterThan(5);
  }, AXE_TIMEOUT); // An axe audit of a whole screen, slow under load
});

describe("names are text", () => {
  it("renders a hostile name as text", async () => {
    const names = ['<img src=x onerror=alert(1)>', 'A & "B"'];
    stubApi(names.map((name, i) => ({ id: `x${i}`, name, origins: [], teamId: "t", destination: { kind: "github", owner: "o", repo: "r" } })));
    await (await mountApp()).renderPanel(HOST as never);
    expect(document.querySelector("img[src=x]")).toBeNull();
    names.forEach((name, i) => {
      expect(document.querySelector(`[data-open="x${i}"]`)!.textContent).toBe(name);
    });
  });
});

describe("the row's name", () => {
  it("goes to the project page and lands on its title", async () => {
    stubApi([GITHUB]);
    await (await mountApp()).renderPanel(HOST as never);
    await press(document.querySelector<HTMLElement>('[data-open="demo"]')!);
    const title = document.getElementById("page-title");
    // The list has a #page-title too, so the text is what says the page changed: the project's name.
    expect(title?.textContent).toBe("Demo");
    expect(document.activeElement).toBe(title);
  });
});

describe("the list's frame", () => {
  it("has the page head, and no projects shows the first run in place of an empty list", async () => {
    stubApi([]);
    await (await mountApp()).renderPanel(HOST as never);
    expect(document.getElementById("page-title")!.textContent).toBe("Projects");
    expect(document.querySelector(".ds-lede")!.textContent).toBe("Each project is one site sending feedback to one tracker.");
    expect(document.querySelector("#first-run h2")!.textContent, "control: the first run is there").toBe("Get set up");
    expect(document.querySelector(".ds-empty"), "an empty-list message is shown as well as the first run").toBeNull();
    expect(document.querySelector(".ds-list"), "an empty list rendered as a list").toBeNull();
  });

  it("lists the projects in one labeled list", async () => {
    stubApi([LINEAR, GITHUB], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    const list = document.querySelector('ul.ds-list[aria-label="Projects"]')!;
    expect([...list.querySelectorAll(":scope > li.ds-list__row")].map((li) => li.querySelector("[data-open]")!.textContent)).toEqual(["Acme", "Demo"]);
    expect(row("acme").querySelector(":scope > .ds-list__main"), "the main cell is not the kit's").toBeTruthy();
  });

  it("New project goes to the project page and lands on its title", async () => {
    stubApi([]);
    await (await mountApp()).renderPanel(HOST as never);
    await press(btn("new"));
    expect(document.getElementById("page-title")?.textContent).toBe("New project");
    expect(document.activeElement?.id).toBe("page-title");
  });

  // The two sentences, pinned whole: a pattern match is satisfied by the rest of the page
  // ("covers", the sidebar's count, the "Projects" title).
  it("says the at-cap sentence at the cap and the over-cap one over it", async () => {
    const at = Array.from({ length: 3 }, (_, i) => ({ ...GITHUB, id: `p${i}` }));
    stubApi(at);
    await (await mountApp()).renderPanel(HOST as never);
    expect(document.getElementById("cap-help")!.textContent).toBe("You're using all 3 projects the free plan covers. Delete one to add another, or go Pro on the Billing screen to remove the limit.");

    stubApi([...at, { ...GITHUB, id: "p3" }, { ...GITHUB, id: "p4" }]);
    await (await mountApp()).renderPanel(HOST as never);
    const over = document.getElementById("cap-help")!.textContent ?? "";
    expect(over).toBe("You have 5 projects and the free plan covers 3. Nothing has been removed and they all keep working. To add another, delete enough to get under 3, or go Pro on the Billing screen to remove the limit.");
    // Deleting one does not help at 5 of 3, so the advice must not say it does.
    expect(over).not.toContain("Delete one to add another");
  });

  // A host with nothing to upgrade to supplies no hint; the sentence must still end.
  it("drops the upgrade clause when the host has no upgrade hint", async () => {
    stubApi(Array.from({ length: 3 }, (_, i) => ({ ...GITHUB, id: `p${i}` })));
    const { upgradeHint: _hint, ...noHint } = HOST;
    await (await mountApp()).renderPanel(noHint as never);
    expect(document.getElementById("cap-help")!.textContent).toBe("You're using all 3 projects the free plan covers. Delete one to add another.");
  });

  // A host with limits that names no plans still gets a sentence that reads.
  it("says your plan when the host names no plans", async () => {
    stubApi(Array.from({ length: 3 }, (_, i) => ({ ...GITHUB, id: `p${i}` })));
    const { upgradeHint: _hint, plans: _plans, ...unnamed } = HOST;
    await (await mountApp()).renderPanel(unnamed as never);
    expect(document.getElementById("cap-help")!.textContent).toBe("You're using all 3 projects your plan covers. Delete one to add another.");
  });

  // A message under the page head, beside the disabled button it explains.
  it("puts the cap note before the list as a message, and counts only in the sidebar", async () => {
    stubApi([LINEAR, GITHUB, { ...GITHUB, id: "third", name: "Third" }], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    const help = document.getElementById("cap-help")!;
    expect(help.tagName).toBe("P");
    expect(help.className).toBe("ds-message");
    expect(help.compareDocumentPosition(document.querySelector(".ds-list")!) & Node.DOCUMENT_POSITION_FOLLOWING, "the note is not before the list").toBeTruthy();
    expect(document.getElementById("nav-usage")!.textContent).toBe("Free plan · 3 of 3 projects");
    const main = document.getElementById("ds-panel")!.textContent ?? "";
    expect(main, "an 'n of m' count is in the page").not.toMatch(/\b3 of 3\b/);
  });
});


// A tracker refusing every report must not leave the row saying "Last feedback 3 days ago".
describe("a project whose tracker is refusing reports", () => {
  it("says so on its row, names the tracker, and points at Integrations", async () => {
    stubApi([{ ...GITHUB, lastFeedbackAt: Date.UTC(2026, 0, 5, 12), lastFailureAt: Date.UTC(2026, 0, 6, 12) }, { ...LINEAR, id: "quiet" }], { "/linear/default/teams": TEAMS });
    await (await mountApp()).renderPanel(HOST as never);
    const pill = row("demo").querySelector<HTMLElement>(".ds-list__main .ds-badge")!;
    expect(pill.textContent).toBe("Feedback isn't reaching your tracker");
    expect(pill.classList.contains("ds-badge--danger")).toBe(true);
    expect(row("demo").querySelector(".app-row__failing")!.textContent).toMatch(/^GitHub refused the last report\..*Integrations/);
    expect(row("quiet").querySelector(".app-row__failing"), "control: a healthy row says nothing").toBeNull();
  });
});
