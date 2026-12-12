import { scrubUrl, scrubText } from "./redact";

/**
 * The pure half of the issue formatter (format.ts): every value an issue shows, decided without
 * markdown. Its own file, importing nothing but redact.ts, so it does not depend on the Workers
 * runtime. It takes its own FieldsMeta rather than importing types.ts, because types.ts names the
 * Workers bindings, which a type check outside the Workers environment cannot resolve.
 */

/** The fields of a submitted report this reads. Structurally a subset of types.ts's Meta. */
export interface FieldsMeta {
  url: string;
  reporterName?: string;
  description?: string;
  quote?: string;
  pin?: { xPct: number; yPct: number };
  viewport: { w: number; h: number; dpr: number };
  consoleLog: { ts: number; level: string; text: string }[];
}

// The web-address exemption below covers only what a tracker would really turn into a link: a
// scheme or "www." then a domain with a dot, ending at whitespace or at anything an escape produced
// (a backslash, or an HTML entity's "&"), so "www.@all" or an address cut by an escape can't
// shelter a mention. A cosmetic zero-width space inside an unusual address is the cheap side of
// that trade. Titles get no exemption (`inAddresses: false`): nothing autolinks them.
const ADDRESS = /(?:https?:\/\/|www\.)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?::\d+)?(?:\/[^\s<>\\&]*)?/gi;
const MENTION = /(?<!\w)@(?=[A-Za-z0-9_-])/g;
/**
 * An "@name" in visitor text would ping whoever it names, as the operator: a zero-width space
 * after the @ breaks the mention and reads the same.
 *
 * Any @ that doesn't follow a word character counts, which is how GitLab (`(?<!\w)@`) and GitHub
 * (`(?:^|\W)@`) find mentions: "-@all" and ".@user" ping too. An email address keeps its @ because
 * a word character comes first. Text inside a web address is left alone: trackers turn it into a
 * link rather than a mention, and a zero-width space there would break "medium.com/@user".
 */
export function neutralizeMentions(s: string, inAddresses = true): string {
  if (!inAddresses) return s.replace(MENTION, "@\u200B");
  let out = "", last = 0;
  for (const m of s.matchAll(ADDRESS)) {
    out += s.slice(last, m.index).replace(MENTION, "@\u200B") + m[0];
    last = m.index! + m[0].length;
  }
  return out + s.slice(last).replace(MENTION, "@\u200B");
}

/** Mentions in a title notify on GitLab too (`attr_mentionable :title`). */
export function buildIssueTitle(title: string): string {
  return neutralizeMentions(title.replace(/\s+/g, " ").trim(), false);
}

export function parseUserAgent(ua: string | null): { browser: string; os: string } {
  if (!ua) return { browser: "Unknown", os: "Unknown" };
  const browser =
    /Edg\//.test(ua) ? "Edge" :
    /OPR\/|Opera/.test(ua) ? "Opera" :
    /Firefox\//.test(ua) ? "Firefox" :
    /Chrome\//.test(ua) ? "Chrome" :
    /Safari\//.test(ua) ? "Safari" : "Unknown";
  const os =
    /Windows/.test(ua) ? "Windows" :
    /iPhone|iPad|iPod/.test(ua) ? "iOS" :
    /Mac OS X/.test(ua) ? "macOS" :
    /Android/.test(ua) ? "Android" :
    /Linux/.test(ua) ? "Linux" : "Unknown";
  return { browser, os };
}

function pathOf(url: string): string {
  try { return new URL(url).pathname || "/"; } catch { return url; }
}

// Removes the project's access-key query param before the URL is ever rendered
// into an issue. The widget submits `location.href` as-is, so in key mode that
// URL carries a live `?<keyParam>=<key>`; Linear issues get shared outward
// (public links, Slack screenshots, changelogs), and any of those would hand
// over working widget access. If the URL fails to parse, it's returned as-is:
// pathOf() below already falls back to the raw string in that case too, so
// there is no cleaned form to fall back to for a URL that isn't a URL.
function stripKeyParam(url: string, keyParam: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete(keyParam);
    return u.toString();
  } catch {
    return url;
  }
}

