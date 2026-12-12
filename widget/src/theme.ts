// Pure color math for per-project accent theming.
//
// The widget's accent is a cluster of four tokens, not one value, and
// --bs-on-magenta is the contrast-critical one: the default is dark ink, which is
// legible on bright pink but invisible on a dark accent. So an operator supplies
// only the accent and everything else is derived, which means no accent can
// produce an illegible widget.

import { BRAND } from "./tokens";

const HEX = /^#[0-9a-fA-F]{6}$/;

// Ink and paper are the only two candidates for text sitting on the accent.
// Taken from BRAND rather than re-typed: tokens.ts already exports them, and a
// second copy of a brand color would drift silently and quietly corrupt the
// contrast comparison below. The test pins the literals independently, so a
// change to BRAND surfaces as a failure rather than passing unnoticed.
const INK = BRAND.ink;
const PAPER = BRAND.paper;

export interface AccentTokens {
  "--bs-magenta": string;
  "--bs-magenta-press": string;
  "--bs-magenta-tint": string;
  "--bs-on-magenta": string;
}

/**
 * Strict six-digit hex only. The value ends up in a stylesheet, so a narrow
 * grammar with no escapes beats sanitizing a broad one.
 */
export function isValidAccent(v: unknown): v is string {
  return typeof v === "string" && HEX.test(v);
}

function channels(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** WCAG 2.1 relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio, 1 to 21. Order-independent. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/**
 * Derive the whole accent cluster from one color. Returns null for anything
 * invalid, so a caller applies either a complete theme or none: a half-applied
 * theme would be worse than no theme.
 */
export function deriveAccent(accent: string): AccentTokens | null {
  if (!isValidAccent(accent)) return null;
  const [r, g, b] = channels(accent);
  return {
    "--bs-magenta": accent,
    "--bs-magenta-press": `#${hex2(r * 0.88)}${hex2(g * 0.88)}${hex2(b * 0.88)}`,
    "--bs-magenta-tint": `rgba(${r},${g},${b},0.14)`,
    // Compare the two real ratios rather than thresholding luminance: it is
    // simpler to reason about and correct at the boundary.
    "--bs-on-magenta": contrast(accent, INK) >= contrast(accent, PAPER) ? INK : PAPER,
  };
}
