import { describe, it, expect, vi, afterEach } from "vitest";
import { MESSAGES } from "../messages";

/**
 * The Linear team and project on the project page are dropdowns filled from the connected
 * key, with typed ids as the fallback. Covers: the save payload built from #teamId and
 * #linearProjectId (pinned in panel-editor.spec.ts), which this suite re-pins for the dropdown mode.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
 */

type Team = { id: string; name: string; key: string; projects: { id: string; name: string }[] };
const ALPHA: Team = { id: "T-alpha", name: "Alpha", key: "ALP", projects: [{ id: "P-a1", name: "Alpha one" }] };
const ZETA: Team = { id: "T-zeta", name: "Zeta", key: "ZET", projects: [{ id: "P-z1", name: "Zeta one" }, { id: "P-z2", name: "Zeta two" }] };

type Call = { url: string; method: string; body?: string };
const CONNECTED = { linear: { connections: [{ id: "default", last4: "abcd", projects: [] }] }, github: { connections: [] }, gitlab: { connections: [] } };

async function mount(project: object | null, teams: { status?: number; body: unknown }, integrations?: { status?: number; body: unknown }) {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u, method, body: init?.body ? String(init.body) : undefined });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.includes("/integrations/linear/default/teams")) return json(teams.body, teams.status ?? 200);
    // With no `integrations` given, Linear has one key: these cases are about the connected key's
    // teams, and an unknown list would add the "could not load" line.
    if (/\/integrations$/.test(u)) return integrations ? json(integrations.body, integrations.status ?? 200) : json(CONNECTED);
    if (u.includes("/entitlements")) return json({ maxProjects: 3 });
    if (method === "PUT") return json({ ok: true });
    if (u.includes("/projects")) return json({ projects: project ? [project] : [] });
    return json({});
  }));
  const { renderProjectPage } = await import("../project-page");
  const host = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (p: string) => `<script data-project="${p}"></script>` } as never;
  await renderProjectPage(host, "acme");
  return calls;
}

const linear = (teamId: string, projectId?: string) =>
  ({ id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "linear", teamId, ...(projectId ? { projectId } : {}) } });
