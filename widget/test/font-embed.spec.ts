// @vitest-environment node

import { describe, it, expect } from "vitest";
import { EXCLUDED_FONT_DOMAINS, unembeddableFontHosts, hostsInUse, excludedFontDomains } from "../src/font-embed";

describe("EXCLUDED_FONT_DOMAINS", () => {
  it("is lowercase, so it can be compared against a lowercased URL host", () => {
    for (const d of EXCLUDED_FONT_DOMAINS) expect(d, `"${d}" would never match a lowercased host`).toBe(d.toLowerCase());
  });
});

describe("unembeddableFontHosts", () => {
  it("reports a font host snapdom is configured to skip", () => {
    expect(unembeddableFontHosts(["https://fonts.gstatic.com/s/inter/v13/x.woff2"])).toEqual(["fonts.gstatic.com"]);
  });

  it("reports the stylesheet host, since a cross-origin sheet's own src URLs cannot be read", () => {
    expect(unembeddableFontHosts(["https://fonts.googleapis.com/css2?family=Inter"])).toEqual(["fonts.googleapis.com"]);
  });

  it("says nothing about a self-hosted face, which snapdom does embed", () => {
    expect(unembeddableFontHosts(["https://example.com/fonts/gt-america.woff2"])).toEqual([]);
  });

  // snapdom matches `n.has(new URL(s).host)` -- exact set membership, not a suffix match. A
  // subdomain of an excluded host is therefore EMBEDDED, and disclosing it would be a false
  // warning on a capture that is in fact faithful.
  it("does not report a subdomain of an excluded host, which snapdom still embeds", () => {
    expect(unembeddableFontHosts(["https://cdn.fonts.gstatic.com/x.woff2"])).toEqual([]);
  });

  // Guards the contract, not our arithmetic: WHATWG `URL` lowercases the host for us, so this
  // passes without any case handling in font-embed.ts and a mutation there cannot fail it. It
  // still earns its place -- it is what would catch a future refactor to plain string matching,
  // which is the shape that would silently stop disclosing a mixed-case href.
  it("reports a host written in mixed case", () => {
    expect(unembeddableFontHosts(["https://Fonts.GStatic.com/x.woff2"])).toEqual(["fonts.gstatic.com"]);
  });

  it("reports each host once however many faces come from it", () => {
    expect(unembeddableFontHosts([
      "https://fonts.gstatic.com/a.woff2",
      "https://fonts.gstatic.com/b.woff2",
    ])).toEqual(["fonts.gstatic.com"]);
  });

  // Sorted rather than page order, so the same page always produces the same disclosure line and
  // two reports from one site can be compared without the ordering being noise.
  it("sorts the hosts, so the disclosure is stable across reports from one page", () => {
    expect(unembeddableFontHosts([
      "https://use.typekit.net/x.woff2",
      "https://fonts.gstatic.com/y.woff2",
    ])).toEqual(["fonts.gstatic.com", "use.typekit.net"]);
  });

  // A relative src is same-origin by definition, so it is self-hosted and embeds fine. `new URL`
  // throws on it, which is exactly why snapdom wraps its own lookup in try/catch.
  it("ignores a relative URL rather than throwing", () => {
    expect(unembeddableFontHosts(["./fonts/gt-america.woff2", "/fonts/x.woff2"])).toEqual([]);
  });

  it("ignores a malformed URL rather than throwing", () => {
    expect(unembeddableFontHosts(["not a url", "", "https://"])).toEqual([]);
  });

  // A port makes it a different host to `new URL().host`, so snapdom would embed it.
  it("does not report an excluded host on a non-default port, which snapdom embeds", () => {
    expect(unembeddableFontHosts(["https://fonts.gstatic.com:8443/x.woff2"])).toEqual([]);
  });

  it("returns nothing for a page that loads no fonts at all", () => {
    expect(unembeddableFontHosts([])).toEqual([]);
  });
});

// "No new parties". A listed font host is refused only when the page has not already loaded from
// it, so a Google Fonts page embeds its faces and a page that never touched Google still never
// reaches it.
describe("hostsInUse", () => {
  it("collects the host of every loaded resource and every stylesheet href", () => {
    const hosts = hostsInUse(
      ["https://fonts.gstatic.com/s/inter/v1/a.woff2", "https://acme.test/app.js"],
      [{ href: "https://fonts.googleapis.com/css2?family=Inter" }, { href: null }],
    );
    expect([...hosts].sort()).toEqual(["acme.test", "fonts.googleapis.com", "fonts.gstatic.com"]);
  });

  // Measured in Chromium: on a second page view the face comes from the in-memory cache and leaves
  // no resource entry, so only the linked stylesheet says the page is on Google Fonts.
  it("counts a linked Google Fonts stylesheet as using the host its faces come from", () => {
    expect(hostsInUse([], [{ href: "https://fonts.googleapis.com/css2?family=Inter" }]).has("fonts.gstatic.com")).toBe(true);
  });

  it("does not infer Google's file host from anything but Google's stylesheet", () => {
    expect(hostsInUse(["https://use.typekit.net/abc.css"], [{ href: "https://acme.test/app.css" }]).has("fonts.gstatic.com")).toBe(false);
  });

  it("skips what is not an absolute URL rather than throwing", () => {
    expect([...hostsInUse(["/relative.css", "not a url", ""], [{ href: "also/relative.css" }])]).toEqual([]);
  });
});

describe("excludedFontDomains", () => {
  it("refuses every listed host on a page that has loaded none of them", () => {
    expect(excludedFontDomains(new Set(["acme.test"]))).toEqual(EXCLUDED_FONT_DOMAINS);
  });

  it("allows a listed host the page already loads from, and only that one", () => {
    const excluded = excludedFontDomains(new Set(["fonts.googleapis.com", "fonts.gstatic.com"]));
    expect(excluded).not.toContain("fonts.googleapis.com");
    expect(excluded).not.toContain("fonts.gstatic.com");
    expect(excluded).toEqual(EXCLUDED_FONT_DOMAINS.filter((h) => !h.startsWith("fonts.g")));
  });

  // Exact host, as snapdom matches: the page having loaded from a subdomain is not having loaded
  // from the host itself, so it must not open the door to it.
  it("does not treat a subdomain of a listed host as that host", () => {
    expect(excludedFontDomains(new Set(["cdn.fonts.gstatic.com"]))).toContain("fonts.gstatic.com");
  });
});

describe("unembeddableFontHosts against a page's own exclusions", () => {
  it("reports only hosts that are actually being refused", () => {
    const srcs = ["https://fonts.gstatic.com/a.woff2", "https://use.typekit.net/b.woff2"];
    expect(unembeddableFontHosts(srcs, ["use.typekit.net"])).toEqual(["use.typekit.net"]);
  });
});
