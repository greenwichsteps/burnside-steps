import type { ConfigStore, BlobStore, BlobObject, BlobMeta, SweepResult, ShotQuery, StoredBlobSummary } from "./types";
import { physicalKey, DEFAULT_TENANT } from "./types";
import type { TenantId } from "./types";
import { mintTenantId } from "./types";

/**
 * KV `list` can miss a key written up to about a minute ago, while a keyed `get` at the same
 * location sees it at once. Left alone, a project or connection just created is missing from the
 * dashboard's lists, and a refreshed project page bounces to Projects, for that minute.
 *
 * So the store keeps one small record per tenant, read and written by key, of the project and
 * connection keys it wrote in the last few minutes, and `list` adds those names. A name already
 * deleted is dropped from the record; a stale one costs nothing, since every caller reads each
 * listed name with `get` and skips a missing one.
 *
 * Only these prefixes, because they are written when someone saves, connects or renames, or when
 * a sign-in's token is refreshed. Keys written on every filed report (feedback, nonces) are not
 * tracked: KV allows about one write per second to a single key.
 *
 * Best effort by design. A lost update (two writes racing, or KV refusing the second write in a
 * second) only means the name waits for `list` to catch up; it never fails the write.
 */
const RECENT_KEY = "recent-writes";
const RECENT_PREFIXES = ["project:", "integration:"];
/** Well past the minute KV's list can lag, so a slow propagation is still covered. */
const RECENT_WINDOW_MS = 5 * 60_000;

export class CloudflareKVConfigStore implements ConfigStore {
  constructor(private readonly kv: KVNamespace, private readonly tenantId: TenantId, private readonly now: () => number = Date.now) {}
  private phys(key: string): string { return physicalKey(this.tenantId, key); }
  get(key: string): Promise<string | null> { return this.kv.get(this.phys(key)); }
  async put(key: string, value: string): Promise<void> {
    await this.kv.put(this.phys(key), value);
    await this.note(key, true);
  }
  async delete(key: string): Promise<void> {
    await this.kv.delete(this.phys(key));
    await this.note(key, false);
  }

  /**
   * The recent names still inside the window, and whether the record exists at all (so an expired
   * or emptied one can be deleted rather than left behind). A missing or unreadable record is none.
   */
  private async recent(): Promise<{ names: Record<string, number>; exists: boolean }> {
    let raw: string | null = null;
    try {
      raw = await this.kv.get(this.phys(RECENT_KEY));
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { names: {}, exists: raw !== null };
      const cutoff = this.now() - RECENT_WINDOW_MS;
      const names = Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
        .filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > cutoff));
      return { names, exists: raw !== null };
    } catch { return { names: {}, exists: raw !== null }; }
  }

  private async note(key: string, written: boolean): Promise<void> {
    if (!RECENT_PREFIXES.some((p) => key.startsWith(p))) return;
    try {
      const { names, exists } = await this.recent();
      if (written) names[key] = this.now();
      else if (key in names) delete names[key];
      // A delete never creates the record, so a purge that has already removed it cannot bring it back.
      else if (!exists || Object.keys(names).length > 0) return;
      // Emptied, or holding only expired names: gone rather than kept, so nothing outlives its names.
      if (Object.keys(names).length === 0) await this.kv.delete(this.phys(RECENT_KEY));
      else await this.kv.put(this.phys(RECENT_KEY), JSON.stringify(names));
    } catch { /* best effort: see above */ }
  }

  async list(prefix: string): Promise<string[]> {
    const physPrefix = this.phys(prefix);
    const strip = physicalKey(this.tenantId, ""); // "" for default, "${tenantId}/" for a real tenant
    const out = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.kv.list({ prefix: physPrefix, cursor });
      for (const { name } of page.keys) {
        out.add(strip && name.startsWith(strip) ? name.slice(strip.length) : name);
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    const covers = RECENT_PREFIXES.some((p) => p.startsWith(prefix) || prefix.startsWith(p));
    const holdsRecord = RECENT_KEY.startsWith(prefix);
    if (covers || holdsRecord) {
      const { names, exists } = await this.recent();
      if (covers) for (const name of Object.keys(names)) if (name.startsWith(prefix)) out.add(name);
      // The record itself, found by key: KV's list can miss it as it misses any new key, and a purge
      // that lists everything and deletes it must not leave a removed tenant's names behind. Last,
      // so deleting the names before it (which rewrites or removes it) happens first.
      out.delete(RECENT_KEY);
      if (holdsRecord && exists) out.add(RECENT_KEY);
    }
    return [...out];
  }
}

export class CloudflareR2BlobStore implements BlobStore {
  constructor(private readonly bucket: R2Bucket, private readonly tenantId: TenantId) {}
  private phys(handle: string): string { return physicalKey(this.tenantId, handle); }
  async put(blob: Blob, opts?: { contentType?: string; meta?: BlobMeta }): Promise<string> {
    const handle = crypto.randomUUID();
    await this.bucket.put(this.phys(handle), await blob.arrayBuffer(), {
      httpMetadata: { contentType: opts?.contentType ?? (blob.type || "application/octet-stream") },
      // R2 carries this on the object itself, so a list returns it without a second read.
      // Values are strings: R2's customMetadata is a string map, and a number written straight in
      // would be coerced somewhere less obvious than here.
      ...(opts?.meta ? { customMetadata: {
        tenantId: opts.meta.tenantId,
        projectId: opts.meta.projectId,
        submittedAt: String(opts.meta.submittedAt),
        ...(opts.meta.submissionId ? { submissionId: opts.meta.submissionId } : {}),
      } } : {}),
    });
    return handle;
  }
  async get(handle: string): Promise<BlobObject | null> {
    const obj = await this.bucket.get(this.phys(handle));
    if (!obj) return null;
    return { body: obj.body, contentType: obj.httpMetadata?.contentType ?? "application/octet-stream" };
  }
  async delete(handle: string): Promise<void> { await this.bucket.delete(this.phys(handle)); }

