import type { BlobStore, BlobObject, BlobMeta, SweepResult, ShotQuery, StoredBlobSummary } from "../storage/types";
import { physicalKey, mintTenantId } from "../storage/types";
import { writeFile, unlink, mkdir, readFile, readdir, stat, open } from "node:fs/promises";
import { resolve, dirname, sep, join } from "node:path";
import { DEFAULT_TENANT } from "../storage/types";
import { Readable } from "node:stream";
import type { TenantId } from "../storage/types";

export class FsBlobStore implements BlobStore {
  constructor(private readonly root: string, private readonly tenantId: TenantId) {}

  private safePath(handle: string): string | null {
    const base = resolve(this.root);
    const p = resolve(this.root, physicalKey(this.tenantId, handle));
    if (p !== base && !p.startsWith(base + sep)) return null;
    return p;
  }

  async put(blob: Blob, opts?: { contentType?: string; meta?: BlobMeta }): Promise<string> {
    const handle = crypto.randomUUID();
    const p = this.safePath(handle)!;
    // Screenshots can contain sensitive page content; write them owner-only (0o700 dir,
    // 0o600 files), matching config-store's posture, so co-tenants on a multi-user host
    // can't read them.
    await mkdir(dirname(p), { recursive: true, mode: 0o700 });
    await writeFile(p, new Uint8Array(await blob.arrayBuffer()), { mode: 0o600 });
    await writeFile(`${p}.type`, opts?.contentType ?? (blob.type || "application/octet-stream"), { mode: 0o600 });
    // R2 carries this on the object; a filesystem has nowhere to put it, so it goes in a
    // sidecar beside the .type file that is already there. Same 0o600: it names a tenant and a
    // project, and the blob it describes is already owner-only for the reason above.
    if (opts?.meta) await writeFile(`${p}.meta`, JSON.stringify(opts.meta), { mode: 0o600 });
    return handle;
  }

  async get(handle: string): Promise<BlobObject | null> {
    const p = this.safePath(handle);
    if (!p) return null;
    // Open the fd up front: this both proves existence (ENOENT -> null, no
    // existsSync/createReadStream TOCTOU) and pins the inode, so a concurrent
    // retention sweep unlinking the blob mid-stream can't break the read.
    let fh;
    try { fh = await open(p, "r"); } catch { return null; }
    let contentType = "application/octet-stream";
    try {
      const t = (await readFile(`${p}.type`, "utf8")).trim();
      if (t) contentType = t;
    } catch { /* no sidecar; keep the default */ }
    const body = Readable.toWeb(fh.createReadStream());
    return { body, contentType };
  }

  async delete(handle: string): Promise<void> {
    const p = this.safePath(handle);
    if (!p) return;
    await unlink(p).catch(() => {});
    await unlink(`${p}.type`).catch(() => {});
    // The sidecar names a tenant and a project. Leaving it behind would outlive the data
    // it describes, which is the opposite of what recording it is for.
    await unlink(`${p}.meta`).catch(() => {});
  }

  /**
   * The filesystem has no listing metadata, so this reads each .meta sidecar. Bounded by
   * the same cap as R2's, and the filter is applied BEFORE the stat so a narrow query over a large
   * directory does not stat everything it is about to discard.
   */
  async listShots(query: ShotQuery = {}): Promise<{ shots: StoredBlobSummary[]; truncated: boolean }> {
    const limit = Math.min(query.limit ?? SHOT_PAGE, SHOT_PAGE);
    const dir = this.tenantDir();
    let entries: string[];
    try { entries = await readdir(dir); } catch { return { shots: [], truncated: false }; }
    const shots: StoredBlobSummary[] = [];
    let truncated = false;
    for (const name of entries) {
      if (name.endsWith(".type") || name.endsWith(".meta")) continue;
      const p = join(dir, name);
      let meta: BlobMeta | undefined;
      try {
        // Minted: the sidecar this store wrote at PUT time, read back beside its object.
        const raw = JSON.parse(await readFile(`${p}.meta`, "utf8")) as Omit<BlobMeta, "tenantId"> & { tenantId: string };
        meta = { ...raw, tenantId: mintTenantId(raw.tenantId) };
      } catch { /* no .meta sidecar */ }
      if (!matchesQuery(meta, query)) continue;
      if (shots.length >= limit) { truncated = true; break; }
      const st = await stat(p).catch(() => null);
      shots.push({ handle: name, size: st?.size ?? 0, ...(meta ? { meta } : {}) });
    }
    return { shots, truncated };
  }

