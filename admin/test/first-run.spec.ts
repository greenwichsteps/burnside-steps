import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The first run on Projects: three steps (connect a tracker, create a project, add the
// snippet) shown until feedback has arrived. Every assertion is scoped to its step.
async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

type Project = Record<string, unknown> & { id: string };
type World = { projects?: Project[]; trackers?: Partial<Record<"linear" | "github" | "gitlab", boolean>>; importAvailable?: boolean; integrationsStatus?: number; linearOAuth?: boolean };

/** One connection, as GET /integrations lists it. */
const KEY = { id: "default", last4: "abcd", projects: [] as string[] };

/** A relay whose integrations change when a key is saved, so a re-render sees the new state. */
function stubApi(w: World = {}) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const world = { projects: w.projects ?? [], trackers: { ...w.trackers } };
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: u, method, body: init?.body as string | undefined });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (method === "POST" && u.endsWith("/integrations/linear/oauth/start")) return json({ url: "https://linear.app/oauth/authorize?fr=1", return: "integrations" });
    const post = method === "POST" && u.match(/\/integrations\/(linear|github|gitlab)$/);
    if (post) { world.trackers[post[1] as "linear"] = true; return json({ connection: KEY }); }
    if (u.includes("/entitlements")) return json({ maxProjects: 3 });
    if (u.endsWith("/integrations") && w.integrationsStatus) return json({ error: "down" }, w.integrationsStatus);
    const list = (on?: boolean) => ({ connections: on ? [KEY] : [] });
    if (u.endsWith("/integrations")) return json({ linear: list(world.trackers.linear), github: list(world.trackers.github), gitlab: list(world.trackers.gitlab), ...(w.linearOAuth ? { linearOAuth: true } : {}) });
    if (u.includes("/onboarding")) return json({ linearConfigured: false, projectCount: world.projects.length, importAvailable: w.importAvailable === true });
    if (u.includes("/import-env")) return json({ ok: true, projects: 1, token: true });
    if (u.includes("/projects")) return json({ projects: world.projects });
    return json({});
  }));
  return { calls, world };
}

const HOST = {
  apiBase: "/admin/api",
  tabs: [{ id: "nav-b", label: "Billing", path: "billing", render: () => {} }],
  signOut: () => {},
  buildSnippet: (p: string, mode?: string, consent?: boolean) => `<script data-project="${p}"${mode ? ` data-mode="${mode}"` : ""}${consent ? ` data-consent="deferred"` : ""}></script>`,
};
const SITE = { id: "acme", name: "Acme", origins: ["https://acme.test"], destination: { kind: "linear", teamId: "t" } };

const step = (n: number) => document.getElementById(`fr-step-${n}`)!;
/** The list item that holds step n: its heading and its body. */
const stepItem = (n: number) => step(n).closest("li")!;
const firstRun = () => document.querySelector<HTMLElement>("#first-run");
const btn = (id: string) => document.getElementById(id) as HTMLButtonElement;
const press = async (el: HTMLElement) => { await (el.onclick as ((e?: unknown) => unknown) | null)?.call(el, new MouseEvent("click")); };
const tick = () => new Promise((r) => setTimeout(r, 0));
const render = async (w: World = {}) => { const s = stubApi(w); await (await mountApp()).renderPanel(HOST as never); return s; };

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("firstRunState", () => {
  it("is the truth table over tracker, project and feedback", async () => {
    vi.resetModules();
    const { firstRunState } = await import("../first-run");
    const on = { linear: [KEY] };
    const none = { linear: [], github: [], gitlab: [] };
    const quiet = [{}], heard = [{ lastFeedbackAt: 5 }];
    expect(firstRunState(none, [])).toEqual({ tracker: false, project: false, feedback: false });
    expect(firstRunState(on, [])).toEqual({ tracker: true, project: false, feedback: false });
    expect(firstRunState(none, quiet)).toEqual({ tracker: false, project: true, feedback: false });
    expect(firstRunState(on, quiet)).toEqual({ tracker: true, project: true, feedback: false });
    expect(firstRunState(none, heard)).toEqual({ tracker: false, project: true, feedback: true });
    expect(firstRunState(on, heard)).toEqual({ tracker: true, project: true, feedback: true });
    // Feedback cannot arrive without a project, so the two states with feedback and no project do
    // not occur; the function still answers from what it is given rather than inventing a project.
    expect(firstRunState({ github: [KEY] }, [])).toEqual({ tracker: true, project: false, feedback: false });
    expect(firstRunState({ gitlab: [KEY] }, quiet)).toEqual({ tracker: true, project: true, feedback: false });
  });

  it("a project filing with its own GitHub or GitLab token counts as a connected tracker", async () => {
    vi.resetModules();
    const { firstRunState } = await import("../first-run");
    const own = (kind: string) => [{ destination: { kind, hasToken: true } }];
    expect(firstRunState({}, own("github")).tracker).toBe(true);
    expect(firstRunState({}, own("gitlab")).tracker).toBe(true);
    // Controls: the same destination without its own token, and a Linear destination, do not count.
    expect(firstRunState({}, [{ destination: { kind: "github", hasToken: false } }]).tracker).toBe(false);
    expect(firstRunState({}, own("linear")).tracker).toBe(false);
  });
});

