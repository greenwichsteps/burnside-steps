/**
 * Which of the page's webfonts snapdom will refuse to embed, so a capture that re-wraps can say so
 * instead of being silently wrong.
 *
 * The rule is "no new parties". A capture never makes the visitor's browser contact a host the
 * page has not already loaded from, apart from the relay. So the list below is the set of font
 * hosts that MAY be refused, and the hosts actually refused are the ones this page has not used
 * (`excludedFontDomains`). A page on Google Fonts has already sent its visitors to Google, so its
 * fonts are embedded and its capture is faithful; a page that never touched Google still never
 * reaches it. A fixed list would not stop the request: snapdom fetches the Google stylesheet
 * anyway, finds the font in it, refuses the font file, and embeds nothing, a third-party request
 * that buys no fidelity.
 *
 * The domain list is HERE rather than inline in capture.ts because two things depend on it: the
 * snapdom options that cause the skipping, and the detection that discloses it. Kept apart, they
 * drift, and the failure is silent in the worst direction -- a host added to the options but not
 * the detector produces a re-wrapped screenshot with no disclosure.
 */
export const EXCLUDED_FONT_DOMAINS: string[] = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "use.typekit.net",
  "p.typekit.net",
  "kit.fontawesome.com",
  "use.fontawesome.com",
  "cdn.jsdelivr.net",
];
// Not `as const`: snapdom's ExcludeFonts wants a mutable string[], and a readonly tuple is not
// assignable to it.

/**
 * The excluded hosts this page actually loads from, sorted and deduplicated.
 *
 * Mirrors snapdom's own predicate, which is `n.has(new URL(s).host.toLowerCase())` over a
 * Set of the configured domains. The `toLowerCase()` is not reproduced below: WHATWG `URL` already
 * normalizes the host, so the call is unreachable as a behavior change. The domain list is
 * lowercased by its own test instead, which is the half that can actually drift.
 *
 * Three consequences follow from the match being exact SET MEMBERSHIP rather than a suffix match,
 * and each has a test:
 *
 *   - a subdomain of an excluded host (`cdn.fonts.gstatic.com`) is embedded, so reporting it
 *     would be a false warning about a capture that is in fact faithful
 *   - `URL.host` carries the port, so an excluded host on a non-default port is embedded too
 *   - a relative or malformed src throws in `new URL` and is skipped, which is why snapdom wraps
 *     its own lookup in try/catch and why this does
 *
 * Accepts both @font-face `src` URLs and stylesheet hrefs. The href matters because a page using
 * Google Fonts links `fonts.googleapis.com` CSS whose own `src` URLs point at `fonts.gstatic.com`,
 * and that sheet is cross-origin: `sheet.cssRules` throws, so those `src` URLs cannot be read from
 * the page at all without refetching it. Treating the sheet's own host as evidence keeps the
 * detection off the network, at the cost of disclosing on a page that links such a sheet but
 * renders its visible text in a self-hosted face. That direction is the safe one, and the copy
 * says "may" rather than "did" because of it.
 */
export function unembeddableFontHosts(urls: Iterable<string>, excludedHosts: Iterable<string> = EXCLUDED_FONT_DOMAINS): string[] {
  const excluded = new Set(excludedHosts);
  const found = new Set<string>();
  for (const u of urls) {
    let host: string;
    try {
      host = new URL(u).host;
    } catch {
      continue;
    }
    if (excluded.has(host)) found.add(host);
  }
  return [...found].sort();
}

/**
 * The hosts above whose STYLESHEETS are webfont CSS by construction, so seeing one linked is
 * evidence enough on its own.
 *
 * Deliberately narrower than EXCLUDED_FONT_DOMAINS. A cross-origin sheet cannot be read from the
 * page, so for those the only signal available is the host it came from -- and that signal is only
 * trustworthy for a font service. `cdn.jsdelivr.net` is on the exclusion list because fonts are
 * served from it, but it serves every other kind of CSS too, and a site loading Bootstrap from it
 * would get a wrapping caveat on a capture that is perfectly faithful. A test pins it out.
 *
 * The cost of drawing the line here is a known false NEGATIVE: a general CDN's stylesheet that does
 * declare @font-face is skipped by snapdom and not disclosed by us. Closing that needs the sheet
 * refetched, a network request the capture deliberately does not make, so it is left open on
 * purpose.
 */
export const FONT_STYLESHEET_HOSTS: string[] = [
  "fonts.googleapis.com",
  "use.typekit.net",
  "p.typekit.net",
  "kit.fontawesome.com",
  "use.fontawesome.com",
];

