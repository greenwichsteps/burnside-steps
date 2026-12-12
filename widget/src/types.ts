import type { Pin } from "./geometry";

export type TagDef = { id: string; name: string; color?: string };
export interface ConsoleEntry { level: string; ts: number; text: string }
// `mode` is a VISIBILITY axis (when the button appears); `dryRun` is a SUBMISSION axis
// (whether anything is sent). They are deliberately independent: every combination is
// meaningful, so dryRun is not a fifth mode.
export interface WidgetConfig { projectId: string; relay: string; mode: "on" | "query" | "manual" | "key"; consoleCapture?: boolean; dryRun?: boolean; mask?: string; deferred?: boolean }
export interface SubmitMeta {
  projectId: string;
  title: string;
  description?: string;
  reporterName?: string;
  tags?: string[];
  url: string;
  pin?: Pin;
  viewport: { w: number; h: number; dpr: number };
  consoleLog: ConsoleEntry[];
  /** Stable across retries of one popover, so a resend cannot create a second issue. */
  submissionId?: string;
  /** Text the reporter selected on the page before pressing Comment, at most 2000 characters. */
  quote?: string;
  /** The submit ticket from /api/ticket. */
  nonce?: string;
  /**
   * Font hosts whose faces the capture could not embed, so the screenshot's text
   * re-wrapped away from what the reporter actually saw.
   *
   * Absent, rather than empty, when there is nothing to say: a faithful capture, or a report with
   * no screenshot at all. The relay renders a caveat under the image only when it is present, so
   * "no field" and "nothing skipped" have to mean the same thing on the wire.
   */
  fontHostsSkipped?: string[];
  /** Why there is no screenshot, when the capture failed. Absent when one was taken. */
  captureFailed?: "csp" | "timeout" | "error";
  sdk: string;
}
