import { describe, it, expect } from "vitest";
import { DEFAULT_TAGS, tagRowsHtml, readTags } from "../project-page";

// The project page's tag helpers: the default tags, the round trip and a renamed tag keeping its id.

describe("tags editor helpers", () => {
  it("seeds Bug/Idea/Other by default", () => {
    expect(DEFAULT_TAGS.map((t) => t.name)).toEqual(["Bug", "Idea", "Other"]);
  });
  it("round-trips rows through the DOM, dropping empty names", () => {
    // Uses a 6-digit hex ("#ff0000") rather than 3-digit shorthand: per the HTML
    // spec, an <input type="color"> sanitizes any non-6-digit-lowercase-hex value
    // to "#000000" on read, so a shorthand color would not round-trip.
    document.body.innerHTML = `<div id="tags">${tagRowsHtml([{ id: "bug", name: "Bug", color: "#ff0000" }, { id: "", name: "" }])}</div>`;
    expect(readTags(document.getElementById("tags")!)).toEqual([{ id: "bug", name: "Bug", color: "#ff0000" }]);
  });
  it("keeps an existing id stable when the name is edited", () => {
    document.body.innerHTML = `<div id="tags">${tagRowsHtml([{ id: "bug", name: "Bug" }])}</div>`;
    (document.querySelector(".tag-name") as HTMLInputElement).value = "Defect";
    expect(readTags(document.getElementById("tags")!)[0]!.id).toBe("bug");
  });
});
