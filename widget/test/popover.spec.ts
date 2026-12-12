import { describe, it, expect, vi } from "vitest";
import { Popover, type PopoverValues, type PopoverOptions } from "../src/popover";
import { FAILURE_REASONS } from "../src/submit";

function make(over: Partial<PopoverOptions> = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const p = new Popover({ onSubmit, onCancel, tags: [], ...over });
  document.body.appendChild(p.el);
  return { p, onSubmit, onCancel };
}
const q = <T extends HTMLElement = HTMLElement>(p: Popover, sel: string) => p.el.querySelector(sel) as T;

const TWO_TAGS = [{ id: "bug", name: "Bug" }, { id: "chk", name: "Checkout" }];
const COLORED_TAGS = [{ id: "bug", name: "Bug", color: "#e11d48" }, { id: "chk", name: "Checkout" }];

describe("Popover", () => {
  it("does not submit without a title, and flags the title", () => {
    const { p, onSubmit } = make();
    q<HTMLButtonElement>(p, ".bs-send").click();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(q(p, ".bs-title").classList.contains("bs-invalid")).toBe(true);
  });

  it("submits title, description, name and multiple selected tags", () => {
    const { p, onSubmit } = make({ tags: TWO_TAGS });
    q<HTMLTextAreaElement>(p, ".bs-title").value = "Broken button";
    q<HTMLTextAreaElement>(p, ".bs-desc").value = "overlaps footer";
    q<HTMLInputElement>(p, ".bs-name").value = "Jane";
    q<HTMLButtonElement>(p, ".bs-tag-add").click(); // expand chips
    q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="bug"]').click();
    q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="chk"]').click();
    q<HTMLButtonElement>(p, ".bs-send").click();
    expect(onSubmit).toHaveBeenCalledWith({
      title: "Broken button", description: "overlaps footer", reporterName: "Jane", tags: ["bug", "chk"],
    } satisfies PopoverValues);
  });

  it("tags are opt-in: chips are hidden until ＋ Tag is tapped", () => {
    const { p } = make({ tags: TWO_TAGS });
    expect(p.el.querySelector(".bs-tag-chip")).toBeNull();
    q<HTMLButtonElement>(p, ".bs-tag-add").click();
    expect(p.el.querySelectorAll(".bs-tag-chip")).toHaveLength(2);
  });

  it("clicking both chips marks both .on independently", () => {
    const { p } = make({ tags: TWO_TAGS });
    q<HTMLButtonElement>(p, ".bs-tag-add").click();
    const bug = q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="bug"]');
    const chk = q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="chk"]');
    bug.click();
    chk.click();
    expect(bug.classList.contains("on")).toBe(true);
    expect(chk.classList.contains("on")).toBe(true);
  });

  it("re-tapping a selected chip clears just that chip (stays multi-select)", () => {
    const { p, onSubmit } = make({ tags: TWO_TAGS });
    q<HTMLTextAreaElement>(p, ".bs-title").value = "x";
    q<HTMLButtonElement>(p, ".bs-tag-add").click();
    const bug = q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="bug"]');
    const chk = q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="chk"]');
    bug.click();
    chk.click();
    bug.click(); // toggle bug back off; chk stays selected
    expect(bug.classList.contains("on")).toBe(false);
    expect(chk.classList.contains("on")).toBe(true);
    q<HTMLButtonElement>(p, ".bs-send").click();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ tags: ["chk"] }));
  });

  it("a chip whose tag has a color renders a swatch carrying that color; a colorless tag renders none", () => {
    const { p } = make({ tags: COLORED_TAGS });
    q<HTMLButtonElement>(p, ".bs-tag-add").click();
    const bug = q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="bug"]');
    const chk = q<HTMLButtonElement>(p, '.bs-tag-chip[data-tag="chk"]');
    const swatch = bug.querySelector<HTMLElement>(".bs-tag-swatch");
    expect(swatch).not.toBeNull();
    expect(swatch!.style.backgroundColor).toBe("rgb(225, 29, 72)"); // #e11d48
    expect(chk.querySelector(".bs-tag-swatch")).toBeNull();
  });

  it("empty vocabulary renders no tag control at all", () => {
    const { p } = make({ tags: [] });
    expect(p.el.querySelector(".bs-tag-add")).toBeNull();
    expect(p.el.querySelector(".bs-tag-chip")).toBeNull();
  });

  it("submits an empty tags array when nothing is selected", () => {
    const { p, onSubmit } = make({ tags: TWO_TAGS });
    q<HTMLTextAreaElement>(p, ".bs-title").value = "x";
    q<HTMLButtonElement>(p, ".bs-send").click();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ tags: [] }));
  });

  it("prefills a remembered reporter name", () => {
    const { p } = make({ reporterName: "Ada" });
    expect(q<HTMLInputElement>(p, ".bs-name").value).toBe("Ada");
  });

  it("keeps typed values after setError and offers Submit again", () => {
    const { p } = make();
    q<HTMLTextAreaElement>(p, ".bs-title").value = "keep me";
    p.setError();
    expect(q<HTMLTextAreaElement>(p, ".bs-title").value).toBe("keep me");
    expect(q(p, ".bs-status").textContent).toContain("Try again");
    expect(q(p, ".bs-send").textContent).toBe("Submit again");
  });

  it("setSending locks the card and shows Submitting on the button", () => {
    const { p } = make();
    p.setSending();
    // aria-disabled, not disabled: disabling the focused button drops focus to the host page, and
    // a failure never gives it back. Presses are ignored instead (next test).
    expect(q<HTMLButtonElement>(p, ".bs-send").getAttribute("aria-disabled")).toBe("true");
    expect(q<HTMLButtonElement>(p, ".bs-send").disabled, "disabled drops focus to the host page").toBe(false);
    expect(q(p, ".bs-send").textContent).toContain("Submitting");
    expect(p.el.classList.contains("bs-sending")).toBe(true);
  });

  // The form stays, with no link to the filed issue, and the button reads Submitted and locks.
  it("setDone keeps the popover and turns Send into a disabled 'Submitted'", () => {
    const { p } = make();
    p.setSending();
    p.setDone();
    expect(q(p, ".bs-title")).toBeTruthy();
    expect(q(p, ".bs-send").textContent).toBe("Submitted");
    expect(q<HTMLButtonElement>(p, ".bs-send").disabled).toBe(true);
    expect(p.el.classList.contains("bs-sending")).toBe(false);
    expect(p.el.querySelector("a")).toBeNull();
  });

  // Nothing can be edited or resent during the moment between success and the popover closing.
  it("setDone disables every field, tag control and Send, but not Close or the thumbnail", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 80; canvas.height = 60;
    const { p, onSubmit } = make({ tags: TWO_TAGS, screenshot: canvas, pin: { xPct: 0.5, yPct: 0.5 } });
    q<HTMLTextAreaElement>(p, ".bs-title").value = "Broken";
    p.setDone();
    const live = [...p.el.querySelectorAll<HTMLElement>("input, textarea, button")]
      .filter((e) => !(e as HTMLInputElement).disabled && !e.classList.contains("bs-pop-close") && !e.classList.contains("bs-pop-thumb"));
    expect(live.map((e) => e.className)).toEqual([]);
    expect(q<HTMLButtonElement>(p, ".bs-pop-close").disabled).toBe(false);
    expect(q<HTMLButtonElement>(p, ".bs-pop-thumb").disabled).toBe(false);
    q(p, ".bs-title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Success is announced, politely. The error region stays role=alert (assertive), so a success
  // must not land in it.
  it("announces success in a polite status region, never in the assertive alert", () => {
    const { p } = make();
    const live = q(p, ".bs-notice");
    expect(live.getAttribute("role")).toBe("status");
    p.setDone();
    expect(live.textContent).toBe("Feedback submitted");
    expect(q(p, ".bs-status").textContent).toBe("");
    expect(q(p, ".bs-status").getAttribute("role")).toBe("alert");
  });

  // The plain success is announced, but the button already says it, so it is hidden.
  it("keeps 'Feedback submitted' visually hidden but every other notice visible", () => {
    const { p } = make();
    p.setDone();
    expect(q(p, ".bs-notice").classList.contains("bs-vh")).toBe(true);
    const states: Parameters<Popover["setDone"]>[] = [[false, "size"], [false, "storage"], [false, "other"], [true, false]];
    for (const args of states) {
      p.setDone(...args);
      expect(q(p, ".bs-notice").classList.contains("bs-vh"), `setDone(${args.join(", ")}) is hidden`).toBe(false);
    }
  });

  // A demo that claims something was filed is a lie the visitor cannot check.
  it("setDone in dry-run says nothing was filed", () => {
    const { p } = make();
    p.setDone(true);
    expect(q(p, ".bs-notice").textContent).toBe("Demo only. Nothing was filed.");
  });

  // The report WAS filed, so this is success that admits the screenshot is missing.
  it("setDone admits when the screenshot was dropped", () => {
    const { p } = make();
    p.setDone(false, "size");
    expect(q(p, ".bs-notice").textContent).toBe("Submitted without the screenshot: it was too large to attach.");
  });

  // dryRun wins over the dropped-screenshot wording.
  it("setDone prefers the dry-run wording over the dropped-screenshot wording", () => {
    const { p } = make();
    p.setDone(true, "size");
    expect(q(p, ".bs-notice").textContent).toBe("Demo only. Nothing was filed.");
  });

  // Size and storage drops read differently.
  it("explains a size drop and a storage drop differently", () => {
    const { p } = make();
    p.setDone(false, "size");
    const sizeText = q(p, ".bs-notice").textContent!;
    p.setDone(false, "storage");
    const storageText = q(p, ".bs-notice").textContent!;
    expect(sizeText).toMatch(/it was too large/i);
    expect(storageText).not.toMatch(/too large/i);
    // As specific as possible, so the storage case says it's the site's storage.
    expect(storageText).toBe("Submitted without the screenshot: this site can't store more screenshots right now.");
    p.setDone(false, "other");
    expect(q(p, ".bs-notice").textContent, "a drop for any other reason names none").toBe("Submitted without the screenshot.");
  });

  it("says nothing about the screenshot on a clean send", () => {
    const { p } = make();
    p.setDone(false, false);
    expect(q(p, ".bs-notice").textContent).toBe("Feedback submitted");
    expect(p.el.textContent).not.toMatch(/screenshot/i);
  });

  // An open large view cannot survive success: it would hide the notice, get its close button
  // disabled, and keep the rest of the popover inert.
  it("setDone dismisses an open screenshot view first, restoring inert and focus", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 80; canvas.height = 60;
    const { p } = make({ screenshot: canvas, pin: { xPct: 0.5, yPct: 0.5 } });
    q<HTMLButtonElement>(p, ".bs-pop-thumb").click();
    expect(q(p, ".bs-viewer")).toBeTruthy();
    expect(p.el.querySelectorAll("[inert]").length).toBeGreaterThan(0);
    p.setDone(false, "size");
    expect(p.el.querySelector(".bs-viewer")).toBeNull();
    expect(p.el.querySelectorAll("[inert]").length).toBe(0);
    expect(document.activeElement).toBe(p.el);
    expect(q(p, ".bs-notice").classList.contains("bs-vh")).toBe(false);
  });

  // Focus must stay inside the popover: the disabled Send cannot hold it in every browser.
  it("setDone leaves focus on the popover root, not <body>", () => {
    const { p } = make();
    q<HTMLTextAreaElement>(p, ".bs-title").focus();
    p.setDone();
    expect(p.el.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(p.el);
  });

  it("pressing Enter in the title submits", () => {
    const { p, onSubmit } = make();
    q<HTMLTextAreaElement>(p, ".bs-title").value = "Broken button";
    q(p, ".bs-title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ title: "Broken button" }));
  });

  it("pressing Enter while sending (Send aria-disabled) does not double-submit", () => {
    const { p, onSubmit } = make();
    q<HTMLTextAreaElement>(p, ".bs-title").value = "Broken button";
    p.setSending();
    q(p, ".bs-title").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("the close button triggers onCancel", () => {
    const { p, onCancel } = make();
    q<HTMLButtonElement>(p, ".bs-pop-close").click();
    expect(onCancel).toHaveBeenCalled();
  });

  it("renders a screenshot thumbnail with a pin when provided, and omits it otherwise", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 80; canvas.height = 60;
    const { p } = make({ screenshot: canvas, pin: { xPct: 0.5, yPct: 0.5 } });
    expect(p.el.querySelector(".bs-pop-thumb")).toBeTruthy();
    expect(p.el.querySelector(".bs-pop-thumb-pin")).toBeTruthy();

    const { p: p2 } = make();
    expect(p2.el.querySelector(".bs-pop-thumb")).toBeNull();
  });

  // No tracker is named. Naming one would tell every reporter their feedback went to Linear, say,
  // whichever tracker the project actually files into.
  it("setDone names no third-party tracker", () => {
    const { p } = make();
    p.setDone();
    expect(q(p, ".bs-notice").textContent).toBe("Feedback submitted");
    expect(p.el.textContent).not.toMatch(/linear|github|gitlab/i);
  });

  it("setError with no reason uses the transient failure's copy", () => {
    const { p } = make();
    p.setError();
    expect(p.el.textContent).toContain("Couldn't submit. Try again.");
  });

  // setError takes a reason rather than a free-text message, and a reason gets its own sentence.
  it("setError renders the given reason's sentence instead of the default", () => {
    const { p } = make();
    p.setError("rate-limited");
    expect(p.el.textContent).toContain("Wait a minute");
    expect(p.el.textContent).not.toContain("Couldn't submit. Try again.");
  });

  // Only user-facing text reaches the DOM, so this catches em dashes in copy
  // without tripping over the many em dashes in this package's comments.
  // Bound worth knowing: it covers the states rendered below, not every string
  // the widget can produce.
  it("renders no em dash in any popover state", () => {
    const states: Array<(p: Popover) => void> = [
      () => {},
      (p) => p.setSending(),
      // No argument: the default reason.
      (p) => p.setError(),
      // Every failure reason renders its own sentence, so each is a state of its own.
      ...FAILURE_REASONS.map((r) => (p: Popover) => p.setError(r)),
      (p) => p.setDone(),
      (p) => p.setDone(true),
      // The dropped-screenshot states render their own sentences, so a clean setDone() proves
      // nothing about them.
      (p) => p.setDone(false, "size"),
      (p) => p.setDone(false, "storage"),
      (p) => p.setDone(false, "other"),
    ];
    for (const [i, apply] of states.entries()) {
      const { p } = make();
      apply(p);
      expect(p.el.textContent ?? "", `state ${i} contains an em dash`).not.toContain("—");
    }
  });
});
