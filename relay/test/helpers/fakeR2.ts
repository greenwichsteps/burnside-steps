export function fakeR2() {
  const map = new Map<string, { body: ArrayBuffer; contentType: string; uploaded: Date; seq: number }>();
  let nextSeq = 0;
  return {
    map,
    pageSize: 1000,
    async put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) {
      map.set(key, { body: value, contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream", uploaded: new Date(), seq: nextSeq++ });
    },
    async get(key: string) {
      const v = map.get(key);
      return v ? { body: v.body, httpMetadata: { contentType: v.contentType } } : null;
    },
    async delete(key: string | string[]) {
      for (const k of Array.isArray(key) ? key : [key]) map.delete(k);
    },
    // Cursor is the seq of the last item returned (a plain numeric offset string), not a
    // recomputed array index — so it stays valid even when the caller deletes earlier-page
    // objects before requesting the next page (matching real R2 cursor semantics).
    async list(this: { pageSize: number }, opts?: { prefix?: string; cursor?: string; limit?: number }) {
      const prefix = opts?.prefix ?? "";
      const afterSeq = opts?.cursor ? Number(opts.cursor) : -1;
      const all = [...map.entries()]
        .filter(([k, v]) => k.startsWith(prefix) && v.seq > afterSeq)
        .sort((a, b) => a[1].seq - b[1].seq);
      const page = all.slice(0, this.pageSize);
      const objects = page.map(([key, v]) => ({ key, uploaded: v.uploaded, size: v.body.byteLength }));
      const truncated = page.length < all.length;
      const lastSeq = page.at(-1)?.[1].seq ?? afterSeq;
      return { objects, truncated, cursor: truncated ? String(lastSeq) : "" };
    },
  };
}
