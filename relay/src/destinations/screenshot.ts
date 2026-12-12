import type { Env } from "../types";
import { getBlobStore, shotPath } from "../storage";
import { signShot } from "../shot-sign";
import { isImageType } from "../image-type";
import type { TenantId } from "../storage/types";

// GitHub has no public API for issue image attachments, so its screenshots are
// self-hosted in R2 and linked. If no R2 bucket is bound (operator opt-in), this
// returns null and the caller files a text-only issue. The object is served at
// /api/shot/:key so GitHub's image proxy can fetch and cache it.
export interface StoredScreenshot {
  /** The public URL to embed, signed when SHOT_SIGNING_KEY is set. */
  url: string;
  /** What the caller needs to take it back if the issue it was for never happened. */
  handle: string;
}

// `tenantId` has no default. `= DEFAULT_TENANT` would only save typing in tests, while making a
// forgotten argument read and write the UNPREFIXED namespace instead of failing. That is not a
// wrong tenant: on a multi-tenant host it is the shared namespace no tenant owns.
export async function storeScreenshot(
  env: Env, blob: Blob, relayOrigin: string, tenantId: TenantId,
  // Optional so the signature stays usable from a caller that has no submission context,
  // but every real one has it: without this the object is written under a random UUID carrying
  // nothing, and no data-subject request can ever reach it. It cannot be reconstructed later.
  meta?: { projectId: string; submittedAt: number; submissionId?: string },
): Promise<StoredScreenshot | null> {
  const store = getBlobStore(env, tenantId);
  if (!store) return null;
  // Labeled from what the blob says it is, narrowed to the formats we host -- never
  // stamped `image/jpeg` over whatever arrived. Ingress sets this type from the bytes it sniffed;
  // any other caller that has not established one gets an inert label rather than an image one.
  const contentType = isImageType(blob.type) ? blob.type : "application/octet-stream";
  const handle = await store.put(blob, {
    contentType,
    ...(meta ? { meta: { tenantId, ...meta } } : {}),
  });
  const path = shotPath(tenantId, handle);
  // The signature covers `path`; handleShot verifies it against url.pathname (after the /api/shot/
  // prefix). Those two strings match only because tenantId ([A-Za-z0-9_-]) and handle (a UUID) are
  // URL-safe, so new URL().pathname does no percent-encoding. Keep them URL-safe if their formats
  // change.
  const sig = env.SHOT_SIGNING_KEY ? `?sig=${await signShot(env.SHOT_SIGNING_KEY, path)}` : "";
  return { url: `${relayOrigin}/api/shot/${path}${sig}`, handle };
}