describe("the first run on Projects", () => {
  it("a new account sees step 1 open with the Linear connect form and no empty-list message", async () => {
    await render();
    expect(document.querySelector("h2#first-run-title")!.textContent).toBe("Get set up");
    expect(step(1).tagName).toBe("H3");
    expect(step(1).getAttribute("tabindex")).toBe("-1");
    expect(stepItem(1).querySelector<HTMLInputElement>('input[name="fr-kind"][value="linear"]')!.checked).toBe(true);
    expect(stepItem(1).querySelector("#fr-linear-token"), "step 1 is not showing the Linear form").toBeTruthy();
    expect(stepItem(1).querySelector(".ds-badge")!.textContent).toBe("Not done");
    // Steps 2 and 3 are closed: a title and a sentence, no controls.
    expect(stepItem(2).querySelector("button"), "step 2 is open too").toBeNull();
    expect(stepItem(3).querySelector("code"), "step 3 is open too").toBeNull();
    // "Waiting" only once step 3 is the open step; before that it is plainly not done.
    expect(stepItem(3).querySelector(".ds-badge")!.textContent).toBe("Not done");
    expect(document.querySelector(".ds-empty"), "an empty-list message shows under the first run").toBeNull();
    expect(document.querySelector(".ds-list"), "an empty list rendered").toBeNull();
    // The page header's New project button stays.
    expect(btn("new").textContent).toBe("New project");
  });

  it("switching tracker re-renders that body only", async () => {
    await render();
    const heading = step(1);
    const radio = stepItem(1).querySelector<HTMLInputElement>('input[name="fr-kind"][value="github"]')!;
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
    expect(stepItem(1).querySelector("#fr-github-token"), "the GitHub form is not showing").toBeTruthy();
    expect(stepItem(1).querySelector("#fr-linear-token"), "the Linear form is still showing").toBeNull();
    expect(step(1), "the heading was replaced").toBe(heading);
    expect(radio.isConnected && radio.checked, "the radio was replaced").toBe(true);
  });

  it("says what the chosen tracker means, under the tiles, and follows the choice", async () => {
    await render();
    const about = () => stepItem(1).querySelector("#fr-kind-about")!.textContent;
    expect(about()).toMatch(/Linear/);
    const r = stepItem(1).querySelector<HTMLInputElement>('input[name="fr-kind"][value="github"]')!;
    r.checked = true;
    r.dispatchEvent(new Event("change"));
    expect(about()).toMatch(/GitHub/);
  });

  it("connecting from step 1 moves focus to step 2", async () => {
    const { calls } = await render();
    const connect = btn("fr-linear-connect");
    (document.getElementById("fr-linear-token") as HTMLInputElement).value = "lin_x";
    connect.focus();
    expect(document.activeElement, "control: focus starts on Connect").toBe(connect);
    await press(connect);
    await tick();
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/integrations/linear"))).toBe(true);
    expect(document.activeElement?.id).toBe("fr-step-2");
    expect(stepItem(1).querySelector(".ds-badge")!.textContent).toBe("Done");
    expect(stepItem(1).querySelector("input"), "step 1 stayed open after it was done").toBeNull();
    expect(stepItem(2).querySelector("button")!.textContent).toBe("Create a project");
  });

  // Projects with no tracker aren't a new account: one line says so, not the card.
  it("projects with no tracker: one line names the tracker and points at Integrations, and no card", async () => {
    await render({ projects: [SITE] });
    expect(firstRun(), "the Get set up card shows over existing projects").toBeNull();
    const line = document.getElementById("tracker-gone")!;
    expect(line.textContent).toBe("Linear isn't connected, so your projects can't file feedback. Connect it in the Integrations tab.");
    expect(line.querySelector("[data-nav]")!.getAttribute("data-nav"), "Integrations isn't a way there").toBe("nav-i");
    expect(document.getElementById("new-help"), "the New project note repeats it").toBeNull();
    expect(document.querySelectorAll('ul.ds-list[aria-label="Projects"] > li').length).toBe(1);
  });

  it("projects on two trackers, neither connected: the line names no one tracker", async () => {
    await render({ projects: [SITE, { ...SITE, id: "docs", destination: { kind: "github", owner: "a", repo: "b" } }] });
    expect(document.getElementById("tracker-gone")!.textContent).toMatch(/^No tracker is connected, so/);
  });

  // Once a tracker and a project exist only step 3 is left, so the card folds to one line.
  it("with a tracker and a project, the checklist is collapsed to its heading and a count", async () => {
    await render({ trackers: { linear: true }, projects: [SITE] });
    const details = document.querySelector<HTMLDetailsElement>("#first-run details")!;
    expect(details, "no disclosure").not.toBeNull();
    expect(details.open).toBe(false);
    const summary = details.querySelector(":scope > summary")!;
    expect(summary.querySelector("h2#first-run-title")!.textContent).toBe("Get set up");
    expect(summary.querySelector(".ds-badge")!.textContent).toBe("2 of 3 done");
    expect(details.querySelector("ol #fr-step-3"), "the steps are inside the disclosure").not.toBeNull();

    // Opened, the first step would sit flush on the lede: inside <details> they are out of the
    // card's stack, so the disclosure stacks them itself, as the unfolded card does.
    const lede = details.querySelector(":scope > p.ds-note");
    expect(lede, "control: the lede moved").not.toBeNull();
    expect(lede!.nextElementSibling?.tagName, "control: the steps do not follow the lede").toBe("OL");
    expect(details.classList.contains("ds-stack"), "nothing spaces the steps from the lede").toBe(true);
  });

  it("before a project exists, the checklist is shown in full with no disclosure", async () => {
    await render({});
    expect(document.querySelector("#first-run details")).toBeNull();
    expect(document.querySelector("#first-run ol #fr-step-1")).not.toBeNull();
  });


  // The shared connect form's failure focus, first-run use ("fr-" prefix). Integrations'
  // use is in panel-integrations.spec.ts "connect fails with ...".
  describe.each([["a 500", "500"], ["an unanswered request (status 0)", "network"]])("the connect form's failures: %s", (_n, mode) => {
    it("keeps focus on Connect and says so in step 1's message", async () => {
      await render();
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
        if ((init?.method ?? "GET") === "POST") { if (mode === "network") throw new TypeError("network"); return new Response("{}", { status: 500 }); }
        return real(url as never, init);
      }));
      const connect = btn("fr-linear-connect");
      (document.getElementById("fr-linear-token") as HTMLInputElement).value = "lin_x";
      connect.focus();
      expect(document.activeElement, "control: focus starts on Connect").toBe(connect);
      connect.click();
      // Drop focus while the request is in flight, as Chrome does once a pressed button is disabled;
      // otherwise jsdom leaves it on the button and "focus stayed" holds with the fallback deleted.
      const away = document.body.appendChild(document.createElement("input")); away.focus(); away.remove();
      expect(document.activeElement, "focus was not dropped, so this proves nothing").toBe(document.body);
      await tick();
      expect(document.activeElement).toBe(connect);
      expect(document.activeElement).not.toBe(document.body);
      expect(document.getElementById("fr-linear-msg")!.textContent!.trim(), "nothing was announced in step 1").not.toBe("");
    });
  });

  it("a missing token puts focus on step 1's token field, marked invalid", async () => {
    await render();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) =>
      (init?.method ?? "GET") === "POST" ? new Response(JSON.stringify({ error: "token required" }), { status: 400 }) : real(url as never, init)));
    const connect = btn("fr-linear-connect");
    connect.focus();
    await press(connect);
    await tick();
    expect(document.activeElement?.id).toBe("fr-linear-token");
    expect(document.getElementById("fr-linear-token")!.getAttribute("aria-invalid")).toBe("true");
  });

  it("a failed integrations read with projects shows no first run", async () => {
    await render({ projects: [SITE], integrationsStatus: 500 });
    expect(document.querySelectorAll('ul.ds-list[aria-label="Projects"] > li').length, "control: the list renders").toBe(1);
    expect(firstRun()).toBeNull();
  });

  it("a failed integrations read with no projects still opens step 1", async () => {
    await render({ integrationsStatus: 500 });
    expect(stepItem(1).querySelector("#fr-linear-token")).toBeTruthy();
    expect(stepItem(1).querySelector(".ds-badge")!.textContent).toBe("Not done");
  });


  it("step 3 shows the first project's snippet with its consent attribute", async () => {
    await render({ trackers: { linear: true }, projects: [{ ...SITE, requireConsent: true }] });
    const body = stepItem(3);
    // One status, beside the title like steps 1 and 2, rather than a second, smaller badge in the
    // body that would read as part of the instructions.
    const badges = body.querySelectorAll(".ds-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0]!.textContent).toBe("Waiting for first feedback");
    expect(badges[0]!.parentElement!.querySelector("#fr-step-3"), "the badge sits in the title row").not.toBeNull();
    expect(body.querySelector("code")!.textContent).toContain('data-project="acme"');
    expect(body.querySelector("code")!.textContent).toContain('data-consent="deferred"');
    expect(body.textContent, "step 3 does not tell the reader to add the snippet").toMatch(/paste|add this line/i);
    expect(body.textContent, "step 3 does not say where the report appears").toMatch(/issue in your tracker/i);
    expect(body.textContent).toContain("This step is marked done the next time you open Projects after the first report arrives.");
  });

  it("step 3 makes no listening claim", async () => {
    await render({ trackers: { linear: true }, projects: [SITE] });
    const text = stepItem(3).textContent!;
    expect(text, "control: step 3 is open").toContain("data-project");
    expect(text).not.toMatch(/listening|watching/i);
    expect(stepItem(3).querySelector(".pulse"), "an animated live indicator on a step with no poll").toBeNull();
    expect(document.querySelector("#first-run .pulse"), "an animated live indicator in the first run").toBeNull();
  });

  it("all three done: no first run on the page", async () => {
    await render({ trackers: { linear: true }, projects: [{ ...SITE, lastFeedbackAt: Date.UTC(2026, 0, 5) }] });
    expect(document.querySelector('ul.ds-list[aria-label="Projects"]'), "control: the list renders").toBeTruthy();
    expect(firstRun()).toBeNull();
    expect(document.getElementById("fr-step-1")).toBeNull();
  });

  it("offers Import in step 2 only when the relay says importAvailable", async () => {
    await render({ trackers: { linear: true }, importAvailable: true });
    expect(stepItem(2).querySelector("#fr-import")?.textContent).toBe("Import your existing config");
    document.body.innerHTML = "";
    await render({ trackers: { linear: true }, importAvailable: false });
    expect(stepItem(2).querySelector("button")!.textContent, "control: step 2 is open").toBe("Create a project");
    expect(document.getElementById("fr-import")).toBeNull();
  });

  it("the layout puts a radio in the shared control classes the project page uses", async () => {
    await render();
    const group = stepItem(1).querySelector("fieldset")!;
    expect(group.classList.contains("ds-field"), "the tracker group is not a fieldset.ds-field").toBe(true);
    const labels = group.querySelectorAll("label");
    expect(labels.length, "control: three tracker choices").toBe(3);
    // The project page's tracker tiles, in the same tile group.
    labels.forEach((l) => expect(l.classList.contains("ds-choice"), "a tracker choice is not the project page's tile").toBe(true));
    expect(labels[0]!.parentElement!.classList.contains("ds-choices")).toBe(true);
    // Every kit class in the group is one the kit styles: a made-up ds-* name would render unstyled.
    const kit = readFileSync(createRequire(join(dirname(fileURLToPath(import.meta.url)), "../package.json")).resolve("@greenwichsteps/design-system/ui.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const used = [...new Set([group, ...group.querySelectorAll("*")].flatMap((e) => [...e.classList]).filter((c) => c.startsWith("ds-")))];
    expect(used, "control: the group's kit classes").toEqual(expect.arrayContaining(["ds-field", "ds-choices", "ds-choice", "ds-choice__name"]));
    expect(used.filter((c) => !new RegExp(`\\.${c}(?![\\w-])[^{}]*\\{`).test(kit)), "an unstyled class is in use").toEqual([]);
  });

  it("Import posts, then shows Projects again", async () => {
    const { calls } = await render({ trackers: { linear: true }, importAvailable: true });
    const listReads = () => calls.filter((c) => c.method === "GET" && c.url.endsWith("/projects")).length;
    expect(listReads(), "control: one read for the first render").toBe(1);
    await press(btn("fr-import"));
    await tick();
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/import-env"))).toBe(true);
    expect(listReads(), "Projects was not read again after the import").toBe(2);
  });

  it("a failed Import says so on the button and keeps focus there", async () => {
    stubApi({ trackers: { linear: true }, importAvailable: true });
    const app = await mountApp();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => String(url).endsWith("/import-env") ? new Response(JSON.stringify({ error: "nothing to import" }), { status: 400 }) : real(url as never, init)));
    await app.renderPanel(HOST as never);
    const imp = btn("fr-import");
    await press(imp);
    await tick();
    expect(stepItem(2).querySelector("#fr-msg .ds-message--danger"), "no failure message in step 2").toBeTruthy();
    expect(document.activeElement).toBe(imp);
  });

  it("only asks /onboarding while step 2 is undone", async () => {
    const a = await render({ trackers: { linear: true }, projects: [SITE] });
    expect(a.calls.filter((c) => c.url.includes("/onboarding")).length).toBe(0);
    document.body.innerHTML = "";
    const b = await render();
    expect(b.calls.filter((c) => c.url.includes("/onboarding")).length).toBe(1);
  });

  it("disconnecting the only tracker says so above the projects, and reconnecting takes it away", async () => {
    const s = stubApi({ trackers: { linear: true }, projects: [SITE] });
    const app = await mountApp();
    await app.renderPanel(HOST as never);
    expect(document.getElementById("tracker-gone"), "control: connected, nothing to say").toBeNull();
    s.world.trackers.linear = false;
    await app.renderPanel(HOST as never);
    const gone = document.getElementById("tracker-gone")!;
    expect(gone).not.toBeNull();
    const list = document.querySelector('ul.ds-list[aria-label="Projects"]')!;
    expect(list, "control: the projects rendered").not.toBeNull();
    expect(gone.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING, "the line is not above the projects").toBeTruthy();
    expect(firstRun()).toBeNull();
    s.world.trackers.linear = true;
    await app.renderPanel(HOST as never);
    expect(document.querySelector('ul.ds-list[aria-label="Projects"]'), "control: the projects rendered again").not.toBeNull();
    expect(document.getElementById("tracker-gone"), "the line outlived the reconnect").toBeNull();
  });
});