// Console timestamps arrive as Date.now() from the widget, and a raw epoch integer is
// unreadable in the issue: you cannot see at a glance that the error came two seconds after
// the render. ISO-8601 is self-describing and sorts correctly.
//
// Total by construction. e.ts is client-supplied and validate.ts only checks it is finite,
// so it can sit far outside the range Date accepts, where toISOString() throws RangeError.
// That would run on the submit path and turn a hostile timestamp into a 500 for every
// submission. Out-of-range values fall back to the raw number rather than throwing.
const MAX_TIME = 8.64e15;
function stamp(ts: number): string {
  return Number.isFinite(ts) && Math.abs(ts) <= MAX_TIME ? new Date(ts).toISOString() : String(ts);
}

/**
 * The issue's contents as plain values, before any markdown escaping: what buildIssueDescription
 * renders. Every redaction happens here, so anything else that shows these values shows them
 * scrubbed exactly as they land in a tracker.
 */
export interface IssueFields {
  reporter: string;
  /**
   * The selected tags' names, comma-separated, for the Tags row. Absent when no tag is selected:
   * the row is then left out, not left empty.
   */
  tags?: string;
  /** The page, with the access key removed and secrets redacted. */
  url: string;
  /** What the Page row shows: the path of `url`, or `url` itself when it does not parse. */
  pagePath: string;
  device: string;
  screen: string;
  /** The selected text, trimmed and redacted, when the report is a Comment. */
  quote?: string;
  /** What the reporter wrote; empty when it only repeats the quote. */
  description: string;
  consoleLines: string[];
}

export function issueFields(
  meta: FieldsMeta,
  ua: { browser: string; os: string } = { browser: "Unknown", os: "Unknown" },
  keyParam: string = "burnside",
  tagNames: readonly string[] = [],
  redactParams: readonly string[] = [],
): IssueFields {
  const { w, h, dpr } = meta.viewport;
  const screen = meta.pin
    // A zero-width space after the @: "@2" is a GitHub user, so "@2×" would ping someone.
    ? `${w}×${h} @\u200B${dpr}× · pin at ${Math.round(meta.pin.xPct * 100)}%, ${Math.round(meta.pin.yPct * 100)}%`
    : `${w}×${h} @\u200B${dpr}×`;
  // The host page's own console output, captured verbatim by console-buffer.ts. A page
  // that logs location.href on navigation routes the whole URL -- query string included -- around
  // any amount of care taken over the `url` field below.
  const consoleLines = meta.consoleLog.map((e) => `[${stamp(e.ts)}] [${e.level}] ${scrubText(e.text, redactParams)}`);
  // Two passes that do deliberately different things. stripKeyParam DELETES the project's own
  // access key: nobody should learn one exists. scrubUrl REDACTS an end user's secrets, keeping
  // the parameter name, because the operator losing the fact that the page had a `token` is a
  // cost with no benefit.
  const url = scrubUrl(stripKeyParam(meta.url, keyParam), redactParams);
  // A description left exactly as prefilled would repeat the quote word for word, so it is
  // dropped. Compared before scrubbing, so the two sides are the same text. Line endings normalized
  // first: CommonMark also ends a line at a lone CR.
  const lf = (t: string) => t.replace(/\r\n?/g, "\n");
  const quote = meta.quote === undefined ? undefined : lf(meta.quote).trim();
  const description = quote && lf(meta.description ?? "").trim() === quote ? "" : meta.description ?? "";
  return {
    reporter: meta.reporterName?.trim() || "Anonymous",
    ...(tagNames.length ? { tags: tagNames.join(", ") } : {}),
    url,
    pagePath: /^https?:\/\//i.test(url) ? pathOf(url) : url,
    device: `${ua.os} · ${ua.browser}`,
    screen,
    // scrubText for the reason the console gets it: page copy can carry a URL with a live token in
    // it. The description starts as the same page copy, so under a quote it gets the same scrub:
    // otherwise one edit would show, just below the quote, the token the quote redacted.
    ...(quote ? { quote: scrubText(quote, redactParams) } : {}),
    description: quote && description ? scrubText(description, redactParams) : description,
    consoleLines,
  };
}

