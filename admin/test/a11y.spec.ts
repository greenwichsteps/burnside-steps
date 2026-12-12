import { describe, it, expect, vi, afterEach } from "vitest";
import { runAxe, AXE_TIMEOUT } from "./helpers/run-axe";

// Every test here renders a screen and audits it with axe: slow by nature, and past the
// 5s default when every suite runs at once on a busy machine.
vi.setConfig({ testTimeout: AXE_TIMEOUT });

// What this DOES catch: structural and labeling violations -- missing accessible names, invalid
// ARIA, controls that expose the wrong role, content outside a landmark. That class can make a
// surface unusable without a mouse, and this fails the build on it.
//
// What it does NOT catch, stated so nobody reads a green run as more than it is:
//   - anything needing layout. jsdom computes none, so contrast, target size and reflow cannot run.
//     `color-contrast` is disabled explicitly rather than left to fail obscurely inside jsdom's
//     unimplemented canvas.
//   - the absence of a BEST PRACTICE. axe reports violations, not omissions: a missing
//     aria-invalid or a focus-restoration defect is invisible here. Hand-written assertions cover
//     them instead: aria-invalid in field-errors.spec.ts, focus restoration in panel-a11y.spec.ts.
//
// browser/panel-layout.browser.ts runs axe in Chromium, contrast included.
const SELF_HOST = {
  apiBase: "/admin/api",
  tabs: [],
  signOut: () => {},
  buildSnippet: (projectId: string) => `<script data-project="${projectId}"></script>`,
};

afterEach(() => vi.unstubAllGlobals());

/**
 * Each screen of the panel and the setup wizard's two screens, rendered and run. The list is
 * written by hand, so the first test below holds it to every screen panel.ts and wizard.ts export:
 * a screen added there fails until it is added here. Sign-in and the unreachable screen are swept
 * in Chromium by the browser suite.
 */
const RULES = { "color-contrast": { enabled: false } };
const API = (u: unknown) => new Response(JSON.stringify(
  String(u).includes("entitlements") ? { maxProjects: 3 }
    : String(u).includes("/shots") ? { shots: [], truncated: false }
    : String(u).includes("/integrations") ? { linear: { connections: [] } }
    : { projects: [] }), { status: 200 });

const KEYED_LINEAR = {
  id: "acme", name: "Acme", origins: ["https://acme.test", "https://www.acme.test"], mode: "key", accessKey: "k".repeat(16),
  keyParam: "invite", destination: { kind: "linear", teamId: "T1", projectId: "P1" }, tags: [{ id: "bug", name: "Bug", color: "#ff0000" }],
};

const screens: [string, (m: typeof import("../panel"), w: typeof import("../wizard")) => unknown][] = [
  ["projects", (m) => m.renderPanel(SELF_HOST as never)],
  // The project page, new and edited. The edit is a keyed Linear project, so the access key fields
  // are shown and inspected; its fetch is stubbed here because API serves no project.
  ["project page (new)", (m) => m.renderProjectPage(SELF_HOST as never, null)],
  ["project page (edit, key mode)", (m) => {
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => String(u).includes("/projects")
      ? new Response(JSON.stringify({ projects: [KEYED_LINEAR] }), { status: 200 })
      : API(u)));
    return m.renderProjectPage(SELF_HOST as never, "acme");
  }],
  ["integrations", (m) => m.renderIntegrations(SELF_HOST as never)],
  ["screenshots", (m) => m.renderScreenshots(SELF_HOST as never)],
  ["wizard: secret", (_m, w) => w.renderSecret(SELF_HOST as never)],
  ["wizard: claim", (_m, w) => w.renderClaim(SELF_HOST as never)],
  // The first run is "projects" above (empty projects, no tracker), which this sweep and the
  // heading-order check below inspect.
];