/**
 * Where each font service's FILES come from, when that differs from its stylesheet's host.
 * Under "no new parties" a linked service stylesheet is always allowed (the page loaded it), so what
 * can still be refused is the file host: Google's CSS is on fonts.googleapis.com, its faces on
 * fonts.gstatic.com, and a page that links the CSS but has not yet fetched a face from gstatic gets
 * that face refused. Without this map the disclosure would look only at the stylesheet's own host,
 * and that case re-wraps silently -- measured in Chromium.
 */
const FONT_FILE_HOSTS: Record<string, string[]> = {
  "fonts.googleapis.com": ["fonts.gstatic.com"],
};

/** `url("x")`, `url('x')` and `url(x)`. The backreference keeps a quoted target from matching a
 *  bare one, and `[^'")]` stops the target running past its own closing paren. */
const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** The shape this needs from a stylesheet, so the logic is testable without a DOM. `cssRules`
 *  THROWS on a cross-origin sheet rather than returning empty, which is the whole reason the
 *  fallback below exists. */
interface SheetLike {
  href?: string | null;
  readonly cssRules?: ArrayLike<{ cssText?: string }> | null;
}

/**
 * Which font hosts this page's stylesheets will lose to snapdom's exclusion list.
 *
 * Two paths, because a page's stylesheets fall into two kinds. A readable sheet (same-origin, or
 * CORS-permitted) gives up its @font-face `src` URLs, which is the precise answer. An unreadable
 * one gives up nothing but its href, so it is judged on FONT_STYLESHEET_HOSTS alone.
 */
export function skippedFontHosts(sheets: Iterable<SheetLike>, excludedHosts: Iterable<string> = EXCLUDED_FONT_DOMAINS): string[] {
  const excluded = [...excludedHosts];
  const fontServices = new Set(FONT_STYLESHEET_HOSTS);
  const found = new Set<string>();
  for (const sheet of sheets) {
    let rules: ArrayLike<{ cssText?: string }> | null | undefined;
    try {
      rules = sheet.cssRules;
    } catch {
      rules = null; // cross-origin: SecurityError
    }
    if (!rules) {
      const host = hostOf(sheet.href);
      if (!host || !fontServices.has(host)) continue;
      // The sheet's own host, and the hosts its faces are served from, whichever are being refused.
      for (const h of [host, ...(FONT_FILE_HOSTS[host] ?? [])]) if (excluded.includes(h)) found.add(h);
      continue;
    }
    const srcs: string[] = [];
    for (let i = 0; i < rules.length; i++) {
      const text = rules[i]?.cssText ?? "";
      if (!/^@font-face/i.test(text.trim())) continue;
      for (const m of text.matchAll(URL_IN_CSS)) srcs.push(m[2] ?? "");
    }
    for (const h of unembeddableFontHosts(srcs, excluded)) found.add(h);
  }
  return [...found].sort();
}

/**
 * Every host this page has already loaded something from: each resource the browser
 * recorded (stylesheets, font files, images, scripts, fetches) and each stylesheet's href.
 *
 * A font service's stylesheet counts as using the service: a page that links Google Fonts CSS is a
 * page whose faces come from fonts.gstatic.com (FONT_FILE_HOSTS). Resource timing alone cannot say
 * so reliably -- measured in Chromium, a face served from the in-memory cache on a second page view
 * leaves no resource entry at all, so gstatic would read as unused on every page after the first.
 *
 * Otherwise undercounting is the safe direction, and the only one available. The resource buffer
 * holds 250 entries by default and drops NEW ones when full, so a host first used late on a busy
 * page can be missing; it is then refused, which costs that font's fidelity (and is disclosed), not
 * a request.
 */
export function hostsInUse(resourceUrls: Iterable<string>, sheets: Iterable<{ href?: string | null }>): Set<string> {
  const hosts = new Set<string>();
  for (const u of resourceUrls) {
    const h = hostOf(u);
    if (h) hosts.add(h);
  }
  for (const sheet of sheets) {
    const h = hostOf(sheet.href);
    if (h) hosts.add(h);
  }
  for (const h of [...hosts]) for (const fileHost of FONT_FILE_HOSTS[h] ?? []) hosts.add(fileHost);
  return hosts;
}

/** The font hosts to refuse on this page: the ones on the list that it has not already used. */
export function excludedFontDomains(inUse: Set<string>): string[] {
  return EXCLUDED_FONT_DOMAINS.filter((h) => !inUse.has(h));
}

/** `excludedFontDomains` for the live page. Read once per capture, and handed to the submit, so
 *  the snapdom options and the disclosure always describe the same list. */
export function pageFontExclusions(): string[] {
  const entries = typeof performance !== "undefined" && typeof performance.getEntriesByType === "function"
    ? performance.getEntriesByType("resource").map((e) => e.name)
    : [];
  return excludedFontDomains(hostsInUse(entries, Array.from(document.styleSheets)));
}
