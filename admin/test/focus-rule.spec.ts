import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MESSAGES } from "../messages";

/**
 * The focus rule, at every sink. It lives in admin/status.ts:
 *   a failure that names a field  -> that field
 *   a failure that names none     -> the control the operator pressed
 *   a success                     -> focus does not move
 * sign-in is covered by focus-on-failure.spec.ts.
 *
 * Each "no field" case is chosen so the field rule could not also satisfy it: its status or token
 * names no field (a 500, a 429 "rate limited", a Check answered `ok: false`). Some field cases name
 * a field other than the first input (the access key, the claim's password), so a "focus the first
 * input" implementation fails. The success cases start focus on an unrelated element and assert it
 * is still there: a re-render would pass "focus is not on X" vacuously, but it cannot leave focus
 * on an element it destroyed.
 */

type Reply = { status?: number; body?: unknown };
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" } as never;
const focused = () => (document.activeElement as HTMLElement | null)?.id || document.activeElement?.tagName;

/** Answers `METHOD path` from `routes` (first key whose path is contained in the URL), else 200 {}. */
function stub(routes: Record<string, Reply>) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    const hit = Object.entries(routes).find(([k]) => {
      const [m, path] = k.split(" ");
      return m === method && String(url).includes(path!);
    });
    const r = hit?.[1] ?? {};
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
}
async function load<T>(mod: string): Promise<T> {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return (await import(mod)) as T;
}
/**
 * Focus the control, as a keyboard user pressing it would have, click it, then drop focus while
 * the request is in flight.
 *
 * The blur is what makes the no-field cases able to fail. Chrome drops focus to <body> at its next
 * rendering update once the focused button is disabled (measured in Chrome 154 with the DELETE held
 * open: `activeElement` is BODY two frames in; read synchronously it still names the button).
 * confirmThen disables it. jsdom never does, so without this focus never leaves the button and
 * "focus is on the control" holds with the fallback deleted. With it, only code that puts focus
 * back passes.
 *
 * Not `b.blur()`: jsdom ignores blur() on a button that is already disabled, which is precisely
 * confirmThen's state by the time this line runs. Focusing a throwaway element and removing it
 * leaves focus on <body> whatever state the button is in.
 */
async function press(id: string) {
  const b = document.getElementById(id) as HTMLButtonElement;
  expect(b, `#${id} is not on this screen, so the test is driving something else`).toBeTruthy();
  b.focus();
  b.click();
  // Only while a request is in flight, i.e. focus is still on the button. A handler that failed
  // synchronously (an empty token, checked before any request) has already moved it.
  if (document.activeElement === b) {
    const away = document.body.appendChild(document.createElement("input"));
    away.focus();
    away.remove();
    expect(document.activeElement, "focus was not dropped, so the no-field cases prove nothing").toBe(document.body);
  }
  await flush();
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

type Panel = typeof import("../panel");
type Page = typeof import("../project-page");
type Wizard = typeof import("../wizard");
const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination: { kind: "linear", teamId: "T" } };

// The project page: site addresses are rows, so an origins error lands on the first.
// Covers: each field case, the hidden-field fall-through (accessKey in mode on), the no-field case.
describe("project page: Save", () => {
  async function editor(save: Reply, project: object = PROJECT) {
    stub({ "GET /projects": { body: { projects: [project] } }, "GET /entitlements": { body: { theming: true } }, "PUT /projects": save });
    const { renderProjectPage } = await load<Page>("../project-page");
    await renderProjectPage(HOST, "acme");
    await flush();
  }
  it("a bad origin sends focus to the first site address", async () => {
    await editor({ status: 400, body: { error: "each origin must be a valid scheme://host[:port]" } });
    await press("save");
    expect(focused()).toBe("origin-0");
    expect(document.getElementById("origin-0")!.closest(".ds-field")!.hasAttribute("data-invalid"), "the error is not on the field").toBe(true);
    expect(document.getElementById("msg")!.textContent, "the sentence was also written to the message").toBe("");
  });
  it("a bad access key sends focus to the access key field, not the first input", async () => {
    // In key mode, where the access key field is shown. PROJECT is mode "on", which hides
    // #accessSection; the hidden case is the next test.
    await editor({ status: 400, body: { error: "access key must be at least 16 characters" } }, { ...PROJECT, mode: "key" });
    await press("save");
    expect(focused()).toBe("accessKey");
    expect(document.getElementById("accessKey")!.closest(".ds-field")!.hasAttribute("data-invalid"), "the error is not on the field").toBe(true);
    expect(document.getElementById("msg")!.textContent, "the sentence was also written to the message").toBe("");
  });
  it("a field the error names but that is hidden leaves focus on Save, and announces", async () => {
    // status.ts fail(): "a mapped field that cannot take focus ... falls through to the control".
    // Relies on jsdom refusing focus to a hidden input, as a browser does.
    await editor({ status: 400, body: { error: "access key must be at least 16 characters" } });
    await press("save");
    expect(focused(), "focus went to a field the operator cannot see").toBe("save");
    expect(document.getElementById("msg")!.textContent!.trim(), "nothing was announced").toBeTruthy();
  });
  it("a failure naming no field leaves focus on Save", async () => {
    await editor({ status: 500 });
    await press("save");
    expect(focused()).toBe("save");
    expect(document.getElementById("msg")!.textContent!.trim(), "nothing was announced").toBeTruthy();
  });
});

