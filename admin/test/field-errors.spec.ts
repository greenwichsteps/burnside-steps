// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { say, fail, markInvalid, clearInvalid } from "../status";

/**
 * A message is a `.ds-message`, never a badge; an error that belongs to a field
 * is shown on that field and given back on the next keystroke.
 *
 * Covers: a field-named failure focuses the field; a failure that names no usable field focuses the
 * pressed control and says the text in the message region; the text is escaped.
 *
 * Every negative case carries a control that proves the path under test actually ran (the message
 * text is present, or the hint text changed), so "no aria-invalid" cannot pass because nothing ran.
 */

const field = () => document.getElementById("f") as HTMLInputElement;
const wrapper = () => document.getElementById("w") as HTMLElement;
const hint = () => document.getElementById("f-hint");

function build(opts: { hint?: boolean; describedby?: string; ds?: boolean } = {}) {
  const ds = opts.ds ?? true;
  document.body.innerHTML = `
    <div id="w" ${ds ? 'class="ds-field"' : ""}>
      <label for="f">Field</label>
      <input id="f" ${opts.describedby ? `aria-describedby="${opts.describedby}"` : ""}>
      ${opts.hint ? '<p class="ds-help" data-field-hint id="f-hint">Explains f.</p>' : ""}
    </div>
    <button id="ctl">Save</button>
    <div id="m" role="status"></div>`;
}
const msg = () => document.getElementById("m")!;
const input = (el: HTMLElement) => el.dispatchEvent(new Event("input", { bubbles: true }));
const WHERE = { token: "tok", fields: { tok: "f" } };

beforeEach(() => build({ hint: true }));

describe("markInvalid / clearInvalid", () => {
  it("puts the sentence on the field and says it is invalid", () => {
    expect(markInvalid(field(), "Bad.")).toBe(true);
    expect(wrapper().hasAttribute("data-invalid")).toBe(true);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(hint()!.textContent).toBe("Bad.");
    expect((field().getAttribute("aria-describedby") ?? "").split(/\s+/)).toContain("f-hint");
  });

  it("gives the explanation back on the next keystroke", () => {
    markInvalid(field(), "Bad.");
    expect(hint()!.textContent).toBe("Bad."); // control: it was changed first
    input(field());
    expect(hint()!.textContent).toBe("Explains f.");
    expect(field().hasAttribute("aria-invalid")).toBe(false);
    expect(wrapper().hasAttribute("data-invalid")).toBe(false);
  });

  it("creates a hint when the field has none, and removes it again", () => {
    build({});
    markInvalid(field(), "Bad.");
    expect(document.querySelectorAll("[data-field-hint]").length).toBe(1); // control
    expect(hint()!.textContent).toBe("Bad.");
    input(field());
    expect(document.querySelectorAll("[data-field-hint]").length).toBe(0);
    expect(field().getAttribute("aria-describedby")).toBe(null);
  });

  it("restores a preset aria-describedby", () => {
    build({ describedby: "other" });
    markInvalid(field(), "Bad.");
    expect(field().getAttribute("aria-describedby")).toBe("other f-hint"); // control
    clearInvalid(field());
    expect(field().getAttribute("aria-describedby")).toBe("other");
    expect(document.querySelectorAll("[data-field-hint]").length).toBe(0);
  });

  it("replaces rather than stacks a second error", () => {
    markInvalid(field(), "One.");
    markInvalid(field(), "Two.");
    expect(document.querySelectorAll("[data-field-hint]").length).toBe(1);
    expect(hint()!.textContent).toBe("Two.");
    expect(field().getAttribute("aria-describedby")).toBe("f-hint");
    input(field());
    expect(hint()!.textContent).toBe("Explains f."); // original, not "One."
  });

  it("a manual clear removes the listener, so a later mark does not stack one", () => {
    const w = wrapper();
    const live = new Set<unknown>();
    const add = w.addEventListener.bind(w);
    const rem = w.removeEventListener.bind(w);
    w.addEventListener = ((t: string, fn: unknown, o?: unknown) => { if (t === "input") live.add(fn); add(t, fn as never, o as never); }) as never;
    w.removeEventListener = ((t: string, fn: unknown, o?: unknown) => { if (t === "input") live.delete(fn); rem(t, fn as never, o as never); }) as never;
    markInvalid(field(), "One.");
    expect(live.size).toBe(1); // control: the spy sees registrations
    clearInvalid(field());
    markInvalid(field(), "Two.");
    expect(live.size).toBe(1);
    expect(hint()!.textContent).toBe("Two.");
  });

  it("returns false for a field outside .ds-field", () => {
    build({ ds: false });
    expect(markInvalid(field(), "Bad.")).toBe(false);
    expect(field().hasAttribute("aria-invalid")).toBe(false);
    expect(field().hasAttribute("aria-describedby")).toBe(false);
    expect(document.querySelectorAll("[data-field-hint]").length).toBe(0);
    expect(wrapper().hasAttribute("data-invalid")).toBe(false);
  });
});