// With a Linear app on the relay, step 1 offers the sign-in exactly as Integrations
// does: Connect Linear, with the key form behind Paste an API key instead, returning to Integrations.
describe("the first run, with Connect Linear offered", () => {
  const RETURN_KEY = "burnside.linear-return";
  afterEach(() => { try { sessionStorage.clear(); } catch { /* */ } });

  it("step 1 shows Connect Linear first and the key form only after Paste an API key instead", async () => {
    await render({ linearOAuth: true });
    const s1 = stepItem(1);
    const go = s1.querySelector<HTMLButtonElement>("#fr-linear-oauth");
    expect(go?.textContent).toBe("Connect Linear");
    const token = s1.querySelector<HTMLInputElement>("#fr-linear-token")!;
    expect(token.closest("[hidden]"), "the key field shows before Paste an API key instead").not.toBeNull();
    s1.querySelector<HTMLButtonElement>("#fr-linear-paste")!.click();
    expect(token.closest("[hidden]")).toBeNull();
    expect(document.activeElement).toBe(token);
  });

  it("Connect Linear posts start for Integrations and goes to Linear", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { pathname: "/admin/", search: "", hash: "", href: "http://localhost/admin/", origin: "http://localhost", assign });
    const { calls } = await render({ linearOAuth: true });
    btn("fr-linear-oauth").click();
    for (let i = 0; i < 20; i++) await tick();
    expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/oauth/start")).map((c) => JSON.parse(c.body!))).toEqual([{ return: "integrations" }]);
    expect(sessionStorage.getItem(RETURN_KEY)).toBe("integrations");
    expect(assign).toHaveBeenCalledWith("https://linear.app/oauth/authorize?fr=1");
  });

  it("choosing GitHub and then Linear again brings Connect Linear back", async () => {
    await render({ linearOAuth: true });
    const pick = (k: string) => {
      const r = stepItem(1).querySelector<HTMLInputElement>(`input[name="fr-kind"][value="${k}"]`)!;
      r.checked = true;
      r.dispatchEvent(new Event("change"));
    };
    pick("github");
    expect(stepItem(1).querySelector("#fr-linear-oauth")).toBeNull();
    pick("linear");
    expect(stepItem(1).querySelector("#fr-linear-oauth")?.textContent).toBe("Connect Linear");
  });

  it("control: without linearOAuth, step 1 is the key form alone, shown", async () => {
    await render();
    const s1 = stepItem(1);
    expect(s1.querySelector("#fr-linear-oauth")).toBeNull();
    expect(s1.textContent).not.toContain("Paste an API key instead");
    expect(s1.querySelector("#fr-linear-token")!.closest("[hidden]")).toBeNull();
  });
});

describe("claiming the panel", () => {
  it("claim success shows the Projects first run", async () => {
    const s = stubApi();
    await mountApp();
    const wizard = await import("../wizard");
    wizard.renderClaim(HOST as never);
    (document.getElementById("setupToken") as HTMLInputElement).value = "tok";
    (document.getElementById("pw") as HTMLInputElement).value = "longenough";
    btn("go").focus();
    expect(document.activeElement, "control: focus starts on the Claim button").toBe(btn("go"));
    await press(btn("go"));
    await tick(); await tick();
    expect(s.calls.some((c) => c.method === "POST" && c.url.includes("/setup")), "control: setup was posted").toBe(true);
    expect(document.activeElement?.id, "focus fell to <body> when the wizard was replaced").toBe("page-title");
    expect(firstRun(), "claiming did not land on the Projects first run").toBeTruthy();
    expect(step(1), "step 1 is not on the page").toBeTruthy();
    expect(document.querySelector("#app .rail"), "the wizard rail is still on screen").toBeNull();
  });
});