  private tenantDir(): string {
    return this.tenantId === DEFAULT_TENANT ? resolve(this.root) : resolve(this.root, this.tenantId);
  }

  // Walk this tenant's dir and unlink every blob (+ its .type and .meta sidecars) the predicate
  // selects. Counts only files whose primary unlink succeeds, so the returned count
  // never overstates deletions under a partial failure. Also sums the size of every
  // file it keeps, for the same reason as the R2 store's sweep.
  // `until`: see the note on BlobStore.deleteAll. Checked per file (see the loop), and never
  // before the first one, so an expired deadline still makes progress.
  private async sweep(shouldDelete: (fullPath: string) => Promise<boolean>, until?: number): Promise<SweepResult & { complete: boolean }> {
    const dir = this.tenantDir();
    let entries: string[];
    try { entries = await readdir(dir); } catch { return { deleted: 0, remainingBytes: 0, complete: true }; }
    let deleted = 0;
    let remainingBytes = 0;
    let seen = 0;
    for (const name of entries) {
      // Per file, not per batch: the R2 store checks per page because a page is its unit of work,
      // but here the unit is one unlink and a Date.now() costs nothing beside a syscall. `seen > 0`
      // keeps the "always make progress" rule -- an expired deadline still erases one file rather
      // than looping forever having erased nothing.
      if (until !== undefined && seen > 0 && Date.now() >= until) {
        return { deleted, remainingBytes, complete: false };
      }
      seen++;
      // Skipped, or the sweep treats a sidecar as a blob: it would count its bytes as stored data
      // and unlink it as if it were a screenshot. Getting this list wrong is silent -- the numbers
      // are simply slightly wrong forever.
      if (name.endsWith(".type") || name.endsWith(".meta")) continue;
      const p = join(dir, name);
      if (!(await shouldDelete(p))) {
        const st = await stat(p).catch(() => null);
        if (st?.isFile()) remainingBytes += st.size;
        continue;
      }
      const ok = await unlink(p).then(() => true).catch(() => false);
      await unlink(`${p}.type`).catch(() => {});
      await unlink(`${p}.meta`).catch(() => {});
      if (ok) deleted++;
    }
    return { deleted, remainingBytes, complete: true };
  }

  async deleteOlderThan(cutoffMs: number): Promise<SweepResult> {
    return this.sweep(async (p) => {
      const st = await stat(p).catch(() => null);
      return !!st && st.isFile() && st.mtimeMs < cutoffMs;
    });
  }

  async deleteAll(opts?: { until?: number }): Promise<{ deleted: number; complete: boolean }> {
    if (this.tenantId === DEFAULT_TENANT) return { deleted: 0, complete: true };
    const { deleted, complete } = await this.sweep(async () => true, opts?.until);
    return { deleted, complete };
  }
}

const SHOT_PAGE = 200;

/**
 * An object with NO metadata never matches a filter. Nothing can say which project it belongs
 * to; claiming it matches would answer a data-subject request with somebody
 * else's screenshot, which is worse than answering that it cannot be found.
 */
function matchesQuery(meta: BlobMeta | undefined, q: ShotQuery): boolean {
  if (!q.projectId && !q.submissionId) return true;
  if (!meta) return false;
  if (q.projectId && meta.projectId !== q.projectId) return false;
  if (q.submissionId && meta.submissionId !== q.submissionId) return false;
  return true;
}
