import { describe, it, expect, afterEach } from "vitest";
import { adoptStyles, supportsConstructedSheets } from "../src/adopt-styles";
import { withConstructedSheets, withoutConstructedSheets, withSheetSupport } from "./helpers/constructed-sheets";

// Measured in Chrome against a page served with
// `Content-Security-Policy: style-src 'self'`, with the same page under
// `style-src 'self' 'unsafe-inline'` as the control:
//
//   inline <style> in a shadow root      16px  (blocked)   ->  42px with 'unsafe-inline'
//   inline <style> in the host's head    16px  (blocked)   ->  37px with 'unsafe-inline'
//   style="..." attribute from markup    blocked           ->  applied
//   el.style.setProperty (CSSOM)         applied           ->  applied
//   constructed sheet + adoptedStyleSheets  applied        ->  applied
//
// So inline styles leave the widget an unstyled stack of buttons on any host with a strict
// style-src, and the last row is why this does not need a `data-style-nonce`: a constructed
// stylesheet is not an inline style under CSP, so it needs NOTHING from the host. A nonce would
// have to be minted per response and threaded into the embed tag, which a statically hosted site
// cannot do at all.
//
// WHICH BRANCH jsdom TAKES DEPENDS ON ITS VERSION, and this suite must not: replaceSync and
// adoptedStyleSheets each arrived in a different jsdom major version. So every case here SETS UP
// the capability it is about, through helpers/constructed-sheets.ts, and gets back exactly what it
// found. A test that passes because jsdom is incomplete stops meaning anything the moment jsdom
// improves.
//
// Both branches are covered deliberately: the fallback is what runs on an older browser, and it
// must still style the widget there.

const el = () => document.createElement("div").attachShadow({ mode: "open" });

afterEach(() => {
  document.head.querySelectorAll("style").forEach((s) => s.remove());
});

describe("without constructed stylesheet support", () => {
  it("still styles the widget, because an old browser is not a broken widget", () => {
    withoutConstructedSheets(() => {
      const root = el();
      adoptStyles(root, ".x { color: red }");
      const style = root.querySelector("style");
      expect(style, "no fallback: the widget renders unstyled on an older browser").toBeTruthy();
      expect(style!.textContent).toContain(".x { color: red }");
    });
  });

  it("takes back exactly what it added", () => {
    withoutConstructedSheets(() => {
      const root = el();
      const undo = adoptStyles(root, ".x { color: red }");
      expect(root.querySelector("style"), "nothing was added, so the undo below proves nothing").toBeTruthy();
      undo();
      expect(root.querySelector("style"), "the fallback element outlived its undo").toBeNull();
    });
  });

  // capture.ts adds its normalize sheet to the page the operator owns, and must leave no trace.
  it("leaves the host document as it found it", () => {
    withoutConstructedSheets(() => {
      const before = document.head.innerHTML;
      const undo = adoptStyles(document, ".y { color: blue }");
      expect(document.head.innerHTML, "nothing was added, so the check below proves nothing").not.toBe(before);
      undo();
      expect(document.head.innerHTML, "the widget left a style element on the operator's page")
        .toBe(before);
    });
  });
});