const ok = (teams: Team[], truncated = false) => ({ body: { teams, truncated } });
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const tag = (id: string) => $(id).tagName;
const texts = (id: string) => [...$<HTMLSelectElement>(id).options].map((o) => o.textContent);
const choose = (id: string, value: string) => { const s = $<HTMLSelectElement>(id); s.value = value; s.dispatchEvent(new Event("change", { bubbles: true })); };
const click = async (id: string) => { await ($<HTMLButtonElement>(id).onclick as (() => Promise<void>) | null)?.(); };
const put = (calls: Call[]) => JSON.parse(calls.find((c) => c.method === "PUT")!.body!);

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the Linear fields", () => {
  it("offers the key's teams and that team's projects", async () => {
    await mount(linear("", ""), ok([ALPHA, ZETA]));
    expect(tag("teamId")).toBe("SELECT");
    expect(texts("teamId")).toEqual(["Choose a team", "Alpha (ALP)", "Zeta (ZET)"]);
    choose("teamId", ZETA.id);
    expect(texts("linearProjectId")).toEqual(["No project", "Zeta one", "Zeta two"]);
    choose("teamId", ALPHA.id);
    expect(texts("linearProjectId")).toEqual(["No project", "Alpha one"]);
  });

  it("clears the project when the team changes", async () => {
    await mount(linear(ZETA.id, "P-z2"), ok([ALPHA, ZETA]));
    expect($<HTMLSelectElement>("linearProjectId").value).toBe("P-z2");
    choose("teamId", ALPHA.id);
    expect($<HTMLSelectElement>("linearProjectId").value).toBe("");
    // Back on Zeta the old project must not return: it was cleared, not merely hidden.
    choose("teamId", ZETA.id);
    expect($<HTMLSelectElement>("linearProjectId").value).toBe("");
  });

  it("keeps a stored project the team's list does not show, as typed", async () => {
    const calls = await mount(linear(ZETA.id, "P-gone"), ok([ALPHA, ZETA]));
    expect(tag("teamId")).toBe("INPUT");
    expect($("teamId").value).toBe(ZETA.id);
    expect($("linearProjectId").value).toBe("P-gone");
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: ZETA.id, projectId: "P-gone", connection: "default" });
  });

  it("keeps the stored team and project selected", async () => {
    await mount(linear(ZETA.id, "P-z2"), ok([ALPHA, ZETA]));
    expect(tag("teamId")).toBe("SELECT");
    expect($<HTMLSelectElement>("teamId").value).toBe(ZETA.id);
    expect($<HTMLSelectElement>("linearProjectId").value).toBe("P-z2");
    // A stored team needs no "Choose a team" placeholder.
    expect(texts("teamId")).toEqual(["Alpha (ALP)", "Zeta (ZET)"]);
  });

  it("falls back to typed ids when Linear does not answer, and says why", async () => {
    await mount(linear("T-stored", "P-stored"), { status: 502, body: { error: "linear teams unavailable" } });
    expect(tag("teamId")).toBe("INPUT");
    expect($("teamId").value).toBe("T-stored");
    expect($("linearProjectId").value).toBe("P-stored");
    expect(document.querySelector("#dest-linear .ds-message--danger")?.textContent).toBe(MESSAGES["linear teams unavailable"]);
    expect(document.getElementById("linear-pick"), "no list to go back to").toBeNull();
  });

  it("never re-points a project at a team the key cannot see", async () => {
    const calls = await mount(linear("T-gone", "P-gone"), ok([ALPHA, ZETA]));
    expect(tag("teamId")).toBe("INPUT");
    expect($("teamId").value).toBe("T-gone");
    expect(document.querySelector("#dest-linear .ds-note")?.textContent).toContain("This connection can't see the team saved for this project.");
    expect(document.querySelector("#dest-linear .ds-message--danger"), "the lookup did not fail").toBeNull();
    expect(document.getElementById("linear-pick"), "no switch back that would drop T-gone").toBeNull();
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: "T-gone", projectId: "P-gone", connection: "default" });
  });

  it("switches between the list and typed ids", async () => {
    await mount(linear(ALPHA.id), ok([ALPHA, ZETA]));
    await click("linear-manual");
    expect(tag("teamId")).toBe("INPUT");
    expect($("teamId").value).toBe(ALPHA.id);
    $("teamId").value = ZETA.id;
    await click("linear-pick");
    expect(tag("teamId")).toBe("SELECT");
    expect($<HTMLSelectElement>("teamId").value).toBe(ZETA.id);
    expect(document.getElementById("linear-pick"), "dropdown mode offers the other switch").toBeNull();
  });

  it("does not offer the list for a typed team the key cannot see", async () => {
    await mount(linear(ALPHA.id), ok([ALPHA, ZETA]));
    await click("linear-manual");
    $("teamId").value = "T-typed";
    await click("linear-pick");
    expect(tag("teamId"), "stays typed rather than dropping T-typed").toBe("INPUT");
    expect($("teamId").value).toBe("T-typed");
  });

  it("says when the list is incomplete", async () => {
    await mount(linear(ALPHA.id), ok([ALPHA], true));
    expect(document.querySelector("#dest-linear .ds-note")?.textContent).toContain("Enter ids by hand");
    await mount(linear(ALPHA.id), ok([ALPHA], false));
    // Enter ids by hand's own line is the one note a complete list carries.
    expect([...document.querySelectorAll("#dest-linear .ds-note")].map((n) => n.id), "control: complete list says nothing").toEqual(["linear-manual-help"]);
  });

  it("saves the chosen team and project", async () => {
    const calls = await mount(linear(ALPHA.id), ok([ALPHA, ZETA]));
    choose("teamId", ZETA.id);
    choose("linearProjectId", "P-z2");
    await click("save");
    expect(put(calls).destination).toEqual({ kind: "linear", teamId: ZETA.id, projectId: "P-z2", connection: "default" });
  });

  describe("the note says why a field is typed", () => {
    const TEAM = "This connection can't see the team saved for this project. Choose another connection, or keep the ids below.";
    const PROJECT = "This project isn't in the chosen team's list, so its id is shown as it's stored.";
    const MORE = "Linear has more teams or projects than this list shows. Enter ids by hand if yours is missing.";
    // Where an id comes from: under the why-note, describing both typed fields.
    const IDS = "An id is a long code like 3aeb2926-84f0-41f5-9b74-00b201f74120. In Linear, open the team or project, press Ctrl K (⌘K on a Mac) and choose Copy model UUID.";
    const notes = () => [...document.querySelectorAll("#dest-linear .ds-note")].map((n) => n.textContent);
    const describedBy = (id: string) => ($(id).getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((i) => document.getElementById(i)?.textContent);

    it("team absent, list complete: only the team sentence, tied to the team field", async () => {
      await mount(linear("T-gone", "P-gone"), ok([ALPHA, ZETA]));
      expect(notes()).toEqual([TEAM, IDS]);
      expect(describedBy("teamId")).toEqual([TEAM, IDS]);
      expect(describedBy("linearProjectId"), "the project field is not the one described").toEqual([IDS]);
    });

    it("project absent, team visible: only the project sentence, tied to the project field", async () => {
      await mount(linear(ZETA.id, "P-gone"), ok([ALPHA, ZETA]));
      expect(notes()).toEqual([PROJECT, IDS]);
      expect(describedBy("linearProjectId")).toEqual([PROJECT, IDS]);
      expect(describedBy("teamId")).toEqual([IDS]);
    });

    it("list truncated: the cap sentence, never a claim of invisibility", async () => {
      await mount(linear("T-gone", "P-gone"), ok([ALPHA], true));
      expect(tag("teamId")).toBe("INPUT");
      expect(notes()).toEqual([MORE, IDS]);
      expect(describedBy("teamId")).toEqual([MORE, IDS]);
      await mount(linear(ALPHA.id, "P-gone"), ok([ALPHA], true));
      expect(notes()).toEqual([MORE, IDS]);
      expect(describedBy("linearProjectId")).toEqual([MORE, IDS]);
    });

    it("a stored project with no team stays typed", async () => {
      const calls = await mount(linear("", "P-orphan"), ok([ALPHA, ZETA]));
      expect(tag("linearProjectId")).toBe("INPUT");
      expect($("linearProjectId").value).toBe("P-orphan");
      expect(notes()).toEqual([PROJECT, IDS]);
      await click("save");
      expect(put(calls).destination.projectId).toBe("P-orphan");
    });
  });

  describe("focus", () => {
    it("stays on the team select after a team change", async () => {
      await mount(linear(ALPHA.id), ok([ALPHA, ZETA]));
      $("teamId").focus();
      choose("teamId", ZETA.id);
      expect(document.activeElement).toBe($("teamId"));
    });

    it("lands on the team field after each switch", async () => {
      await mount(linear(ALPHA.id), ok([ALPHA, ZETA]));
      await click("linear-manual");
      expect(document.activeElement).toBe($("teamId"));
      expect(tag("teamId")).toBe("INPUT");
      await click("linear-pick");
      expect(document.activeElement).toBe($("teamId"));
      expect(tag("teamId")).toBe("SELECT");
    });
  });
});