  /**
   * R2 returns customMetadata on the listing itself, so this costs one call per page
   * rather than a read per object.
   */
  async listShots(query: ShotQuery = {}): Promise<{ shots: StoredBlobSummary[]; truncated: boolean }> {
    const limit = Math.min(query.limit ?? SHOT_PAGE, SHOT_PAGE);
    const prefix = this.tenantId === DEFAULT_TENANT ? undefined : `${this.tenantId}/`;
    const shots: StoredBlobSummary[] = [];
    let cursor: string | undefined;
    let truncated = false;
    do {
      // `include` is required or R2 omits customMetadata from the listing entirely -- the objects
      // come back without the very thing being listed for, and the alternative is a GET per object.
      const page = await this.bucket.list({ prefix, cursor, include: ["customMetadata"] });
      for (const obj of page.objects) {
        const meta = readMeta(obj.customMetadata);
        if (!matches(meta, query)) continue;
        if (shots.length >= limit) { truncated = true; break; }
        shots.push({ handle: stripPrefix(obj.key, prefix), size: obj.size, ...(meta ? { meta } : {}) });
      }
      cursor = truncated || page.truncated === false ? undefined : page.cursor;
    } while (cursor);
    return { shots, truncated };
  }
  // Returns what was deleted AND the summed size of what survived, so a caller that tracks stored
  // bytes needs no second pass over the tenant's objects. Measuring here costs one addition per
  // object.
  // `until` is an absolute epoch-ms deadline. Checked AFTER a page, never before the
  // first one, so an already-expired deadline still deletes a batch: a purge that can make zero
  // progress leaves a tenant's data half-removed with nothing coming back for the rest.
  private async sweep(shouldDelete: (obj: R2Object) => boolean, until?: number): Promise<SweepResult & { complete: boolean }> {
    const prefix = this.phys("");
    let cursor: string | undefined;
    let deleted = 0;
    let remainingBytes = 0;
    do {
      const page = await this.bucket.list({ prefix, cursor, limit: 1000 });
      const keys: string[] = [];
      for (const o of page.objects) {
        if (shouldDelete(o)) keys.push(o.key);
        else remainingBytes += o.size;
      }
      if (keys.length) { await this.bucket.delete(keys); deleted += keys.length; }
      cursor = page.truncated ? page.cursor : undefined;
      // No cursor is carried out of here: the next call re-lists from the top of the prefix, which
      // is correct precisely because the objects it already deleted are gone. A saved cursor would
      // be the fragile version of this.
      if (cursor && until !== undefined && Date.now() >= until) return { deleted, remainingBytes, complete: false };
    } while (cursor);
    return { deleted, remainingBytes, complete: true };
  }
  async deleteOlderThan(cutoffMs: number): Promise<SweepResult> {
    return this.sweep((o) => o.uploaded.getTime() < cutoffMs);
  }
  async deleteAll(opts?: { until?: number }): Promise<{ deleted: number; complete: boolean }> {
    if (this.tenantId === DEFAULT_TENANT) return { deleted: 0, complete: true };
    const { deleted, complete } = await this.sweep(() => true, opts?.until);
    return { deleted, complete };
  }
}

/**
 * The cap is a refusal to fan out, not a pagination scheme: a data-subject request is "this
 * project" or "this report", and an unbounded listing over a tenant is exactly the shape the
 * request path must not have. `truncated` tells the caller it bit, so a silent partial answer is
 * impossible.
 */
const SHOT_PAGE = 200;

/** customMetadata is a string map; submittedAt goes in as a string and has to come back a number. */
function readMeta(raw: Record<string, string> | undefined): BlobMeta | undefined {
  if (!raw?.tenantId || !raw.projectId) return undefined;
  const submittedAt = Number(raw.submittedAt);
  return {
    // Minted: metadata this store wrote at PUT time, read back off the object it describes.
    tenantId: mintTenantId(raw.tenantId),
    projectId: raw.projectId,
    submittedAt: Number.isFinite(submittedAt) ? submittedAt : 0,
    ...(raw.submissionId ? { submissionId: raw.submissionId } : {}),
  };
}

/**
 * An object with NO metadata never matches a filter. Nothing can say which project it belongs
 * to; claiming it matches would answer a data-subject request with somebody
 * else's screenshot, which is worse than answering that it cannot be found.
 */
function matches(meta: BlobMeta | undefined, q: ShotQuery): boolean {
  if (!q.projectId && !q.submissionId) return true;
  if (!meta) return false;
  if (q.projectId && meta.projectId !== q.projectId) return false;
  if (q.submissionId && meta.submissionId !== q.submissionId) return false;
  return true;
}

const stripPrefix = (key: string, prefix?: string) => (prefix && key.startsWith(prefix) ? key.slice(prefix.length) : key);
