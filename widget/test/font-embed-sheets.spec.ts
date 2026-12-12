// @vitest-environment node

import { describe, it, expect } from "vitest";
import { skippedFontHosts, FONT_STYLESHEET_HOSTS, EXCLUDED_FONT_DOMAINS } from "../src/font-embed";

/** A stylesheet whose rules can be read, as a same-origin one can. */
const readable = (href: string | null, ...cssText: string[]) => ({ href, get cssRules() { return cssText.map((t) => ({ cssText: t })); } });

/** A cross-origin stylesheet: touching `cssRules` throws SecurityError in every browser. */
const crossOrigin = (href: string) => ({ href, get cssRules(): { cssText: string }[] { throw new Error("SecurityError"); } });

describe("FONT_STYLESHEET_HOSTS", () => {
  // The wider list is what snapdom is told to skip. This narrower one is what we are willing to
  // treat as evidence sight-unseen, so it must never grow past it.
  it("is a subset of the domains snapdom is told to skip", () => {
    for (const h of FONT_STYLESHEET_HOSTS) {
      expect(EXCLUDED_FONT_DOMAINS, `${h} is treated as evidence but snapdom would still embed it`).toContain(h);
    }
  });

  // A general-purpose CDN serves far more CSS than webfont CSS, so its stylesheet host is not
  // evidence of anything. Naming it here is what stops the "treat every href as evidence"
  // shortcut coming back.
  it("excludes general-purpose CDNs, whose stylesheets are usually not font CSS", () => {
    expect(FONT_STYLESHEET_HOSTS).not.toContain("cdn.jsdelivr.net");
  });
});

describe("skippedFontHosts", () => {
  it("reports a font file a readable stylesheet loads from an excluded host", () => {
    expect(skippedFontHosts([
      readable("https://example.com/app.css", '@font-face { font-family: "Inter"; src: url("https://fonts.gstatic.com/s/inter/x.woff2") format("woff2"); }'),
    ])).toEqual(["fonts.gstatic.com"]);
  });

  it("says nothing about a readable stylesheet whose faces are self-hosted", () => {
    expect(skippedFontHosts([
      readable("https://example.com/app.css", '@font-face { font-family: "GT America"; src: url("/fonts/gt.woff2") format("woff2"); }'),
    ])).toEqual([]);
  });

  // The Google Fonts case, and the reason this function exists at all: the sheet that names the
  // gstatic font files is itself cross-origin, so those src URLs cannot be read from the page.
  it("falls back to the host of a cross-origin sheet that is font CSS by construction", () => {
    // With every listed host refused, both the CSS host and the host its faces come from.
    expect(skippedFontHosts([crossOrigin("https://fonts.googleapis.com/css2?family=Inter")])).toEqual(["fonts.googleapis.com", "fonts.gstatic.com"]);
  });

  // The false positive this design exists to avoid. Bootstrap from a general CDN is unreadable
  // for the same reason, and disclosing on it would put a wrapping caveat on captures that are
  // perfectly faithful.
  it("stays quiet about an unreadable stylesheet from a general-purpose CDN", () => {
    expect(skippedFontHosts([crossOrigin("https://cdn.jsdelivr.net/npm/bootstrap/dist/css/bootstrap.min.css")])).toEqual([]);
  });

  it("ignores rules that are not @font-face", () => {
    expect(skippedFontHosts([
      readable("https://example.com/app.css", '.hero { background: url("https://fonts.gstatic.com/not-a-font.png"); }'),
    ])).toEqual([]);
  });

  it("reads url() whether it is double-quoted, single-quoted or bare", () => {
    for (const src of ['url("https://use.typekit.net/a.woff2")', "url('https://use.typekit.net/a.woff2')", "url(https://use.typekit.net/a.woff2)"]) {
      expect(skippedFontHosts([readable("https://example.com/a.css", `@font-face { src: ${src}; }`)]), src).toEqual(["use.typekit.net"]);
    }
  });

  it("collects every src in a face that lists several formats", () => {
    expect(skippedFontHosts([
      readable("https://example.com/a.css", '@font-face { src: url("/fonts/x.woff2") format("woff2"), url("https://fonts.gstatic.com/x.woff") format("woff"); }'),
    ])).toEqual(["fonts.gstatic.com"]);
  });

  it("reports each host once across several sheets and faces", () => {
    expect(skippedFontHosts([
      readable("https://example.com/a.css", '@font-face { src: url("https://fonts.gstatic.com/a.woff2"); }'),
      readable("https://example.com/b.css", '@font-face { src: url("https://fonts.gstatic.com/b.woff2"); }'),
    ])).toEqual(["fonts.gstatic.com"]);
  });

  it("sorts hosts gathered from different sheets", () => {
    expect(skippedFontHosts([
      crossOrigin("https://use.typekit.net/abc.css"),
      readable("https://example.com/a.css", '@font-face { src: url("https://fonts.gstatic.com/a.woff2"); }'),
    ])).toEqual(["fonts.gstatic.com", "use.typekit.net"]);
  });

  it("tolerates an inline sheet, which has no href", () => {
    expect(skippedFontHosts([readable(null, "body { color: red; }")])).toEqual([]);
  });

  it("returns nothing for a page with no stylesheets", () => {
    expect(skippedFontHosts([])).toEqual([]);
  });
});

// The disclosure follows the hosts refused for this capture. A page that links Google's
// stylesheet has already used Google, so Google is not refused, its faces are embedded, and a
// caveat would be a false warning about a faithful capture.
describe("skippedFontHosts against a page's own exclusions", () => {
  const googlePage = ["fonts.googleapis.com", "fonts.gstatic.com"];
  const refusedOnGooglePage = EXCLUDED_FONT_DOMAINS.filter((h) => !googlePage.includes(h));

  it("says nothing about a font service the page already uses", () => {
    expect(skippedFontHosts([crossOrigin("https://fonts.googleapis.com/css2?family=Inter")], refusedOnGooglePage)).toEqual([]);
  });

  // Measured in Chromium: a page that links Google's CSS but has not yet fetched a face from
  // gstatic. The CSS host is allowed (the page loaded it), the file host is refused, and the face
  // re-wraps. Judging the sheet on its own host alone left that silent.
  it("reports the service's file host when that is what is refused", () => {
    const linkedCssOnly = EXCLUDED_FONT_DOMAINS.filter((h) => h !== "fonts.googleapis.com");
    expect(skippedFontHosts([crossOrigin("https://fonts.googleapis.com/css2?family=Inter")], linkedCssOnly)).toEqual(["fonts.gstatic.com"]);
  });

  it("still reports a font service that is being refused", () => {
    expect(skippedFontHosts([crossOrigin("https://use.typekit.net/abc.css")], refusedOnGooglePage)).toEqual(["use.typekit.net"]);
  });

  it("reports a readable sheet's face on a host the page never loaded from", () => {
    const sheet = readable("https://acme.test/app.css", '@font-face { src: url("https://use.typekit.net/f.woff2"); }');
    expect(skippedFontHosts([sheet], refusedOnGooglePage)).toEqual(["use.typekit.net"]);
  });

  it("does not report a readable sheet's face on a host the page already uses", () => {
    const sheet = readable("https://acme.test/app.css", '@font-face { src: url("https://fonts.gstatic.com/f.woff2"); }');
    expect(skippedFontHosts([sheet], refusedOnGooglePage)).toEqual([]);
  });
});