describe("a tracker that is not connected", () => {
  // GET /integrations as the relay answers it: connected is a non-empty list of keys. The project
  // page shows the connect form itself, not a note pointing at Integrations.
  const list = (on: boolean) => ({ connections: on ? [{ id: "default", last4: "abcd", projects: [] }] : [] });
  const meta = (linear: boolean, github: boolean, gitlab = true) => ({ body: { linear: list(linear), github: list(github), gitlab: list(gitlab) } });
  const gh = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "github", owner: "o", repo: "r" } };
  const formIn = (panel: string) => document.querySelector(`#${panel} [id^="pc-"][id$="-token"]`);

  it("Linear not connected: the connect form says so, and nothing says the team can't be seen", async () => {
    const calls = await mount(linear("T-stored", "P-stored"), { status: 400, body: { error: "no token configured" } }, meta(false, true));
    expect(formIn("dest-linear")?.id).toBe("pc-linear-token");
    expect($("dest-linear").textContent).toContain("Linear isn't connected yet");
    expect($("dest-linear").textContent).toContain("can't be filed");
    expect(document.getElementById("linear-connection"), "no select with nothing to choose").toBeNull();
    expect($("dest-linear").textContent).not.toContain("can't see the team");
    expect(document.querySelector("#dest-linear .ds-message--danger")).toBeNull();
    // Nothing to ask for teams with.
    expect(calls.filter((c) => c.url.includes("/teams"))).toEqual([]);
    // The fields stay editable, with the stored ids.
    expect(($("teamId") as HTMLInputElement).value).toBe("T-stored");
    expect(($("teamId") as HTMLInputElement).disabled).toBe(false);
  });

  it("GitHub not connected: the same form in the GitHub block only", async () => {
    await mount(gh, ok([ALPHA]), meta(true, false));
    expect(formIn("dest-github")?.id).toBe("pc-github-token");
    expect($("dest-github").textContent).toContain("GitHub isn't connected yet");
    expect(formIn("dest-linear")).toBeNull();
    expect(formIn("dest-gitlab")).toBeNull();
    expect(($("ghRepo") as HTMLInputElement).value).toBe("o/r");
  });

  it.each([["github", "ghRepo", { kind: "github", owner: "o", repo: "r", hasToken: true }], ["gitlab", "glProject", { kind: "gitlab", projectId: "42", hasToken: true }]])(
    "%s project with its own token: its token is the choice, not a connect form, even though the shared key is missing", async (k, fieldId, destination) => {
      await mount({ id: "acme", name: "Acme", origins: [], mode: "on", destination }, ok([ALPHA]), meta(true, false, false));
      expect(document.getElementById(fieldId)).not.toBeNull(); // precondition: that tracker's panel rendered
      expect(($(`${k}-connection`) as unknown as HTMLSelectElement).value).toBe("own");
      expect(formIn(`dest-${k}`)).toBeNull();
    });

  it("the connect form is the only place on the page to enter a key", async () => {
    await mount(gh, ok([ALPHA]), meta(true, false));
    expect([...document.querySelectorAll('#dest-github input[type="password"]')].map((i) => i.id)).toEqual(["pc-github-token"]);
  });

  it("connected: no form in any block", async () => {
    await mount(gh, ok([ALPHA]), meta(true, true));
    for (const k of ["linear", "github", "gitlab"]) {
      expect(document.getElementById(`${k}-connection`), `control: ${k} has its select`).not.toBeNull();
      expect(formIn(`dest-${k}`)).toBeNull();
    }
  });

  it("an answer without a list of keys shows no form (unknown is not not-connected)", async () => {
    await mount(gh, ok([ALPHA]), { body: { linear: {}, github: {}, gitlab: {} } });
    expect(document.getElementById("dest-github"), "control: the page rendered").not.toBeNull();
    expect(formIn("dest-github")).toBeNull();
    expect(document.getElementById("github-connection")).toBeNull();
  });

  it("an unreadable /integrations shows no form (unknown is not not-connected)", async () => {
    await mount(gh, ok([ALPHA]), { status: 500, body: { error: "boom" } });
    expect(document.getElementById("dest-github")).not.toBeNull();
    expect(formIn("dest-github")).toBeNull();
    expect(document.getElementById("github-connection")).toBeNull();
  });
});
