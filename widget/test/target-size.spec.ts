// @vitest-environment node

// The widget's small targets, as styled, measured in Chrome at 1200x800:
//
//   .bs-pop-close     24 x 24
//   .bs-drag-handle   40 x 24
//   .bs-pop-name      96 x 26
//   .bs-rail button   40 x 40
//   .bs-cancel        28 x 28
//
// against WCAG 2.5.8's 24x24. Unsized, the first three fall short of it. 24 rather than 2.5.5's 44
// deliberately: 24 is the normative AA requirement, and reaching 44 on the close control means
// giving the card a real header row for it to sit in, which reshapes the primary surface.
//
// The obvious alternative does not work. A 44x44 box anchored where .bs-pop-close sits overlaps
// the title field's rect (the field starts 33px below the box's top), so at z-index 3 it would
// swallow clicks on the first ~36px of the field's top edge. The 24 box grows UP and LEFT into the
// popover's own 14px padding instead: it ends 9px above the title, and hit-testing the field's top
// edge at x+4, +20, +40, +80 and +155 lands on the field.
//
// WHAT THIS FILE CANNOT DO, stated plainly so a green run is not read as more than it is: jsdom
// computes no layout, so nothing here measures a rendered box. It reads the DECLARED size out of
// the stylesheet. It catches the realistic regression -- someone setting height back to 20px --
// and it cannot catch a competing rule, a transform, or a flex parent shrinking the rendered
// result. The numbers above came from a browser and are the only thing that establishes the
// current state is correct; re-measure there, not here, when this changes.

import { describe, it, expect } from "vitest";
import { STYLES } from "../src/styles";

const declarations = (selector: string): Record<string, string> => {
  const src = STYLES.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Record<string, string> = {};
  const re = new RegExp(`(^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "g");
  for (const m of src.matchAll(re)) {
    for (const part of m[2]!.split(";")) {
      const i = part.indexOf(":");
      if (i > -1) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return out;
};

const px = (v?: string) => (v && /^-?[\d.]+px$/.test(v) ? parseFloat(v) : null);

// Selector, and the axis that measured short unsized. Only the axis a rule is responsible for is
// asserted: .bs-drag-handle gets its width from the rail, .bs-pop-name its width from its label.
const CONTROLS: [string, ("width" | "height")[]][] = [
  [".bs-pop-close", ["width", "height"]],
  [".bs-drag-handle", ["height"]],
  [".bs-pop-name", ["height"]],
  [".bs-rail button", ["width", "height"]],
];

describe("declared target sizes", () => {
  it.each(CONTROLS)("%s declares at least 24px where it sets its own size", (selector, axes) => {
    const d = declarations(selector);
    expect(Object.keys(d).length, `${selector} matched no rule -- the sheet was restructured, update this list`).toBeGreaterThan(0);
    for (const axis of axes) {
      const value = px(d[axis]) ?? px(d[`min-${axis}`]);
      expect(value, `${selector} declares no ${axis} or min-${axis}`).not.toBeNull();
      expect(value, `${selector} declares ${axis}: ${value}px, under WCAG 2.5.8's 24`).toBeGreaterThanOrEqual(24);
    }
  });

  // The break this catches: growing the box by adding padding to a control that centers its glyph
  // with `place-items: center`, where padding does nothing useful, instead of setting the box.
  it("gives the close control a real box rather than padding around a glyph", () => {
    const d = declarations(".bs-pop-close");
    expect(d["display"], "a 24px box with no centring puts the glyph in the corner").toBe("grid");
    expect(d["place-items"]).toBe("center");
  });

  // The break: someone "fixes" this by reaching for 44 without re-measuring, which the browser
  // shows swallows clicks on the title field.
  it("does not grow the close control into the title field below it", () => {
    const d = declarations(".bs-pop-close");
    const [w, h] = [px(d["width"]), px(d["height"])];
    const [top, left] = [px(d["top"]), px(d["left"])];
    expect(top, ".bs-pop-close lost its absolute offsets").not.toBeNull();
    // .bs-pop-body's 24px padding-top is sized for a close box that ends 29px below the card's top
    // (5 + 24), which puts the title field at 38. The close box has to end by 29.
    expect(top! + h!, `a ${h}px box at top:${top}px reaches ${top! + h!}px, past the 29px that .bs-pop-body's padding is sized for`)
      .toBeLessThanOrEqual(29);
    expect(left! + w!, "the close box runs into the title field horizontally").toBeLessThanOrEqual(40);
  });
});