describe("with constructed stylesheet support", () => {
  it("adds no style element at all, which is the whole point", () => {
    withConstructedSheets(() => {
      const root = el();
      adoptStyles(root, ".x { color: red }");
      expect(supportsConstructedSheets(root), "the capability probe disagrees with the branch taken").toBe(true);
      expect(root.querySelector("style"), "still an inline style: a strict style-src blocks this")
        .toBeNull();
      expect(root.adoptedStyleSheets.length, "nothing was adopted either, so nothing is styled").toBe(1);
    });
  });

  it("takes back exactly what it added", () => {
    withConstructedSheets(() => {
      const root = el();
      const undo = adoptStyles(root, ".x { color: red }");
      undo();
      expect(root.adoptedStyleSheets.length).toBe(0);
    });
  });

  // The host may already adopt sheets of its own. Assignment replaces the whole list.
  it("does not throw away the host's own adopted sheets", () => {
    withConstructedSheets(() => {
      const mine = new CSSStyleSheet();
      document.adoptedStyleSheets = [mine];
      const undo = adoptStyles(document, ".y { color: blue }");
      expect(document.adoptedStyleSheets, "the widget dropped a sheet the page owns").toContain(mine);
      expect(document.adoptedStyleSheets.length).toBe(2);
      undo();
      expect(document.adoptedStyleSheets, "undo removed the page's own sheet").toEqual([mine]);
      document.adoptedStyleSheets = [];
    });
  });

  // Each half of the capability probe on its own. On a jsdom that lacks BOTH, a probe that had
  // silently stopped checking one of them would still answer correctly for the wrong reason.
  it("does not take the constructed path when adoptedStyleSheets exists but replaceSync does not", () => {
    withSheetSupport({ replaceSync: false, adoptedStyleSheets: true }, () => {
      const root = el();
      expect(supportsConstructedSheets(root), "claims support it cannot use").toBe(false);
      adoptStyles(root, ".x { color: red }");
      expect(root.querySelector("style"), "took a path this browser cannot follow").toBeTruthy();
    });
  });

  /**
   * The mirror of the case above. Without it, deleting the `adoptedStyleSheets` clause from the
   * probe would leave this suite green, because nothing else sets up a root that has replaceSync
   * and not adoptedStyleSheets.
   */
  it("does not take the constructed path when replaceSync exists but adoptedStyleSheets does not", () => {
    withSheetSupport({ replaceSync: true, adoptedStyleSheets: false }, () => {
      const root = el();
      expect("adoptedStyleSheets" in root, "the precondition this case needs does not hold").toBe(false);
      expect(supportsConstructedSheets(root), "claims support it cannot use").toBe(false);
      adoptStyles(root, ".x { color: red }");
      expect(root.querySelector("style"), "took a path this browser cannot follow").toBeTruthy();
    });
  });

  // A browser can have the API and still refuse the sheet. Rendering unstyled beats not rendering.
  it("falls back rather than throwing if the constructed sheet is refused", () => {
    withConstructedSheets(() => {
      const proto = CSSStyleSheet.prototype as unknown as Record<string, unknown>;
      const good = proto.replaceSync;
      proto.replaceSync = () => { throw new Error("refused"); };
      try {
        const root = el();
        expect(() => adoptStyles(root, ".x { color: red }")).not.toThrow();
        expect(root.querySelector("style"), "threw away the styles instead of falling back").toBeTruthy();
      } finally { proto.replaceSync = good; }
    });
  });
});

// The helper itself. Every case above switches jsdom's real implementation off or stubs a
// missing one, and a helper that failed to put it back would change what every later test in the
// file runs against, silently and depending on order.
describe("withSheetSupport", () => {
  const descriptors = () => [
    Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, "replaceSync"),
    Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "adoptedStyleSheets"),
    Object.getOwnPropertyDescriptor(Document.prototype, "adoptedStyleSheets"),
  ];

  it("puts back exactly what this jsdom had, whichever way it switched", () => {
    const before = descriptors();
    for (const replaceSync of [true, false]) {
      for (const adoptedStyleSheets of [true, false]) {
        withSheetSupport({ replaceSync, adoptedStyleSheets }, () => undefined);
        expect(descriptors(), `changed after ${JSON.stringify({ replaceSync, adoptedStyleSheets })}`).toEqual(before);
      }
    }
    expect(Object.getOwnPropertyNames(document), "a stub left an own property on document")
      .not.toContain("adoptedStyleSheets");
  });

  it("puts it back when the case throws", () => {
    const before = descriptors();
    expect(() => withoutConstructedSheets(() => { throw new Error("case failed"); })).toThrow("case failed");
    expect(descriptors()).toEqual(before);
  });
});
