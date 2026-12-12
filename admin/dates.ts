/**
 * A date a person reads: "Jan 5, 2026" (month first), in the viewer's own time zone. Not
 * `toISOString().slice(0, 10)`, which reads as a machine value and is the UTC day, not the viewer's.
 * The months are spelled out here rather than through Intl, whose en-GB short month for September
 * is "Sept" in some ICU versions and "Sep" in others.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function readableDate(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
