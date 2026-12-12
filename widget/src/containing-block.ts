/**
 * Whether an element establishes a containing block for `position: fixed`
 * descendants -- which is what decides whether the widget's rail is positioned against the
 * viewport or against somebody else's box.
 *
 * The rules here were MEASURED in Chrome, not read off the spec, and three of them are not what
 * a careful reading predicts. See widget/test/containing-block.spec.ts for the full table and
 * how it was produced. The short version:
 *
 *   - An identity transform still captures. `translateZ(0)` computes to `matrix(1, 0, 0, 1, 0, 0)`
 *     and captures, so testing for a "real" transform would miss the commonest case of all.
 *   - `translate`, `rotate` and `scale` are separate properties from `transform`, do not appear in
 *     the computed `transform` value, and all capture.
 *   - `opacity` and `container-type` do NOT capture, so neither is listed.
 */

/** The subset of a computed style this needs. A real CSSStyleDeclaration satisfies it. */
export interface ContainingBlockStyle {
  transform: string;
  translate: string;
  rotate: string;
  scale: string;
  filter: string;
  backdropFilter: string;
  perspective: string;
  willChange: string;
  contain: string;
}

// will-change only captures for the properties that would capture if actually applied. Matched as
// whole words because it is a comma-separated list and the capturing entry can be anywhere in it.
const WILL_CHANGE_CAPTURES = /(^|[\s,])(transform|filter|perspective)([\s,]|$)/;
// contain: `size` alone does not capture; `layout`, `paint`, and the two shorthands do. Whole
// words again -- `contain: size` must not match on a substring of another keyword.
const CONTAIN_CAPTURES = /(^|\s)(paint|layout|strict|content)(\s|$)/;

/**
 * An absent value is not a capturing one. A browser reports "none" for every property below when
 * it is unset, but a computed style is not always a browser's: jsdom returns "" for anything it
 * does not implement, and `"" !== "none"` would read every element on the page as capturing --
 * so the widget would reparent itself into <html> on every host page, always. Anything falsy is
 * therefore treated as unset, which is what it means.
 */
const isSet = (v: string | undefined) => !!v && v !== "none";

export function capturesFixed(s: ContainingBlockStyle): boolean {
  return (
    isSet(s.transform) ||
    isSet(s.translate) ||
    isSet(s.rotate) ||
    isSet(s.scale) ||
    isSet(s.filter) ||
    isSet(s.backdropFilter) ||
    isSet(s.perspective) ||
    WILL_CHANGE_CAPTURES.test(s.willChange ?? "") ||
    CONTAIN_CAPTURES.test(s.contain ?? "")
  );
}

/**
 * An ancestor with CSS `zoom` other than 1, below <html>. Not a containing block, but the same
 * escape cures it: inside a zoomed body every length the widget sets is multiplied, so a form
 * placed from measured (on-screen) pixels lands half again as far out, past the edge on a fixed
 * overlay nobody can scroll. Moved to <html>, the widget is drawn at the page's real scale.
 */
export function zoomedAncestor(el: Element): Element | null {
  const root = el.ownerDocument.documentElement;
  for (let n = el.parentElement; n && n !== root; n = n.parentElement) {
    const z = (getComputedStyle(n) as unknown as { zoom?: string }).zoom;
    if (z && z !== "1" && z !== "normal" && z !== "100%") return n;
  }
  return null;
}

/**
 * The nearest ancestor of `el` that would capture its fixed descendants, searching up to but NOT
 * including the root element.
 *
 * Excluding <html> is the point rather than an oversight: reparenting to <html> is the escape, so
 * a capture there is not something this can route around. Measured, with <html> transformed: a
 * fixed child of <html> sat at top -1500 at scrollY 1500, exactly as badly off-screen as one under
 * <body>. Nothing positioned fixed escapes a transformed root element.
 */
export function capturingAncestor(el: Element): Element | null {
  const root = el.ownerDocument.documentElement;
  for (let n = el.parentElement; n && n !== root; n = n.parentElement) {
    if (capturesFixed(getComputedStyle(n) as unknown as ContainingBlockStyle)) return n;
  }
  return null;
}
