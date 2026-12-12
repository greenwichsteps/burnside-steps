/**
 * A tenant id that came from somewhere that knows which tenant a request belongs to.
 *
 * Every storage and ingress function takes one of these, and a plain `string` does not satisfy it.
 * With a tenant parameter any string could fill -- including the reserved "default", which on a
 * multi-tenant host is the shared namespace no tenant owns -- a route that passes the wrong value
 * compiles, typechecks and reads another tenant's data. The only way to have a TenantId is to go
 * through mintTenantId, and that call is the place a reviewer has to look.
 *
 * Branded, not validated: the brand carries no runtime cost and no runtime check. What it buys is
 * that "where did this tenant come from" has a small, greppable set of answers.
 */
declare const tenantBrand: unique symbol;
export type TenantId = string & { readonly [tenantBrand]: true };

/**
 * The ONE way to make a TenantId. Call it only where the value has just been DERIVED from
 * something authoritative about the tenant: the single-operator relay's constant below, a host's
 * own route match or verified session, a stored object's own path, or a record the host wrote
 * itself. Never on a value that merely happens to be a string -- that is exactly the mistake the
 * brand exists to make visible.
 */
export function mintTenantId(raw: string): TenantId {
  return raw as TenantId;
}

/** The single-operator relay's only tenant. On a multi-tenant host, the shared namespace no tenant
 *  owns, so a host must never route a tenant's request to it. */
export const DEFAULT_TENANT: TenantId = mintTenantId("default");

export interface ConfigStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export interface BlobObject { body: ReadableStream; contentType: string }

/**
 * What a stored screenshot is FOR, recorded beside it.
 *
 * A blob is written under a random UUID, so without this no tenant, project, submission or
 * timestamp exists to query against, and a person asking for a copy of one screenshot, or for its
 * deletion, could not be answered: nothing could find it.
 *
 * Written at PUT time and nowhere else, because it cannot be reconstructed afterwards: a blob
 * stored without this is permanently unattributable.
 *
 * Deliberately NOT the reporter's name, the page URL or the report text. Those are in the tracker
 * where the operator put them, and copying them into object metadata would spread the same
 * personal data into a second place with its own retention. This is only what is needed to FIND
 * the object: which tenant, which project, when.
 */
export interface BlobMeta {
  tenantId: TenantId;
  projectId: string;
  /** Epoch ms. The answer to "everything submitted between these dates". */
  submittedAt: number;
  /** The per-report id, when the submission carried one. Lets support quote one object. */
  submissionId?: string;
}

export interface SweepResult { deleted: number; remainingBytes: number }

/** One stored screenshot, as a data-subject request needs to see it. */
export interface StoredBlobSummary {
  handle: string;
  size: number;
  meta?: BlobMeta;
}

/**
 * How a stored screenshot is found.
 *
 * Filtered rather than paged. A data-subject request is "this project" or "this report", not "show
 * me everything" -- and an unbounded listing over a tenant is a fan-out the request path must not
 * have. The cap is deliberate and the caller is told when it bit.
 */
export interface ShotQuery {
  projectId?: string;
  submissionId?: string;
  /** Hard-capped by the implementation. */
  limit?: number;
}

export interface BlobStore {
  put(blob: Blob, opts?: { contentType?: string; meta?: BlobMeta }): Promise<string>;
  get(handle: string): Promise<BlobObject | null>;
  delete(handle: string): Promise<void>;
  deleteOlderThan(cutoffMs: number): Promise<SweepResult>;
  /** Objects with the metadata recorded at put time, so one can be found and removed. */
  listShots(query?: ShotQuery): Promise<{ shots: StoredBlobSummary[]; truncated: boolean }>;
  /**
   * Erases everything this tenant has, stopping at `until` (absolute epoch ms) if given.
   *
   * `complete` is the load-bearing half: a caller working to a deadline has to know whether to
   * come back for the rest. A budgeted delete that could not say it stopped early would silently
   * half-erase a tenant's data.
   *
   * A deadline that has already passed still deletes one batch, so a deletion under permanent time
   * pressure makes progress instead of looping forever having erased nothing.
   */
  deleteAll(opts?: { until?: number }): Promise<{ deleted: number; complete: boolean }>;
}

export function physicalKey(tenantId: TenantId, key: string): string {
  return tenantId === DEFAULT_TENANT ? key : `${tenantId}/${key}`;
}
