import type { Env } from "../types";
import type { ConfigStore, BlobStore } from "./types";
import { DEFAULT_TENANT, mintTenantId } from "./types";
import { CloudflareKVConfigStore, CloudflareR2BlobStore } from "./cloudflare";
import type { TenantId } from "./types";

export * from "./types";

export function getConfigStore(env: Env, tenantId: TenantId): ConfigStore | null {
  if (env.CONFIG) return new CloudflareKVConfigStore(env.CONFIG, tenantId);
  return env.makeConfigStore ? env.makeConfigStore(tenantId) : null;
}
export function requireConfigStore(env: Env, tenantId: TenantId): ConfigStore {
  const store = getConfigStore(env, tenantId);
  if (!store) throw new Error("CONFIG store required");
  return store;
}
export function getBlobStore(env: Env, tenantId: TenantId): BlobStore | null {
  if (env.SHOTS) return new CloudflareR2BlobStore(env.SHOTS, tenantId);
  return env.makeBlobStore ? env.makeBlobStore(tenantId) : null;
}

export function shotPath(tenantId: TenantId, handle: string): string {
  return tenantId === DEFAULT_TENANT ? handle : `${tenantId}/${handle}`;
}
export function parseShotPath(rest: string): { tenantId: TenantId; handle: string } {
  const slash = rest.indexOf("/");
  return slash === -1
    ? { tenantId: DEFAULT_TENANT, handle: rest }
    // Minted: the object's own storage path, which shotPath wrote with the tenant in front. What
    // may be READ at that path is decided by the signature check in front of this, not here.
    : { tenantId: mintTenantId(rest.slice(0, slash)), handle: rest.slice(slash + 1) };
}
