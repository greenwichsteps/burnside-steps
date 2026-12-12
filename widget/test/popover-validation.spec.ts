import { describe, it, expect, vi } from "vitest";
import { Popover } from "../src/popover";

// Sending with an empty title cannot just do this:
//
//     if (!title) { this.titleEl.classList.add("bs-invalid"); this.titleEl.focus(); return; }
//
// That leaves aria-invalid null, aria-describedby null, no `required`, and .bs-status empty and
// therefore display:none. The entire signal is the placeholder turning red -- text that is not
// announced, that a screen reader user never hears, and that vanishes the moment they start typing
// anyway. The send button appears to do nothing.
//
// Nor can the status region carry role="alert" AND aria-live="polite" together. An explicit
// aria-live overrides the role's implicit assertive, so the one element meant to interrupt is
// downgraded to waiting for a pause.

const make = (onSubmit = vi.fn()) => {
  const p = new Popover({ onSubmit, onCancel: () => {}, tags: [] });
  document.body.replaceChildren(p.el);
  return p;
};
const q = <T extends Element>(p: Popover, sel: string) => p.el.querySelector<T>(sel)!;
const send = (p: Popover) => q<HTMLButtonElement>(p, ".bs-send").click();

describe("submitting with no title", () => {
  it("says what is wrong, in the region that announces", () => {
    const p = make();
    send(p);
    expect(q(p, ".bs-status").textContent?.trim(), "the status region is empty, so :empty hides it and nothing is announced").toBeTruthy();
  });

  it("marks the field invalid programmatically, not just visually", () => {
    const p = make();
    send(p);
    expect(q(p, ".bs-title").getAttribute("aria-invalid")).toBe("true");
  });

  // The break: aria-describedby naming an id that is not there. It resolves to nothing, the
  // message is never tied to the field, and the markup still looks right to a reader.
  it("ties the message to the field it is about", () => {
    const p = make();
    send(p);
    const describedBy = q(p, ".bs-title").getAttribute("aria-describedby");
    expect(describedBy, "nothing connects the field to the message").toBeTruthy();
    expect(p.el.querySelector(`#${describedBy}`), `aria-describedby="${describedBy}" matches no element in the popover`)
      .toBe(q(p, ".bs-status"));
  });

  it("keeps focus on the field the reporter has to fix", () => {
    const p = make();
    send(p);
    expect(document.activeElement).toBe(q(p, ".bs-title"));
  });

  it("does not submit", () => {
    const onSubmit = vi.fn();
    send(make(onSubmit));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("recovering from it", () => {
  it("clears the invalid state as soon as the reporter types", () => {
    const p = make();
    send(p);
    const title = q<HTMLTextAreaElement>(p, ".bs-title");
    title.value = "a";
    title.dispatchEvent(new Event("input"));
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("clears the message too, rather than leaving a stale complaint on screen", () => {
    const p = make();
    send(p);
    const title = q<HTMLTextAreaElement>(p, ".bs-title");
    title.value = "a";
    title.dispatchEvent(new Event("input"));
    expect(q(p, ".bs-status").textContent?.trim()).toBe("");
  });

  // Back to the character count, not to nothing: removing the attribute would leave the count
  // undescribed for the rest of the report. Still never the emptied status region.
  it("points the description back at the character count, not the emptied status", () => {
    const p = make();
    send(p);
    const title = q<HTMLTextAreaElement>(p, ".bs-title");
    title.value = "a";
    title.dispatchEvent(new Event("input"));
    expect(title.getAttribute("aria-describedby")).toBe("bs-title-count");
  });

  it("submits once a title is there", () => {
    const onSubmit = vi.fn();
    const p = make(onSubmit);
    send(p);
    const title = q<HTMLTextAreaElement>(p, ".bs-title");
    title.value = "a real title";
    title.dispatchEvent(new Event("input"));
    send(p);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
  });
});

describe("the status region", () => {
  // The break: adding aria-live="polite" alongside role="alert" looks like belt and braces and is
  // the opposite. An explicit aria-live wins over the role's implicit assertive, so the element
  // whose whole purpose is to interrupt ends up queued behind whatever is being read.
  it("does not downgrade its own implicit assertive with an explicit polite", () => {
    const status = q(make(), ".bs-status");
    expect(status.getAttribute("role")).toBe("alert");
    expect(status.getAttribute("aria-live"), 'aria-live="polite" overrides role="alert"\'s implicit assertive').toBeNull();
  });

  // Without this, deleting the `aria-invalid !== "true"` guard in clearTitleInvalid would leave
  // every test green. The guard's whole reason for existing is that this region carries both
  // validation messages and send failures, and only the first should be cleared by typing. A
  // reporter who hits a failure worth retrying, edits their title and watches the explanation
  // vanish mid-keystroke has been told nothing.
  it("keeps a send failure on screen while the reporter edits the title", () => {
    const p = make();
    const title = q<HTMLTextAreaElement>(p, ".bs-title");
    title.value = "a real title";
    title.dispatchEvent(new Event("input"));
    send(p);
    p.setError("transient");

    title.value = "a real title, revised";
    title.dispatchEvent(new Event("input"));
    expect(q(p, ".bs-status").textContent?.trim(), "typing wiped the send failure, which typing did not fix").toBe("Couldn't submit. Try again.");
  });

  // A send failure is not a field validation failure: the title is fine, the network was not.
  // Marking the input invalid there would point the reporter at the wrong thing to fix.
  it("reports a send failure without blaming the field", () => {
    const p = make();
    const title = q<HTMLTextAreaElement>(p, ".bs-title");
    title.value = "a real title";
    title.dispatchEvent(new Event("input"));
    send(p);
    p.setError();
    expect(q(p, ".bs-status").textContent?.trim()).toBeTruthy();
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
  });
});
