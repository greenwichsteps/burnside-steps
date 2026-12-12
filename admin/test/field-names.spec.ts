import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Every field needs a name. A sibling `<label class="ds-label">` with no `for` and no wrapping
// element is decoration: it is not associated with anything, so a screen reader announces "edit
// text, blank" on every field of every form, and clicking the label focuses nothing.
//
// admin/test/a11y.spec.ts runs axe, but it never renders sign-in, and axe accepts a placeholder as
// a name (refused below). This spec walks every form in the product: sign-in, the wizard, the
// first run, the project editor and the integrations form.
//
// placeholder is deliberately NOT accepted as a name below. HTML-AAM does allow it as a last
// fallback, but it vanishes the moment the field has content, so someone who tabs back to a
// half-filled form has nothing.

const SELF_HOST = {
  apiBase: "/admin/api",
  tabs: [],
  signOut: () => {},
  buildSnippet: (projectId: string) => `<script data-project="${projectId}"></script>`,
};

const PROJECT = { id: "acme", name: "Acme", origins: ["https://acme.example"], teamId: "team-1", tags: [{ id: "bug", name: "Bug", color: "#ff0000" }] };

/** GET /integrations with one key per tracker, so the project page renders each Connection select. */
const KEYS = Object.fromEntries(["linear", "github", "gitlab"].map((k) => [k, { connections: [{ id: "default", last4: "abcd", projects: [] }] }]));

function stubApi(routes: Record<string, unknown> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const key = Object.keys(routes).find((k) => u.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200 });
  }));
}

async function mount() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
}

/** Name from every source that survives the field having content. Not placeholder -- see above. */
function accessibleName(el: Element): string {
  const byIds = el.getAttribute("aria-labelledby");
  if (byIds) {
    const text = byIds.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
    if (text) return text;
  }
  const label = el.getAttribute("aria-label")?.trim();
  if (label) return label;
  if (el.id) {
    // Matched by attribute value rather than a built selector: comparing the attribute needs no
    // escaping at all, so an id that would need escaping cannot silently miss its label.
    const forLabel = [...document.querySelectorAll("label[for]")].find((l) => l.getAttribute("for") === el.id);
    if (forLabel?.textContent?.trim()) return forLabel.textContent.trim();
  }
  const wrapping = el.closest("label");
  if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
  return el.getAttribute("title")?.trim() ?? "";
}

/** Controls that carry a value a person types or picks. Buttons name themselves by content. */
const FIELDS = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]), select, textarea';

function unnamed(): string[] {
  return [...document.querySelectorAll(FIELDS)]
    .filter((el) => !accessibleName(el))
    .map((el) => `<${el.tagName.toLowerCase()}${el.id ? ` id="${el.id}"` : ""}${el.getAttribute("type") ? ` type="${el.getAttribute("type")}"` : ""}> ${el.getAttribute("placeholder") ? `(placeholder "${el.getAttribute("placeholder")}")` : "(no placeholder either)"}`);
}

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => { document.body.innerHTML = ""; });

// Every screen, its fixture, and the number of fields that fixture must produce. The floor is
// what keeps a green run meaningful: without it, an API shape change that makes a render bail
// early leaves a screen with nothing to inspect, and "no unnamed fields" is trivially true.
// Two screens legitimately have none -- they are here so that the day they gain one, it is
// already covered.
const SCREENS: [string, number, () => Promise<void>][] = [
  ["sign in", 1, async () => {
    await mount();
    stubApi({ "/session": { setupReady: true, setup: true, authed: false } });
    await import("../app");
    await new Promise((r) => setTimeout(r, 0));
  }],
  ["wizard: secret", 0, /* no fields by design: it polls for a secret */ async () => {
    await mount(); stubApi();
    (await import("../wizard")).renderSecret(SELF_HOST as never);
  }],
  ["wizard: claim", 2, async () => {
    await mount(); stubApi();
    (await import("../wizard")).renderClaim(SELF_HOST as never);
  }],
  // The first run on Projects: its step 1 is the shared connect form.
  ["projects first run", 1, async () => {
    await mount(); stubApi({ "/integrations": {}, "/projects": { projects: [] } });
    await (await import("../panel")).renderPanel(SELF_HOST as never);
  }],
  ["projects list", 0, /* no fields by design: it is a list */ async () => {
    await mount(); stubApi({ entitlements: { maxProjects: 3 }, "/projects": { projects: [PROJECT] } });
    await (await import("../panel")).renderPanel(SELF_HOST as never);
  }],
  // The project page. Minimums are the named fields each renders: new is id, name, one site
  // address, three tracker radios, three Connection selects (one per tracker, so each tracker has
  // a key), nine destination fields, four mode radios, the access key pair, three default tags of
  // two inputs each, the color, the consent box and the badge box (33); edit drops the id and two
  // tags (28). The edit fixture is served as the list the page reads: keyed by "/projects/acme" it
  // never matches, and the page renders a blank project. "/teams" comes first: "/integrations" would
  // also match its URL. Covers: every field on both pages has a name that survives content.
  ["new project", 33, async () => {
    await mount(); stubApi({ entitlements: { maxProjects: 3 }, "/teams": { teams: [] }, "/integrations": KEYS });
    await (await import("../project-page")).renderProjectPage(SELF_HOST as never, null);
  }],
  ["edit project", 28, async () => {
    await mount(); stubApi({ entitlements: { maxProjects: 3, theming: true }, "/teams": { teams: [] }, "/integrations": KEYS, "/projects": { projects: [PROJECT] } });
    await (await import("../project-page")).renderProjectPage(SELF_HOST as never, "acme");
  }],
  ["integrations", 3, async () => {
    await mount(); stubApi({ "/integrations": {}, "/projects": { projects: [] } });
    await (await import("../panel")).renderIntegrations(SELF_HOST as never);
  }],
];

describe("every form field has a name", () => {
  it.each(SCREENS)("%s", async (_name, _min, render) => {
    await render();
    expect(unnamed(), "a screen reader announces these as blank, and clicking their label focuses nothing").toEqual([]);
  });
});

// A guard on the guard. If a fixture stops producing fields -- an API shape changes, a render
// throws and is swallowed -- every screen above passes by having nothing to check.
describe("the screens above actually rendered their forms", () => {
  it.each(SCREENS)("%s", async (_name, min, render) => {
    await render();
    expect(document.querySelectorAll(FIELDS).length, "fewer fields than this fixture is supposed to produce, so the check above inspected less than it claims")
      .toBeGreaterThanOrEqual(min);
  });
});

describe("password fields", () => {
  // Not cosmetic: without autocomplete a password manager cannot reliably offer to fill or save,
  // which pushes people toward passwords they can retype from memory.
  it("tell the browser what they are", async () => {
    for (const [name, , render] of SCREENS) {
      await render();
      for (const el of document.querySelectorAll<HTMLInputElement>('input[type="password"]')) {
        expect(el.getAttribute("autocomplete"), `${name}: #${el.id} has no autocomplete`).toBeTruthy();
      }
    }
  });
});
