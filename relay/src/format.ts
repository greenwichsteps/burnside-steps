import type { Meta, ProjectConfig } from "./types";
import { selectedTags } from "./destinations/labels";
import { issueFields, parseUserAgent, buildIssueTitle, neutralizeMentions } from "./issue-fields";

/**
 * Why there is no screenshot, when the widget could not take one. The site owner is the one who
 * can fix the commonest cause, a Content-Security-Policy without `img-src data:`, and this line is
 * the only place they would learn it.
 */
const CAPTURE_FAILED: Record<"csp" | "timeout" | "error", string> = {
  csp: "_No screenshot: this site's Content-Security-Policy blocked it. Allowing `img-src data:` lets the widget take one._",
  timeout: "_No screenshot: the page took too long to capture._",
  error: "_No screenshot: the visitor's browser couldn't take one._",
};

// Defense-in-depth: strips the project's access key from the assembled issue text
// before it reaches the tracker. stripKeyParam already cleans the URL; this catches the
// key anywhere else it lands, notably a page's own console.log of location.href,
// which console-buffer.ts captures verbatim. Exact-value literal replace: the key is
// >= 16 chars, so this cannot false-positive against ordinary text.
export function redactKey(text: string, key: string | undefined): string {
  if (!key) return text;
  let out = text.split(key).join("[redacted]");
  // And the form md() leaves it in: visitor text is escaped before this runs, so a key with "-" or
  // "_" pasted into the description becomes "my\-secret\_key" and would slip past.
  const escaped = mdInline(key);
  if (escaped !== key) out = out.split(escaped).join("[redacted]");
  // Also redact the percent-encoded form: an operator-set key with encodable characters
  // (spaces, punctuation) appears URL-encoded in a logged location.href and would otherwise
  // slip past the raw-literal match.
  const enc = encodeURIComponent(key);
  if (enc !== key) out = out.split(enc).join("[redacted]");
  return out;
}

// Neutralize untrusted visitor free-text so it renders as literal text in the issue body
// instead of active markup: no auto-loading images (tracking pixels), no phishing links, no
// forged headings, no raw HTML. HTML-escapes &<> and backslash-escapes markdown punctuation
// (the backslashes are invisible in the rendered issue).
//
// The issue is posted with the operator's token, so visitor text speaks as the operator:
//  - "@name" pings whoever it names, teams and GitLab's @all included: see neutralizeMentions.
//  - On GitLab a line starting with "/" is a quick action (/close, /assign, /confidential) run as
//    the operator. A backslash before it stops the match and is invisible once rendered, like
//    every other escape here.
//  - "=" is escaped too: a line of them under text is a heading (setext), as forged as any other.
//  - A lone \r is a line break to a tracker but not to the cell collapse below, so it would split
//    a table row. Line endings are made \n first.
function mdInline(s: string): string {
  return neutralizeMentions(s
    .replace(/\r\n?/g, "\n")
    .replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"))
    .replace(/[\\`*_[\]()#+\-!~|=]/g, "\\$&"));
}
// Block text (description, quote): also the quick-action escape. Not for table cells, whose line
// starts with "|", so a "/" in one can never start a command; escaping it there only shows a
// stray backslash in link text such as the page path.
function md(s: string): string { return mdInline(s).replace(/^(\s*)\//gm, "$1\\/"); }
// Same, for a single table cell: also collapse newlines so the row isn't split.
function mdCell(s: string): string { return mdInline(s).replace(/\s*\n\s*/g, " ").trim(); }
// Percent-encode the markdown-structural characters in a link target so a crafted URL cannot
// break out of the `(...)` destination — works even for a parseable URL whose path contains
// `)`/`]`. Legit URLs keep resolving; percent-encoded delimiters point at the same resource.
// Parentheses are mapped by hand because encodeURIComponent does NOT escape them -- `(` and `)`
// are in its unreserved set and pass through unchanged, and `)` is the one delimiter that actually
// closes a markdown link target. Let through, everything after the first `)` in a URL renders as
// document text, which on the Page row is visitor-controlled input landing in the operator's tracker.
function mdLinkTarget(url: string): string {
  return url.replace(/[()[\]<>`|\s]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)));
}

