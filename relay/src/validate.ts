import type { Meta, ConsoleEntry, Pin } from "./types";

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * A cut at a UTF-16 boundary (here, or by the client that sent the text) can leave half an emoji:
 * a lone surrogate, which is not valid Unicode and which a tracker's JSON parser may refuse,
 * failing a report that was fine. Each one becomes U+FFFD; the rest of the text is untouched.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const wellFormed = (s: string): string => s.replace(LONE_SURROGATE, "\uFFFD");

export function parseMeta(raw: unknown): { ok: true; value: Meta } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "meta must be an object" };
  const m = raw as Record<string, unknown>;

  if (!isStr(m.projectId) || m.projectId.length === 0) return { ok: false, error: "projectId required" };

  if (!isStr(m.title)) return { ok: false, error: "title 1–120 chars" };
  const title = m.title.trim();
  if (title.length < 1 || title.length > 120) return { ok: false, error: "title 1–120 chars" };

  const description = isStr(m.description) ? m.description : undefined;
  if (description !== undefined && description.length > 5000) return { ok: false, error: "description ≤5000" };

  if (m.reporterName !== undefined && (!isStr(m.reporterName) || m.reporterName.length > 100)) return { ok: false, error: "reporterName ≤100" };
  if (!isStr(m.url) || m.url.length === 0) return { ok: false, error: "url required" };

  // Optional, and bounded rather than rejected. Optional because /api/submit is public and a
  // client other than the widget may send none: it files, just without idempotency. Bounded
  // because it becomes a storage key, and an unbounded attacker-supplied string is a key-space
  // problem. A malformed one is dropped rather than 400: losing idempotency is a smaller harm than
  // losing the report.
  const submissionId = isStr(m.submissionId) && /^[A-Za-z0-9_-]{8,64}$/.test(m.submissionId)
    ? m.submissionId : undefined;

  // Bounded here rather than trusted: it reaches an HMAC verify, and an unbounded
  // attacker-supplied string should not get that far. Passed through as-is when it looks plausible;
  // verifyNonce is what decides whether it is real, and it fails closed.
  const nonce = isStr(m.nonce) && m.nonce.length <= 200 ? m.nonce : undefined;
  // Bound the two remaining free-text fields. /api/submit is public, so without a cap here
  // only MAX_BODY (8MB) limits what lands in the operator's issue body. Truncate rather than
  // 400 (the treatment consoleLog text already gets, not description's reject): a reporter
  // does not choose the analytics cruft on their URL, and losing the whole report over it
  // would be a bad trade. 2048 is the practical browser/CDN ceiling; `sdk` is the widget's
  // version and build, such as "2.0.0+904c2659". Truncation happens before format.ts sees the URL,
  // so stripKeyParam still removes whatever remains of an access-key param.
  const url = m.url.slice(0, 2048);

  // Page text the reporter selected and chose to quote. Truncated rather than 400, like
  // `url`: losing the report over a long selection would be a bad trade. Same cap as the widget.
  const quote = isStr(m.quote) && m.quote.trim() ? m.quote.slice(0, 2000) : undefined;

  let tags: string[] | undefined;
  if (Array.isArray(m.tags)) {
    const ids = m.tags.filter((t): t is string => isStr(t) && t.length > 0 && t.length <= 60).slice(0, 20);
    if (ids.length) tags = ids;
  }

  // The font hosts whose faces the widget's capture could not embed, so the issue
  // can admit the screenshot re-wrapped. /api/submit is public, so this is attacker-supplied and it
  // renders into the operator's issue body.
  //
  // Validated by SHAPE rather than escaped at the point it renders. A hostname contains none of the
  // characters that could close a markdown construct -- no space, bracket, paren or backtick -- so
  // an entry capable of injecting is by definition not a hostname and never survives this filter.
  // That holds wherever the value is later used, which encoding at one call site does not.
  //
  // Ten is generous: the widget's whole vocabulary is seven hosts. Dropped rather than 400, like
  // submissionId above, because a cosmetic caveat is not worth costing a reporter their write-up.
  let fontHostsSkipped: string[] | undefined;
  if (Array.isArray(m.fontHostsSkipped)) {
    const hosts = m.fontHostsSkipped.filter((h): h is string => isStr(h) && /^[a-z0-9.-]{1,253}$/i.test(h)).slice(0, 10);
    if (hosts.length) fontHostsSkipped = hosts;
  }

  // One of three fixed words or nothing: it chooses a sentence, so it never reaches the
  // issue as text of its own.
  const captureFailed = m.captureFailed === "csp" || m.captureFailed === "timeout" || m.captureFailed === "error" ? m.captureFailed : undefined;

  let pin: Pin | undefined;
  if (m.pin !== undefined && m.pin !== null) {
    const p = m.pin as Record<string, unknown>;
    if (!isNum(p.xPct) || !isNum(p.yPct)) return { ok: false, error: "pin {xPct,yPct} must be numbers" };
    pin = { xPct: clamp01(p.xPct), yPct: clamp01(p.yPct) };
  }

  const vp = m.viewport as Record<string, unknown> | undefined;
  if (!vp || !isNum(vp.w) || !isNum(vp.h) || !isNum(vp.dpr)) return { ok: false, error: "viewport {w,h,dpr} required" };

  const rawLog = Array.isArray(m.consoleLog) ? m.consoleLog : [];
  const consoleLog: ConsoleEntry[] = rawLog.slice(-50).map((e) => {
    const o = (e ?? {}) as Record<string, unknown>;
    return {
      level: isStr(o.level) ? o.level.slice(0, 20) : "log",
      ts: isNum(o.ts) ? o.ts : 0,
      text: wellFormed((isStr(o.text) ? o.text : String(o.text ?? "")).slice(0, 500)),
    };
  });

  return {
    ok: true,
    value: {
      projectId: m.projectId,
      title: wellFormed(title),
      description: description === undefined ? undefined : wellFormed(description),
      reporterName: m.reporterName === undefined ? undefined : wellFormed(m.reporterName as string),
      tags,
      url,
      pin,
      viewport: { w: vp.w, h: vp.h, dpr: vp.dpr },
      consoleLog,
      ...(submissionId ? { submissionId } : {}),
      ...(nonce ? { nonce } : {}),
      ...(quote ? { quote: wellFormed(quote) } : {}),
      ...(fontHostsSkipped ? { fontHostsSkipped } : {}),
      ...(captureFailed ? { captureFailed } : {}),
      sdk: isStr(m.sdk) ? m.sdk.slice(0, 40) : "unknown",
    },
  };
}
