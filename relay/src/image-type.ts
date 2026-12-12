/**
 * What a screenshot part actually is, decided from its bytes.
 *
 * Screenshots are served back from the relay's own origin -- the same origin as /admin and its
 * session cookie -- so the stored Content-Type is a security boundary, not a formality: it is
 * observed, never asserted.
 */
export type ImageType = "image/jpeg" | "image/png";

// Only the two formats the relay is willing to host. The widget encodes JPEG (widget/src/capture.ts),
// but /api/submit is a public endpoint and a third-party client may legitimately send PNG.
const SIGNATURES: ReadonlyArray<readonly [ImageType, readonly number[]]> = [
  // SOI plus the first byte of the marker that always follows it. Two bytes alone are ambiguous
  // enough that a truncated or crafted part would pass.
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
];

/** Bytes a caller must read from the head of a blob before calling sniffImageType. */
export const SNIFF_BYTES = 8;

export function sniffImageType(head: Uint8Array): ImageType | null {
  for (const [type, sig] of SIGNATURES) {
    // A part shorter than the signature is not that format -- every() over a short array would
    // otherwise read undefined and, on an empty one, vacuously match.
    if (head.length < sig.length) continue;
    if (sig.every((b, i) => head[i] === b)) return type;
  }
  return null;
}

export function isImageType(type: string): type is ImageType {
  return SIGNATURES.some(([t]) => t === type);
}