// `ua` defaults to Unknown/Unknown; the handler passes the parsed User-Agent.
// `keyParam` defaults to "burnside", the same fallback widget-config publishes as
// `project.keyParam || "burnside"`, so a URL is stripped even if the caller
// somehow doesn't have the project's configured param name.
// `tagNames` are the resolved names (in vocabulary order) of the visitor's selected tags,
// already validated against the operator's vocabulary by the caller (buildRedactedContent).
export function buildIssueDescription(
  meta: Meta,
  assetUrl: string | null,
  uploadFailed: boolean,
  ua: { browser: string; os: string } = { browser: "Unknown", os: "Unknown" },
  keyParam: string = "burnside",
  tagNames: readonly string[] = [],
  // Defaulting to [] is safe rather than convenient: a caller that forgets this still
  // gets redact.ts's built-in denylist and length rule, and loses only the operator's own extra
  // names. The failure mode of forgetting is less redaction, never none.
  redactParams: readonly string[] = [],
): string {
  const f = issueFields(meta, ua, keyParam, tagNames, redactParams);
  const image = assetUrl
    // mdLinkTarget for the same reason the Page row uses it: a `)` or a space in a link target
    // closes the target early, and everything after it renders as document text. The relay builds
    // this URL today, so this is consistency rather than a live hole -- but "the caller happens to
    // be trustworthy" is not a property the formatter can check.
    ? `![screenshot](${mdLinkTarget(assetUrl)})`
    : uploadFailed ? "_Screenshot upload failed._" : meta.captureFailed ? CAPTURE_FAILED[meta.captureFailed] : "_Screenshot unavailable._";
  // The capture embeds fonts so a self-hosted face renders faithfully, but the third-party hosts
  // are still refused and their text still re-wraps. Nobody in the loop can see that: the reporter
  // never sees the capture rendered, and the operator was not there.
  //
  // Gated on a real image, because the caveat qualifies the screenshot. Under "_Screenshot
  // unavailable._" it would read as a warning about the report itself.
  //
  // mdCell for the reason every other untrusted value in this function gets it. validate.ts drops
  // anything that is not hostname-shaped, but "the caller happens to have validated" is not a
  // property the formatter can check -- the same reasoning as the Page row.
  const fontCaveat = assetUrl && meta.fontHostsSkipped?.length
    ? `\n_Text may wrap differently from the live page: fonts from ${mdCell(meta.fontHostsSkipped.join(", "))} could not be embedded._`
    : "";
  const logLines = f.consoleLines.join("\n");
  // Fence longer than any backtick run in the (attacker-controlled) log so the content cannot
  // close the code block early and break into the surrounding raw-HTML <details>.
  const runs = logLines.match(/`+/g);
  const fence = "`".repeat(Math.max(3, (runs ? Math.max(...runs.map((r) => r.length)) : 0) + 1));
  const details = f.consoleLines.length
    ? `<details><summary>Console log (${f.consoleLines.length})</summary>\n\n${fence}\n${logLines}\n${fence}\n</details>`
    : "";
  const page = /^https?:\/\//i.test(f.url) ? `[${mdCell(f.pagePath)}](${mdLinkTarget(f.url)})` : mdCell(f.url);
  // The selected text, quoted above what they wrote. Each line goes through md() (which
  // turns `>` into &gt;, so a line cannot open a nested quote) and is then prefixed, so no line of
  // visitor text can sit outside the blockquote.
  const lead = f.quote
    ? [
      "**Selected text**",
      "",
      md(f.quote).split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n"),
      ...(f.description ? ["", md(f.description)] : []),
    ]
    : [md(f.description)];
  return [
    ...lead,
    "",
    "|  |  |",
    "|---|---|",
    `| Reporter | ${mdCell(f.reporter)} |`,
    // mdCell, not an escape of `|` alone, which would let a tag name carrying markdown or raw HTML
    // render live in the operator's tracker while every other field on this row is encoded.
    ...(f.tags ? [`| Tags | ${mdCell(f.tags)} |`] : []),
    `| Page | ${page} |`,
    `| Device | ${f.device} |`,
    `| Screen | ${f.screen} |`,
    "",
    image + fontCaveat,
    "",
    details,
    // The report id, last: the dashboard's Screenshots screen finds a report's screenshot by
    // it (an erasure request names one report). validate.ts admits only [A-Za-z0-9_-]{8,64}.
    ...(meta.submissionId ? ["", `_Report id: \`${meta.submissionId}\`_`] : []),
  ].join("\n");
}

export function buildRedactedContent(
  project: ProjectConfig, meta: Meta, assetUrl: string | null, uploadFailed: boolean, ua: string | null,
): { title: string; description: string } {
  const title = redactKey(buildIssueTitle(meta.title), project.accessKey);
  const tagNames = selectedTags(project.tags, meta.tags).map((t) => t.name);
  const description = redactKey(
    buildIssueDescription(
      meta, assetUrl, uploadFailed, parseUserAgent(ua),
      project.keyParam || "burnside", tagNames, project.redactParams ?? [],
    ),
    project.accessKey,
  );
  return { title, description };
}
