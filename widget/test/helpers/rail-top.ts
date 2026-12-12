// Where a browser would draw the rail's top edge, from its inline style alone. jsdom does no
// layout, so a spec cannot ask it; this resolves the two forms the rail writes: `top` in px or %
// of the viewport, plus `transform: translateY()` in px or % of the rail's OWN height.
//
// The rail height is a parameter, not read from the element, on purpose: a position can be
// computed with the height the rail has at the time (0, while hidden) and drawn with the height it
// has later. A spec that resolves with the later height is what can see that.
export function resolvedTop(el: HTMLElement, viewportH: number, railH: number): number {
  const top = el.style.top;
  const base = top.endsWith("%") ? (parseFloat(top) / 100) * viewportH : parseFloat(top) || 0;
  const m = /translateY\(\s*(-?[\d.]+)(%|px)\s*\)/.exec(el.style.transform);
  const shift = !m ? 0 : m[2] === "%" ? (parseFloat(m[1]!) / 100) * railH : parseFloat(m[1]!);
  return base + shift;
}
