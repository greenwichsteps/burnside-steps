import { describe, it, expect } from "vitest";
import { selectedTags, mergeLabels } from "../src/destinations/labels";

const VOCAB = [
  { id: "bug", name: "Bug" },
  { id: "idea", name: "Idea", color: "#00f" },
  { id: "checkout", name: "Checkout" },
];

describe("selectedTags", () => {
  it("resolves ids to defs in vocabulary order", () => {
    expect(selectedTags(VOCAB, ["checkout", "bug"]).map((t) => t.id)).toEqual(["bug", "checkout"]);
  });
  it("drops unknown ids (enforces operator-only vocabulary)", () => {
    expect(selectedTags(VOCAB, ["bug", "evil"]).map((t) => t.id)).toEqual(["bug"]);
  });
  it("returns [] when no vocabulary or no ids", () => {
    expect(selectedTags(undefined, ["bug"])).toEqual([]);
    expect(selectedTags(VOCAB, undefined)).toEqual([]);
  });
});

describe("mergeLabels", () => {
  it("appends tag names to the base, de-duplicated, base first", () => {
    expect(mergeLabels(["a"], ["Bug", "a", "Idea"])).toEqual(["a", "Bug", "Idea"]);
  });
  it("returns the base when there are no tag names", () => {
    expect(mergeLabels(["a", "b"], [])).toEqual(["a", "b"]);
  });
  it("returns just the tag names when base is empty", () => {
    expect(mergeLabels(undefined, ["Bug"])).toEqual(["Bug"]);
  });
});
