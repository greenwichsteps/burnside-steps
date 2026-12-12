import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * What an operator is told when they hit the project cap.
 *
 * This is where a limit stops an operator, so the explanation is visible text, not a `title`
 * attribute. A touch user has no hover. A screen-reader user has less than that, because a
 * `disabled` button is out of the tab order and may never be landed on at all. And "5 of 3" on its
 * own reads like a rendering bug rather than a limit.
 *
 * TWO STATES, NOT ONE, and they need different advice. At the cap, deleting one project frees a
 * slot. OVER the cap, which a lowered limit produces because `maxProjects` is enforced only on
 * creation, deleting one changes nothing, and the operator needs to know their existing projects
 * still work. That second reassurance is load-bearing: these gates limit future behavior and never
 * destroy data, and somebody looking at "10 of 3" has no way to know that unless it is said.
 */

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

const HINT = "go Pro on the Billing screen";
const OTHER_HINT = "upgrade from your plan page";
const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "", upgradeHint: HINT };

const render = async (count: number, maxProjects: number, host: { upgradeHint: string } = HOST) => {
  const projects = Array.from({ length: count }, (_, i) => ({ id: `p${i}`, origins: [], teamId: "t" }));
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) =>
    new Response(JSON.stringify(String(u).includes("entitlements") ? { maxProjects } : { projects }), { status: 200 })));
  const panel = await mountApp();
  await panel.renderPanel({ ...HOST, ...host } as never);
  return document.body;
};

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => vi.unstubAllGlobals());

const text = () => (document.body.innerText || document.body.textContent || "").replace(/\s+/g, " ");
// The cap's own sentence. The at-cap and over-cap patterns below read only this: page-wide, "covers"
// matches /over/ and the "Projects" title matches /pro/, so swapping the two sentences fails
// nothing.
const help = () => (document.getElementById("cap-help")?.textContent ?? "").replace(/\s+/g, " ");

describe("under the cap", () => {
  it("says nothing about limits and lets you add one", async () => {
    await render(1, 3);
    const btn = document.getElementById("new") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(text().toLowerCase(), "a limit was explained to somebody who has not hit one")
      .not.toMatch(/limit|upgrade|\bpro\b/);
  });
});

describe("at the cap", () => {
  it("explains it in the page, not in a tooltip", async () => {
    await render(3, 3);
    // The point of the cap note: this sentence has to be readable without a mouse.
    expect(help().toLowerCase(), "the explanation is invisible on the page")
      .toMatch(/using all 3|all 3 projects/);
  });

  it("says how to get another one", async () => {
    await render(3, 3);
    const t = help().toLowerCase();
    expect(t, "no route out of the cap is offered").toMatch(/delete one/);
    // \b: "projects" contains "pro".
    expect(t, "the upgrade route is never mentioned at the one moment it is relevant").toMatch(/\bpro\b/);
  });

  it("is actually disabled", async () => {
    await render(3, 3);
    expect((document.getElementById("new") as HTMLButtonElement).disabled).toBe(true);
  });

});

describe("over the cap", () => {
  it("does not tell them deleting one will help, because it will not", async () => {
    await render(5, 3);
    // "Delete a project to add another" is false at 5 of 3: they would need to delete three.
    // Not /over/: "covers" is in both sentences.
    expect(help().toLowerCase()).toMatch(/you have 5 projects|more projects than/);
    expect(help().toLowerCase(), "the over-cap sentence tells them deleting one frees a slot").not.toMatch(/delete one/);
  });

  it("reassures them nothing has been taken away", async () => {
    await render(5, 3);
    expect(help().toLowerCase(), "somebody at 5 of 3 cannot tell whether their projects still work")
      .toMatch(/keep working|still work|nothing has been|still receiving/);
  });

  it("names the upgrade route too", async () => {
    await render(5, 3);
    expect(help().toLowerCase(), "the upgrade route is missing from the over-cap sentence").toMatch(/\bpro\b/);
    expect(help(), "no route to lifting the limit").toContain(HINT);
  });
});

describe("the upgrade advice comes from the host", () => {
  it.each([[3, 3, "at the cap"], [5, 3, "over the cap"]])("%s of %s (%s) renders each host's hint verbatim", async (n, max) => {
    await render(n, max, { upgradeHint: HINT });
    expect(help(), "the first hint is missing").toContain(`, or ${HINT} to remove the limit.`);
    expect(help()).not.toContain(OTHER_HINT);
    await render(n, max, { upgradeHint: OTHER_HINT });
    expect(help(), "other hint missing").toContain(`, or ${OTHER_HINT} to remove the limit.`);
    expect(help()).not.toContain(HINT);
  });
});