describe("every screen an operator can reach", () => {
  it("the list renders every screen panel.ts and wizard.ts export", async () => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    // renderStart picks one of the others by the address, so it is not a screen of its own.
    const exported = [...Object.keys(await import("../panel")), ...Object.keys(await import("../wizard"))]
      .filter((k) => k.startsWith("render") && k !== "renderStart");
    expect(exported, "control: no screen found, so this holds the list to nothing").toEqual(expect.arrayContaining(["renderPanel", "renderSecret"]));
    const listed = screens.map(([, render]) => String(render)).join("\n");
    expect(exported.filter((k) => !listed.includes(`.${k}(`)), "screens the sweeps in this file never render").toEqual([]);
  });

  it.each(screens)("%s has no axe violations", async (name, render) => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => API(u)));
    await render(await import("../panel"), await import("../wizard"));

    const res = await runAxe(document.body, { resultTypes: ["violations"], rules: RULES });
    const summary = res.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes[0]?.html?.slice(0, 120)}`);
    expect(summary, `${name}: fix it, or disable the rule here with a reason it cannot apply`).toEqual([]);
    // A guard on the guard: a render that threw would report clean forever. axe counts the nodes it
    // inspected, so a screen that failed to render shows as a near-empty pass.
    expect(res.passes.reduce((n, r) => n + r.nodes.length, 0), `${name} rendered almost nothing`).toBeGreaterThan(3);
  });
});

/**
 * The part axe cannot see. A screen whose ONLY heading is an `<h3>` passes the sweep above: axe's
 * `heading-order` rule compares each heading to the previous one, and with no previous one there
 * is nothing to skip. `page-has-heading-one` is a best-practice rule, and axe reports violations
 * rather than omissions.
 *
 * So the level of the FIRST heading has to be asserted directly, over the same hand-held list as
 * the sweep above.
 */
describe("every screen starts its outline at the top", () => {
  const levels = () => [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((h) => Number(h.tagName[1]));

  it.each(screens)("%s opens with an h1 and skips no level", async (name, render) => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => API(u)));
    await render(await import("../panel"), await import("../wizard"));

    const found = levels();
    expect(found.length, `${name} has no heading at all`).toBeGreaterThan(0);
    // No serif in the app: an in-shell screen's headings are the pagehead's sans title and card
    // titles, never the kit's display classes. The wizard is not in the shell. `.ds-app` being
    // present is the control, so a screen that left the shell cannot pass this vacuously.
    if (!name.startsWith("wizard:")) {
      expect(document.querySelector(".ds-app"), `${name} did not render the shell`).toBeTruthy();
      expect(document.querySelector(".ds-app .ds-h1, .ds-app .ds-h2, .ds-app .ds-display"), `${name} renders a serif heading`).toBeNull();
    }
    expect(found[0], `${name} opens at h${found[0]}, so its top-level heading is a subheading`).toBe(1);
    const skips = found.slice(1)
      .map((lvl, i) => (lvl - found[i]! > 1 ? `h${found[i]} then h${lvl}` : null))
      .filter(Boolean);
    expect(skips, `${name} skips a heading level`).toEqual([]);
  });
});

/**
 * A bare "✕" button is not caught above: axe's `button-name` rule is satisfied by any text content
 * at all, so a control named entirely with a glyph passes every automated rule there is. Screen
 * readers announce "✕" as "multiplication x", as "close", or as nothing.
 *
 * The mirror of widget/test/a11y.spec.ts's sweep, deliberately duplicated rather than shared: the
 * two suites run in different environments against different DOMs, and a shared helper would have
 * to be a package neither of them wants to depend on.
 */
describe("every control in the panel says what it does in words", () => {
  // A real accessible-name computation, in the order the spec resolves it. Checking aria-label and
  // text content only would report every `<label for=...>` input as anonymous: false positives
  // "fixed" by adding aria-labels that override perfectly good visible labels. A check that is
  // wrong about what it is measuring produces worse code than no check.
  const accessibleName = (el: HTMLElement): string => {
    const byId = el.getAttribute("aria-labelledby");
    if (byId) return byId.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const labeled = el as HTMLInputElement;
    if (labeled.labels?.length) return [...labeled.labels].map((l) => l.textContent ?? "").join(" ");
    return el.getAttribute("title") ?? el.textContent ?? "";
  };

  it.each(screens)("%s names no control with symbols alone", async (name, render) => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => API(u)));
    await render(await import("../panel"), await import("../wizard"));

    const wordless = [...document.querySelectorAll<HTMLElement>("button, [role='button'], a[href], input, select, textarea")]
      .filter((el) => !/\p{Letter}/u.test(accessibleName(el)))
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} => ${JSON.stringify(accessibleName(el).trim())}`);
    expect(wordless, `${name}: a control whose entire name is punctuation`).toEqual([]);
  });
});

/**
 * Labels identical across rows, such as `aria-label="Tag name"` on every tag row, have a
 * screen-reader user moving between five tags hear the same two labels five times with nothing
 * saying which tag they are editing.
 */
describe("repeated rows are told apart", () => {
  it("gives every tag row's controls a distinct name", async () => {
    const { tagRowsHtml } = await import("../panel");
    document.body.innerHTML = tagRowsHtml([
      { id: "bug", name: "Bug" }, { id: "ux", name: "UX" }, { id: "", name: "" },
    ]);
    const names = [...document.querySelectorAll<HTMLElement>("input, button")]
      .map((el) => el.getAttribute("aria-label") ?? el.textContent ?? "");
    expect(names.length).toBe(9);
    expect(new Set(names).size, `two controls share a name: ${JSON.stringify(names)}`).toBe(names.length);
  });

  /**
   * A blank new row has no name to be identified by, and is the row a person is most likely to be
   * standing on. Position is what is left, and it is stable while they type into it.
   *
   * Asserted as "names its position", not as "has letters in it": dropping the fallback entirely
   * leaves `aria-label="Remove "`, which has a letter, is still unique among the rows, and tells a
   * screen-reader user nothing about what they are about to delete.
   */
  it("names the controls of a row that has no tag name yet", async () => {
    const { tagRowsHtml } = await import("../panel");
    document.body.innerHTML = tagRowsHtml([{ id: "bug", name: "Bug" }, { id: "", name: "" }]);
    const blank = document.querySelectorAll(".tag-row")[1]!;
    for (const el of blank.querySelectorAll<HTMLElement>("input, button")) {
      const label = el.getAttribute("aria-label") ?? "";
      expect(label, "an unnamed row's control is anonymous too").toMatch(/\p{Letter}/u);
      expect(label, `"${label}" does not say which row it belongs to`).toMatch(/\b2\b/);
    }
  });
});