describe("fail", () => {
  it("shows a mapped, focusable field's error on the field and leaves the message empty", () => {
    say(msg(), "danger", "Stale from the last attempt."); // must be cleared, not merely never written
    expect(msg().textContent).not.toBe("");
    fail(msg(), "Bad token.", { ...WHERE, control: document.getElementById("ctl") });
    expect(document.activeElement).toBe(field());
    expect(hint()!.textContent).toBe("Bad token.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(msg().textContent).toBe("");
  });

  it("a field that already has focus: the sentence is in the live region as hidden text only", () => {
    field().focus();
    expect(document.activeElement).toBe(field()); // control: focus() cannot move anything
    fail(msg(), "Bad token.", { ...WHERE, control: document.getElementById("ctl") });
    expect(hint()!.textContent).toBe("Bad token.");
    expect(msg().querySelector(".app-sr-only")?.textContent).toBe("Bad token.");
    expect(msg().querySelector(".ds-message")).toBe(null);
    input(field());
    expect(msg().textContent).toBe(""); // clearing the error clears the hidden copy
  });

  it("a field that did not have focus: focus moves and the region stays empty", () => {
    (document.getElementById("ctl") as HTMLElement).focus();
    fail(msg(), "Bad token.", { ...WHERE, control: document.getElementById("ctl") });
    expect(document.activeElement).toBe(field());
    expect(hint()!.textContent).toBe("Bad token."); // control: the field path ran
    expect(msg().textContent).toBe("");
    expect(msg().querySelector(".app-sr-only")).toBe(null);
  });

  it("keeps the message for a mapped field that is not on a .ds-field", () => {
    build({ ds: false });
    fail(msg(), "Bad token.", { ...WHERE, control: document.getElementById("ctl") });
    expect(document.activeElement).toBe(field());
    expect(msg().querySelector(".ds-message--danger")?.textContent).toBe("Bad token.");
    expect(field().hasAttribute("aria-invalid")).toBe(false);
  });

  it("falls back to the message and the control when the field cannot take focus", () => {
    wrapper().style.display = "none";
    field().disabled = true; // jsdom does not model display:none; a disabled field is what focus() refuses
    fail(msg(), "Bad token.", { ...WHERE, control: document.getElementById("ctl") });
    expect(msg().querySelector(".ds-message--danger")?.textContent).toBe("Bad token."); // control: the failure path ran
    expect(document.activeElement).toBe(document.getElementById("ctl"));
    expect(field().hasAttribute("aria-invalid")).toBe(false);
    expect(wrapper().hasAttribute("data-invalid")).toBe(false);
  });

  it("an unmapped token says it in the message and focuses the control", () => {
    fail(msg(), "Server error.", { token: "other", fields: { tok: "f" }, control: document.getElementById("ctl") });
    expect(msg().querySelector(".ds-message--danger")?.textContent).toBe("Server error.");
    expect(document.activeElement).toBe(document.getElementById("ctl"));
    expect(field().hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("say", () => {
  it("renders a message, never a badge", () => {
    const m = msg();
    say(m, "success", "Saved.");
    expect(m.querySelector(".ds-message.ds-message--success")?.textContent).toBe("Saved.");
    expect(m.querySelector(".ds-badge")).toBe(null);
    say(m, "danger", "<b>x</b>");
    expect(m.querySelector(".ds-message--danger")?.textContent).toBe("<b>x</b>");
    expect(m.querySelector("b")).toBe(null);
  });
});