describe("delete / remove confirmation", () => {
  it("a refused delete puts focus back on the confirm button it disabled, and announces", async () => {
    stub({ "GET /projects": { body: { projects: [PROJECT] } }, "GET /entitlements": { body: {} }, "DELETE /projects": { status: 500 } });
    const { renderProjectPage } = await load<Page>("../project-page");
    await renderProjectPage(HOST, "acme");
    await flush();
    await press("del");
    await press("del-confirm");
    expect(focused(), "disabling the focused button dropped focus to <body>").toBe("del-confirm");
    const msg = document.getElementById("del-msg")!;
    expect(msg.getAttribute("role"), "the refusal is not announced").toBe("status");
    expect(msg.textContent!.trim()).toBeTruthy();
  });
});

describe("integrations", () => {
  // Linear connected; GitHub and GitLab not. Every control a case presses is on this one screen.
  async function integrations(routes: Record<string, Reply>) {
    stub({ "GET /integrations": { body: { linear: { connections: [{ id: "default", last4: "abcd", projects: [] }] }, github: { connections: [] }, gitlab: { connections: [] } } }, "GET /projects": { body: { projects: [] } }, ...routes });
    const { renderIntegrations } = await load<Panel>("../panel");
    await renderIntegrations(HOST);
    await flush();
  }
  it("GitHub: a missing token sends focus to the token field, and the sentence goes on the field", async () => {
    await integrations({ "POST /integrations/github": { status: 400, body: { error: "token required" } } });
    await press("github-connect");
    expect(focused()).toBe("github-token");
    expect(document.getElementById("github-token")!.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("github-msg")!.textContent, "the sentence was also written to the message").toBe("");
  });
  it("GitHub: a failure naming nothing leaves focus on Connect", async () => {
    await integrations({ "POST /integrations/github": { status: 500 } });
    await press("github-connect");
    expect(focused()).toBe("github-connect");
  });
  it("GitHub: a failure is reported in GitHub's section, not GitLab's", async () => {
    await integrations({ "POST /integrations/github": { status: 400, body: { error: "token required" } } });
    await press("github-connect");
    expect(document.getElementById("gitlab-token")!.hasAttribute("aria-invalid"), "GitHub's failure was written on GitLab's field").toBe(false);
    expect(document.getElementById("gitlab-msg")!.textContent!.trim()).toBe("");
  });
  it("GitLab: a failure focuses the GitLab token and reports in GitLab's section", async () => {
    await integrations({ "POST /integrations/gitlab": { status: 400, body: { error: "token required" } } });
    await press("gitlab-connect");
    expect(focused()).toBe("gitlab-token");
    expect(document.getElementById("gitlab-token")!.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("github-token")!.hasAttribute("aria-invalid"), "GitLab's failure was written on GitHub's field").toBe(false);
    expect(document.getElementById("gitlab-msg")!.textContent, "the sentence was also written to the message").toBe("");
  });
  it("Linear: a rejected Check again names nothing and leaves focus on Check again", async () => {
    await integrations({ "POST /integrations/linear/default/test": { body: { ok: false, error: "network error" } } });
    await press("linear-check");
    expect(focused()).toBe("linear-check");
    expect(document.querySelector("#linear-result .ds-message--danger"), "control: the failure was announced").not.toBeNull();
  });
  it("Linear: a successful Check again does not move focus", async () => {
    await integrations({ "POST /integrations/linear/default/test": { body: { ok: true, viewer: "Jane" } } });
    (document.getElementById("linear-check") as HTMLButtonElement).click();
    (document.getElementById("github-token") as HTMLInputElement).focus(); // somewhere unrelated, mid-request
    await flush();
    expect(document.getElementById("linear-result")!.textContent, "control: the success path ran").toContain("Jane");
    expect(focused(), "a success moved focus").toBe("github-token");
  });
});

