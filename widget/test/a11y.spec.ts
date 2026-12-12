import { describe, it, expect, vi } from "vitest";
import { runAxe, AXE_TIMEOUT } from "./helpers/run-axe";
import { Popover } from "../src/popover";
import { Annotator } from "../src/annotator";

// Every test here renders a screen and audits it with axe: slow by nature, and past the
// 5s default when every suite runs at once on a busy machine.
vi.setConfig({ testTimeout: AXE_TIMEOUT });

// The widget's own surface, checked the same way the admin panel is -- see the long note in
// admin/test/a11y.spec.ts for what this class of check can and cannot see.
//
// One rule is disabled here that is not disabled there. `region` requires every piece of content to
// sit inside a landmark, which is a statement about a PAGE. The popover is a fragment: in
// production it lives inside the widget's overlay in a shadow root on somebody else's page, and the
// landmark structure around it is the customer's, not the widget's. Appending it to a bare
// document.body in a test makes that rule fire on a condition that cannot exist in the product.
const RULES = {
  "color-contrast": { enabled: false }, // needs layout; jsdom has none
  region: { enabled: false }, // see above: this is a fragment, not a page
};

describe("widget popover accessibility", () => {
  it("has no axe violations", async () => {
    const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [{ id: "bug", name: "Bug" }] });
    document.body.appendChild(p.el);

    const res = await runAxe(document.body, { resultTypes: ["violations"], rules: RULES });
    const summary = res.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes[0]?.html?.slice(0, 120)}`);
    expect(summary, "this is the surface every one of an operator's end users sees").toEqual([]);
  });

  it("actually inspected the popover", async () => {
    const p = new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [{ id: "bug", name: "Bug" }] });
    document.body.appendChild(p.el);
    const res = await runAxe(document.body, { resultTypes: ["violations"], rules: RULES });
    expect(res.passes.reduce((n, r) => n + r.nodes.length, 0)).toBeGreaterThan(5);
  });
});

/**
 * The annotator is the surface BEFORE the popover: an end user reaches the form by placing a pin
 * here, so a reporter who cannot operate this one never sees the one being checked. Run as a whole
 * surface rather than asserting one button, because what matters is that the surface is looked at.
 *
 * This sweep does NOT catch a cancel button named only "✕". axe's `button-name` rule is satisfied
 * by any text content at all, "✕" included, so a name made entirely of a symbol passes every
 * automated rule there is. That is what the sweep below is for.
 */
describe("widget annotator accessibility", () => {
  const annotator = () => {
    const canvas = document.createElement("canvas");
    canvas.width = 100; canvas.height = 100;
    return new Annotator({ canvas, onPin: () => {}, onCancel: () => {} });
  };

  it("has no axe violations", async () => {
    document.body.innerHTML = "";
    document.body.appendChild(annotator().el);
    const res = await runAxe(document.body, { resultTypes: ["violations"], rules: RULES });
    const summary = res.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes[0]?.html?.slice(0, 120)}`);
    expect(summary, "this is the surface a reporter must get through to reach the form").toEqual([]);
  });

  it("actually inspected the annotator", async () => {
    document.body.innerHTML = "";
    document.body.appendChild(annotator().el);
    const res = await runAxe(document.body, { resultTypes: ["violations"], rules: RULES });
    expect(res.passes.reduce((n, r) => n + r.nodes.length, 0)).toBeGreaterThan(3);
  });
});

/**
 * No control is named by a symbol alone, such as a bare "✕" on `.bs-cancel`.
 *
 * Asserted as a property over every control on both surfaces rather than about that one button,
 * because the button is an instance of something a symbol-labeled control will reintroduce the
 * next time one is added, and because the automated rules above cannot see it: a name is a name to
 * axe whether or not a person can read it aloud. Screen readers announce "✕" variously as
 * "multiplication x", as "close", or as nothing.
 *
 * A letter is the bar, not a word list: "OK" and "Go" are fine names, and any rule that demands
 * more vocabulary than that is guessing at copy.
 */
describe("every control says what it does in words", () => {
  const controls = (root: ParentNode) =>
    [...root.querySelectorAll<HTMLElement>("button, [role='button'], a[href], input, select, textarea")];
  // A real accessible-name computation, in the order the spec resolves it. Checking aria-label and
  // text content only would report every `<label for=...>` input as anonymous, false positives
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

  const surfaces: [string, () => HTMLElement][] = [
    ["popover", () => new Popover({ onSubmit: () => {}, onCancel: () => {}, tags: [{ id: "bug", name: "Bug" }] }).el],
    ["annotator", () => {
      const canvas = document.createElement("canvas");
      canvas.width = 100; canvas.height = 100;
      return new Annotator({ canvas, onPin: () => {}, onCancel: () => {} }).el;
    }],
  ];

  it.each(surfaces)("%s names no control with symbols alone", (_name, build) => {
    document.body.innerHTML = "";
    document.body.appendChild(build());
    const wordless = controls(document.body)
      .filter((el) => !/\p{Letter}/u.test(accessibleName(el)))
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} => ${JSON.stringify(accessibleName(el).trim())}`);
    expect(wordless, "a control whose entire name is punctuation").toEqual([]);
  });
});
