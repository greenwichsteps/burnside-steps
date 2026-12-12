import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Popover, type PopoverOptions } from "../src/popover";
import { STYLES } from "../src/styles";

// Three ways the popover's two text fields would hide what the reporter wrote without the
// mechanisms below, measured in a browser with a 121-character title and a 126-character
// description:
//
//   title  maxlength 120, scrollWidth 1117 against clientWidth 310, no counter, no visible
//          label -- the reporter cannot see where their sentence was cut
//   title  right edge 477 against a thumbnail starting at 435: a 42x17px overlap, so a long
//          title runs underneath the screenshot preview
//   desc   rows=2, scrollHeight 57 against clientHeight 40, resize: none -- 17px hidden with no
//          way to see it, on a field that accepts 5000 characters
//
// jsdom cannot see any of that, so these assert the mechanisms and the layout is verified in a
// browser.

const open = (over: Partial<PopoverOptions> = {}) => {
  const p = new Popover({ tags: [], onSubmit: vi.fn(), onCancel: vi.fn(), ...over });
  document.body.appendChild(p.el);
  return p;
};
const title = () => document.querySelector<HTMLTextAreaElement>(".bs-title")!;
const desc = () => document.querySelector<HTMLTextAreaElement>(".bs-desc")!;
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

/**
 * jsdom reports scrollHeight 0 for everything, so it has to be modeled. Modeled the way a real
 * textarea behaves, which is the whole point: **scrollHeight never reports LESS than the height
 * already set on the element.** That is the only reason the `height = "auto"` reset exists.
 *
 * A stub that answers a constant would let deleting that reset leave every test green: one that
 * always answers 40 shrinks the box whether or not the code resets it.
 */
const modelScrollHeight = (el: HTMLTextAreaElement) => {
  let content = 40;
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => Math.max(content, parseInt(el.style.height, 10) || 0),
  });
  return (next: number) => { content = next; };
};

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

describe("the title says how much room is left", () => {
  it("shows nothing while the limit is far away", () => {
    open();
    type(title(), "Pricing table header does not stay pinned");
    const counter = document.querySelector(".bs-title-count");
    expect(counter?.textContent ?? "", "a counter on every short title is noise").toBe("");
  });

  it("appears as the limit approaches", () => {
    open();
    type(title(), "x".repeat(100));
    const counter = document.querySelector(".bs-title-count");
    expect(counter, "no counter element at all").toBeTruthy();
    expect(counter!.textContent, "silent at 100 of 120 characters").toMatch(/20/);
  });

  it("counts down to zero at the limit rather than going negative", () => {
    open();
    type(title(), "x".repeat(120));
    expect(document.querySelector(".bs-title-count")!.textContent).toMatch(/\b0\b/);
  });

  it("keeps maxlength as the hard stop", () => {
    open();
    expect(title().maxLength, "the counter replaced the limit instead of explaining it").toBe(120);
  });

  // A counter is useless to someone who cannot see it, and the field has no visible label.
  it("is reachable from the field it describes", () => {
    open();
    const id = document.querySelector(".bs-title-count")!.id;
    expect(id, "the counter has no id to point at").toBeTruthy();
    expect(title().getAttribute("aria-describedby"), "the counter is not associated with the input")
      .toBe(id);
  });

  it("stops describing the field once the title is short again", () => {
    open();
    type(title(), "x".repeat(110));
    expect(document.querySelector(".bs-title-count")!.textContent).not.toBe("");
    type(title(), "short");
    expect(document.querySelector(".bs-title-count")!.textContent, "a stale count left on screen")
      .toBe("");
  });
});

describe("a long title does not run under the thumbnail", () => {
  // The rule is a narrower BOX, not padding: padding moves the text clear and leaves the box under
  // the preview, so clicks on the field's right end hit the preview. Whether every point of
  // the field is clickable is a layout question jsdom cannot answer; test/browser/
  // popover-layout.browser.ts hit-tests it. These pin the rule's shape so a regression to padding
  // fails here too, without a browser.
  const rule = /:has\(\s*\.bs-pop-thumb\s*\)[^{]*\.bs-title\s*\{([^}]*)\}/.exec(STYLES)?.[1] ?? "";

  it("narrows the title when a screenshot preview is present", () => {
    // Scoped to the case that HAS a thumbnail: a popover with no screenshot has nothing in the
    // corner, and narrowing its title for a preview that is not there would be a second defect.
    expect(rule, "no rule scoped to a popover with a preview").not.toBe("");
    expect(rule, "the gutter is padding, which leaves the box under the preview").not.toMatch(/padding-right/);
  });

  it("takes off more than the thumbnail's own width", () => {
    const gutter = /width:\s*calc\(\s*100%\s*-\s*(\d+)px\s*\)/.exec(rule);
    expect(gutter, "no measurable width reduction").toBeTruthy();
    // The preview is 64px wide at right:12px, so it occupies the rightmost 76px. Anything at or
    // below that still overlaps; with no gutter at all a browser measures a 42px overlap.
    expect(Number(gutter![1]), "the gutter is narrower than the preview it must clear").toBeGreaterThan(76);
  });
});