describe("wizard", () => {
  it("claim: a wrong setup token sends focus to the setup token field", async () => {
    stub({ "POST /setup": { status: 403, body: { error: "invalid setup token" } } });
    const { renderClaim } = await load<Wizard>("../wizard");
    renderClaim(HOST);
    await press("go");
    expect(focused()).toBe("setupToken");
  });
  it("claim: a short password sends focus to the password field, the second input", async () => {
    stub({ "POST /setup": { status: 400, body: { error: "password must be ≥8 chars" } } });
    const { renderClaim } = await load<Wizard>("../wizard");
    renderClaim(HOST);
    await press("go");
    expect(focused()).toBe("pw");
  });
  it("claim: rate limiting names no field and leaves focus on the button", async () => {
    stub({ "POST /setup": { status: 429, body: { error: "rate limited" } } });
    const { renderClaim } = await load<Wizard>("../wizard");
    renderClaim(HOST);
    await press("go");
    expect(focused()).toBe("go");
  });

  // Connecting Linear's focus cases live with the form, which is the shared connect form
  // (integrations.ts). Carriers, by case:
  //   rejected token        -> panel-integrations.spec.ts "connect rejected marks the field invalid and keeps focus off body"
  //   no token              -> panel-integrations.spec.ts "connect with a missing token puts focus on that field, marked invalid"
  //                            and first-run.spec.ts "a missing token puts focus on step 1's token field, marked invalid"
  //   failed save / network -> panel-integrations.spec.ts "connect fails with a 500" and "... status 0"
  //                            and first-run.spec.ts "the connect form's failures: a 500" and "... status 0"
  //   success               -> panel-integrations.spec.ts "connect success re-renders to connected..."
  //                            and first-run.spec.ts "connecting from step 1 moves focus to step 2"
  // Creating a first project's cases: a bad origin is the "project page: Save" block above, a
  // missing team is project-page.spec.ts "puts a server error on its field", and first-run.spec.ts
  // "a failed Import says so on the button and keeps focus there" is the failed-import case.
});

describe("the field maps", () => {
  it("name only tokens a server actually sends", async () => {
    const { FIELDS } = await import("../status");
    const unknown = Object.values(FIELDS).flatMap((m) => Object.keys(m)).filter((t) => !(t in MESSAGES));
    expect(unknown, "a token renamed on the wire would silently fall back to the control").toEqual([]);
  });

  // Every id a map names must exist on the screen that uses the map; a typo would fall back
  // silently to the control and every field test above for OTHER tokens would still pass.
  it("name only fields that are on their screen", async () => {
    const { FIELDS } = await import("../status");
    const missing: string[] = [];
    const check = (map: string, ids: Record<string, string>) => {
      for (const id of new Set(Object.values(ids))) if (!document.getElementById(id)) missing.push(`${map}: #${id}`);
    };
    stub({ "GET /projects": { body: { projects: [PROJECT] } }, "GET /entitlements": { body: { theming: true } }, "GET /integrations": { body: {} } });
    // A NEW project: editing an existing one has no #id field, because the id cannot change,
    // which is also the only case where "id must be ..." cannot be returned.
    const page = await load<Page>("../project-page");
    await page.renderProjectPage(HOST, null); await flush();
    check("editor", FIELDS.editor);
    const panel = await load<Panel>("../panel");
    await panel.renderIntegrations(HOST); await flush();
    // Integrations names its fields itself (integrations.ts), one per tracker, not through FIELDS.
    for (const k of ["linear", "github", "gitlab"]) if (!document.getElementById(`${k}-token`)) missing.push(`integrations: #${k}-token`);
    const wizard = await load<Wizard>("../wizard");
    wizard.renderClaim(HOST); check("claim", FIELDS.claim);
    expect(missing).toEqual([]);
  });
});
