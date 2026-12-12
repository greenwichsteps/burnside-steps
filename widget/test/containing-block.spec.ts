// @vitest-environment node

// A `position: fixed` element is positioned against the viewport only while no
// ancestor establishes a containing block for it. Several ordinary declarations do, and the
// widget's rail is fixed -- so on a host page with any of them, the rail is positioned against
// that ancestor's box instead. Measured live in Chrome on a page with `body { transform:
// translateZ(0) }`: at scrollY 1500 the rail sat at top -1139, off the screen entirely,
// unreachable by any input method.
//
// EVERY EXPECTATION BELOW IS A CHROME MEASUREMENT, not a reading of the spec. Each row was
// produced by putting the declaration on a wrapper, putting a fixed child inside it, and asking
// whether the child landed at the viewport origin or on the wrapper. Three of them are not what
// a careful reading would predict, and are the reason this was done in a browser:
//
//   - an IDENTITY transform still captures. `transform: translateZ(0)` and `translate(0,0)` both
//     compute to `matrix(1, 0, 0, 1, 0, 0)`, and both capture. Testing for a "real" transform,
//     or for anything other than an identity matrix, would miss the single most common case --
//     translateZ(0) is the standard promote-to-its-own-layer hint.
//   - the INDIVIDUAL transform properties capture. `translate`, `rotate` and `scale` are separate
//     properties from `transform`, they do not show up in the computed `transform` value, and all
//     three capture.
//   - `opacity` and `container-type` do NOT capture, despite `opacity` creating a stacking
//     context and `container-type: size` sounding like containment. Including them would make
//     the widget reparent itself on a large number of perfectly healthy pages.

import { describe, it, expect } from "vitest";
import { capturesFixed, type ContainingBlockStyle } from "../src/containing-block";

const INITIAL: ContainingBlockStyle = {
  transform: "none", translate: "none", rotate: "none", scale: "none",
  filter: "none", backdropFilter: "none", perspective: "none",
  willChange: "auto", contain: "none",
};
const withStyle = (over: Partial<ContainingBlockStyle>) => capturesFixed({ ...INITIAL, ...over });

// Left column is the declaration as authored; the middle is what Chrome computes for it, which is
// what this predicate actually sees; the right is whether a fixed child was captured.
const MEASURED: [string, Partial<ContainingBlockStyle>, boolean][] = [
  ["transform: translateZ(0)",     { transform: "matrix(1, 0, 0, 1, 0, 0)" }, true],
  ["transform: translate(0,0)",    { transform: "matrix(1, 0, 0, 1, 0, 0)" }, true],
  ["transform: scale(1)",          { transform: "matrix(1, 0, 0, 1, 0, 0)" }, true],
  ["transform: none",              { transform: "none" }, false],
  ["translate: 0px",               { translate: "0px" }, true],
  ["rotate: 0deg",                 { rotate: "0deg" }, true],
  ["scale: 1",                     { scale: "1" }, true],
  ["filter: blur(0px)",            { filter: "blur(0px)" }, true],
  ["filter: opacity(1)",           { filter: "opacity(1)" }, true],
  ["filter: none",                 { filter: "none" }, false],
  ["backdrop-filter: blur(1px)",   { backdropFilter: "blur(1px)" }, true],
  ["backdrop-filter: none",        { backdropFilter: "none" }, false],
  ["perspective: 500px",           { perspective: "500px" }, true],
  ["perspective: none",            { perspective: "none" }, false],
  ["will-change: transform",       { willChange: "transform" }, true],
  ["will-change: filter",          { willChange: "filter" }, true],
  ["will-change: perspective",     { willChange: "perspective" }, true],
  ["will-change: opacity",         { willChange: "opacity" }, false],
  ["will-change: auto",            { willChange: "auto" }, false],
  ["contain: paint",               { contain: "paint" }, true],
  ["contain: layout",              { contain: "layout" }, true],
  ["contain: strict",              { contain: "strict" }, true],
  ["contain: content",             { contain: "content" }, true],
  ["contain: size",                { contain: "size" }, false],
  ["contain: none",                { contain: "none" }, false],
];

describe("what captures a fixed child", () => {
  it.each(MEASURED)("%s", (_decl, style, captured) => {
    expect(withStyle(style)).toBe(captured);
  });

  it("says no to a plain element, so a healthy page is left alone", () => {
    expect(capturesFixed(INITIAL)).toBe(false);
  });

  // jsdom returns "" for properties it does not implement, and `"" !== "none"` would read as
  // capturing, so the widget would reparent itself into <html> on every page. A browser always says
  // "none", so only a test outside the browser can catch this.
  it("treats an absent value as unset, not as a capturing one", () => {
    const blank = Object.fromEntries(Object.keys(INITIAL).map((k) => [k, ""])) as unknown as ContainingBlockStyle;
    expect(capturesFixed(blank)).toBe(false);
    expect(capturesFixed({ ...blank, transform: "matrix(1, 0, 0, 1, 0, 0)" })).toBe(true);
  });

  // The break: a predicate that fires on everything is as useless as one that fires on nothing,
  // and this one costs a reparent on every page that has it.
  it("is not fooled by opacity, which makes a stacking context but not a containing block", () => {
    expect(withStyle({ willChange: "opacity" })).toBe(false);
  });

  // will-change takes a comma-separated list, and the capturing property can be anywhere in it.
  it("reads a will-change list, not just a single value", () => {
    expect(withStyle({ willChange: "opacity, transform" })).toBe(true);
    expect(withStyle({ willChange: "opacity, top" })).toBe(false);
  });

  // The break a naive substring match would cause: `contain: size` does not capture, but the
  // string "contain" appearing anywhere, or matching "paint" inside another word, would say so.
  it("matches contain keywords as whole words", () => {
    expect(withStyle({ contain: "size layout" })).toBe(true);
    expect(withStyle({ contain: "size" })).toBe(false);
  });
});
