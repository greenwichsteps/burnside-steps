import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * The "Powered by" badge is a per-project switch on the project page, honored only where
 * /entitlements allows it. `removeBranding` there means "a project MAY hide the badge"; the
 * project's own `hideBadge` says whether it does. dom.ts captures #app at module load, so every
 * case mounts #app and imports afresh.
 */

type Call = { url: string; method: string; body?: string };

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../project-page");
}

function stubApi(projects: object[], entitlements: object) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u, method, body: init?.body ? String(init.body) : undefined });
    if (u.includes("/entitlements")) return new Response(JSON.stringify(entitlements), { status: 200 });
    if (u.includes("/projects")) return new Response(JSON.stringify({ projects }), { status: 200 });
    return new Response("{}", { status: 200 });
  }));
  return calls;
}

const HINT = "go Pro on the Billing screen";
const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, upgradeHint: HINT, plans: { limited: "the free plan", full: "Pro" }, buildSnippet: (p: string) => `<script data-project="${p}"></script>` } as never;
const HOST_WITHOUT_HINT = { apiBase: "/admin/api", tabs: [], signOut: () => {}, plans: { limited: "the free plan", full: "Pro" }, buildSnippet: (p: string) => `<script data-project="${p}"></script>` } as never;
const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "github", owner: "acme", repo: "web" } };
const ALLOWED = { maxProjects: null, removeBranding: true, theming: true };
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const putBody = (calls: Call[]) => JSON.parse(calls.find((c) => c.method === "PUT")!.body!);

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the badge switch", () => {
  it("is on by default", async () => {
    stubApi([PROJECT], ALLOWED);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    const box = $("showBadge");
    expect(box, "control: the switch did not render").toBeTruthy();
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    expect(document.querySelector('label:has(#showBadge)')?.textContent).toContain('Show "Powered by Burnside Steps" in the widget');
    // The checkbox says it all, so it has no hint.
    expect(box.hasAttribute("aria-describedby"), "describedby points at a missing hint").toBe(false);
    expect(document.getElementById("showBadge-help")).toBeNull();
    expect(document.getElementById("showBadge-locked"), "a free-to-hide plan is told it is locked").toBeNull();
  });

  it("starts unticked on a project that hides it", async () => {
    stubApi([{ ...PROJECT, hideBadge: true }], ALLOWED);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect($("showBadge").checked).toBe(false);
  });

  it("unticking it saves hideBadge", async () => {
    const calls = stubApi([PROJECT], ALLOWED);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    $("showBadge").checked = false;
    await ($<HTMLButtonElement>("save").onclick as () => Promise<void>)();
    expect(putBody(calls).hideBadge).toBe(true);
  });

  it("leaves hideBadge out while it stays ticked", async () => {
    const calls = stubApi([{ ...PROJECT, hideBadge: true }], ALLOWED);
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    $("showBadge").checked = true;
    await ($<HTMLButtonElement>("save").onclick as () => Promise<void>)();
    const body = putBody(calls);
    expect(body.name, "control: the PUT carried the project").toBe("Acme");
    expect("hideBadge" in body).toBe(false);
  });

  it("is locked on a plan that cannot hide it", async () => {
    stubApi([{ ...PROJECT, hideBadge: true }], { maxProjects: 3, removeBranding: false, theming: false });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    const box = $("showBadge");
    expect(box.checked, "a locked box shows the badge, whatever is stored").toBe(true);
    expect(box.disabled).toBe(true);
    expect(box.getAttribute("aria-describedby")).toContain("showBadge-locked");
    expect($<HTMLElement>("showBadge-locked").textContent).toBe(`Hiding it is part of Pro. ${HINT.charAt(0).toUpperCase()}${HINT.slice(1)}.`);
  });

  // While hiding is not allowed, an unrelated edit must not drop the stored choice, or the badge
  // would come back once it is allowed again. A locked page carries it through, as it does a
  // stored theme.
  it("carries a stored hideBadge through a save from a locked page", async () => {
    const calls = stubApi([{ ...PROJECT, hideBadge: true }], { maxProjects: 3, removeBranding: false });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    expect($("showBadge").disabled, "control: the box is locked").toBe(true);
    await ($<HTMLButtonElement>("save").onclick as () => Promise<void>)();
    expect(putBody(calls).hideBadge).toBe(true);
  });

  it("never reads hideBadge from a locked box", async () => {
    const calls = stubApi([PROJECT], { maxProjects: 3, removeBranding: false });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST, "acme");
    // Unticked by force: a disabled box cannot be unticked by a user, so this is the only way to
    // make the payload's `canHideBadge` guard the thing under test.
    const box = $("showBadge");
    expect(box.disabled, "control: the box is locked").toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await ($<HTMLButtonElement>("save").onclick as () => Promise<void>)();
    const body = putBody(calls);
    expect(body.name, "control: the PUT carried the project").toBe("Acme");
    expect("hideBadge" in body).toBe(false);
  });

  it("names no upgrade route when the host has none", async () => {
    stubApi([PROJECT], { maxProjects: 3, removeBranding: false });
    const { renderProjectPage } = await mountApp();
    await renderProjectPage(HOST_WITHOUT_HINT, "acme");
    expect($("showBadge").disabled, "control: it is locked").toBe(true);
    expect($<HTMLElement>("showBadge-locked").textContent).not.toContain("undefined");
    expect($<HTMLElement>("showBadge-locked").textContent).toBe("Hiding it is part of Pro.");
  });

  it("says a paid plan when the host names no plans", async () => {
    stubApi([PROJECT], { maxProjects: 3, removeBranding: false });
    const { renderProjectPage } = await mountApp();
    const { plans: _plans, ...unnamed } = HOST_WITHOUT_HINT as unknown as Record<string, unknown>;
    await renderProjectPage(unnamed as never, "acme");
    expect($<HTMLElement>("showBadge-locked").textContent).toBe("Hiding it is part of a paid plan.");
  });
});