describe("the description shows what was typed into it", () => {
  it("grows past its two starting rows", () => {
    open();
    const d = desc();
    const setContent = modelScrollHeight(d);
    setContent(132);
    type(d, "a description long enough to wrap onto several lines in a narrow card");
    expect(d.style.height, "the box never grows, so 5000 characters live behind a 40px window")
      .toBe("132px");
  });

  it("stops growing, rather than pushing the send button off the card", () => {
    open();
    const d = desc();
    const setContent = modelScrollHeight(d);
    setContent(4000);
    type(d, "x".repeat(5000));
    const h = parseInt(d.style.height, 10);
    expect(h, "an unbounded textarea takes the whole viewport").toBeLessThanOrEqual(200);
    expect(h, "capped so tightly it hides the description again").toBeGreaterThan(80);
  });

  it("scrolls once it stops growing, so nothing is unreachable", () => {
    expect(STYLES, "capped with overflow hidden hides the tail of a long description")
      .toMatch(/\.bs-desc\s*\{[^}]*overflow-y:\s*auto/);
  });

  it("shrinks again when the text is deleted", () => {
    open();
    const d = desc();
    const setContent = modelScrollHeight(d);
    setContent(132);
    type(d, "several lines of text");
    expect(d.style.height).toBe("132px");
    setContent(40);
    type(d, "one");
    expect(parseInt(d.style.height, 10), "the box stays tall after the text is gone")
      .toBeLessThan(60);
  });
});

// The text the reporter selected is shown as a quote they cannot edit, above an empty Details box.
// Prefilling Details would read as text to edit, and would need two rules to undo that: an
// untouched prefill is dropped, and clearing it drops the quote too.
describe("selected text", () => {
  afterEach(() => { document.body.innerHTML = ""; });
  const quoted = () => document.querySelector<HTMLElement>(".bs-quoted");
  const button = (label: RegExp) => [...document.querySelectorAll<HTMLButtonElement>(".bs-popover button")]
    .find((b) => label.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
  const send = (p: Popover, onSubmit: ReturnType<typeof vi.fn>) => {
    type(title(), "Copy is wrong");
    (p.el.querySelector(".bs-send") as HTMLButtonElement).click();
    return onSubmit.mock.calls[0]![0];
  };

  it("shows the selected text as a quote, and leaves Details empty", () => {
    open({ quote: "Words from the page" });
    expect(quoted()!.textContent).toContain("Words from the page");
    expect(desc().value).toBe("");
  });

  it("does not let the quote be edited", () => {
    open({ quote: "Words from the page" });
    expect(quoted()!.querySelector("input, textarea, [contenteditable]")).toBeNull();
    expect(quoted()!.hasAttribute("contenteditable"), "jsdom has no isContentEditable").toBe(false);
  });

  it("sends the quote while it is shown, whatever Details says", () => {
    const onSubmit = vi.fn();
    const p = open({ quote: "Words from the page", onSubmit });
    expect(send(p, onSubmit)).toMatchObject({ quote: "Words from the page", description: "" });
  });

  it("removes the quote with its button, sends none, and moves focus to Details", () => {
    const onSubmit = vi.fn();
    const p = open({ quote: "Words from the page", onSubmit });
    const remove = button(/remove the selected text/i)!;
    remove.focus();
    remove.click();
    expect(quoted()).toBeNull();
    expect(button(/suggest a rewrite/i), "nothing left to rewrite").toBeUndefined();
    expect(document.activeElement).toBe(desc());
    expect(send(p, onSubmit).quote).toBeUndefined();
  });

  it("Suggest a rewrite copies the quote into Details to edit, and focuses it", () => {
    open({ quote: "Words from the page" });
    button(/suggest a rewrite/i)!.click();
    expect(desc().value).toBe("Words from the page");
    expect(document.activeElement).toBe(desc());
    expect(quoted(), "the original stays quoted").not.toBeNull();
  });

  it("Suggest a rewrite goes once used, so a second press cannot paste the text again", () => {
    open({ quote: "Words from the page" });
    button(/suggest a rewrite/i)!.click();
    expect(button(/suggest a rewrite/i)).toBeUndefined();
    expect(desc().value).toBe("Words from the page");
  });

  it("Suggest a rewrite keeps what was already written, after a blank line", () => {
    open({ quote: "Words from the page" });
    type(desc(), "This reads oddly.");
    button(/suggest a rewrite/i)!.click();
    expect(desc().value).toBe("This reads oddly.\n\nWords from the page");
  });

  it("shows the text as text, never as markup", () => {
    open({ quote: '<img src=x onerror="alert(1)">' });
    expect(quoted()!.querySelector("img")).toBeNull();
    expect(quoted()!.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("without selected text, shows no quote and no rewrite control", () => {
    open();
    expect(quoted()).toBeNull();
    expect(button(/suggest a rewrite/i)).toBeUndefined();
    expect(desc().value).toBe("");
  });
});
