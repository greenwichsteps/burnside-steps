/**
 * When a project last received feedback, as one short label and a status pill.
 *
 * `at` is the relay's `lastFeedbackAt` (ms since epoch), absent when the project never filed.
 * A timestamp ahead of `now` (clock skew between isolates) reads "just now", never a negative age.
 */
import { readableDate } from "./dates";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function feedbackLabel(at: number | undefined, now: number): string {
  if (at === undefined) return "Waiting for first feedback";
  const age = now - at;
  if (age < MIN) return "Last feedback just now";
  if (age < HOUR) {
    const n = Math.floor(age / MIN);
    return `Last feedback ${n} ${n === 1 ? "minute" : "minutes"} ago`;
  }
  if (age < DAY) {
    const n = Math.floor(age / HOUR);
    return `Last feedback ${n} ${n === 1 ? "hour" : "hours"} ago`;
  }
  if (age < 2 * DAY) return "Last feedback yesterday";
  if (age < 30 * DAY) return `Last feedback ${Math.floor(age / DAY)} days ago`;
  return `Last feedback on ${readableDate(at)}`;
}

/** Text, not a control. Success tone once feedback has arrived, neutral while waiting. */
export function feedbackBadge(at: number | undefined, now = Date.now()): string {
  const tone = at === undefined ? "" : " ds-badge--success";
  return `<span class="ds-badge${tone}">${feedbackLabel(at, now)}</span>`;
}
