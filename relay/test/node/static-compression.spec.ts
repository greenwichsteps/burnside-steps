import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { serveStatic, resetCompressionCache, compressionMisses } from "../../src/node/static";

// Neither nginx nor Caddy compresses by default, so a Node self-host that ignored Accept-Encoding
// would send the embed uncompressed, several times its brotli size, on every page that loads it:
// the deployment the docs describe would pay that on the site's production traffic.

// Compressible-looking content: repetitive, like real minified JS.
const JS = `function burnside(){${"const x=1;".repeat(2000)}}`;

let pub: string;
beforeEach(() => {
  pub = mkdtempSync(join(tmpdir(), "bs-gz-"));
  writeFileSync(join(pub, "widget.js"), JS);
  writeFileSync(join(pub, "logo.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(4000).fill(7)]) as unknown as string);
  mkdirSync(join(pub, "admin"));
  writeFileSync(join(pub, "admin", "index.html"), "<h1>admin</h1>");
  resetCompressionCache();
});
afterEach(() => rmSync(pub, { recursive: true, force: true }));

const get = (path: string, accept?: string) => serveStatic(path, pub, accept);
const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("serving the embed to a browser that accepts compression", () => {
  it("sends brotli when it is offered", async () => {
    const r = await get("/widget.js", "gzip, deflate, br");
    expect(r.headers.get("Content-Encoding")).toBe("br");
    expect(text(brotliDecompressSync(await bytes(r)))).toBe(JS);
  });

  it("sends gzip when brotli is not offered", async () => {
    const r = await get("/widget.js", "gzip, deflate");
    expect(r.headers.get("Content-Encoding")).toBe("gzip");
    expect(text(gunzipSync(await bytes(r)))).toBe(JS);
  });

  it("actually makes it smaller", async () => {
    const r = await get("/widget.js", "br");
    expect((await bytes(r)).length).toBeLessThan(JS.length / 2);
  });

  it("sends it uncompressed when nothing is offered", async () => {
    const r = await get("/widget.js");
    expect(r.headers.get("Content-Encoding")).toBeNull();
    expect(text(await bytes(r))).toBe(JS);
  });

  // Without this a shared cache in front of the relay can hand a brotli body to a client that
  // never asked for one, which is a broken page rather than a slow one.
  it("varies on Accept-Encoding either way", async () => {
    expect((await get("/widget.js", "br")).headers.get("Vary")).toBe("Accept-Encoding");
    expect((await get("/widget.js")).headers.get("Vary")).toBe("Accept-Encoding");
  });

  // Compressing a PNG spends CPU to make the file bigger.
  it("leaves already-compressed formats alone", async () => {
    const r = await get("/logo.png", "gzip, br");
    expect(r.headers.get("Content-Encoding")).toBeNull();
    expect(r.headers.get("Vary")).toBeNull();
  });

  it("still serves html, which is where the admin panel lives", async () => {
    const r = await get("/admin/", "br");
    expect(r.headers.get("Content-Encoding")).toBe("br");
    expect(text(brotliDecompressSync(await bytes(r)))).toBe("<h1>admin</h1>");
  });
});

describe("the cost of compressing", () => {
  // These files change on deploy and never in between, so paying brotli's price per request would
  // be spending CPU to produce the same bytes over and over.
  it("compresses each file once, not once per request", async () => {
    for (let i = 0; i < 10; i++) await get("/widget.js", "br");
    expect(compressionMisses()).toBe(1);
  });

  it("keeps the encodings apart", async () => {
    await get("/widget.js", "br");
    await get("/widget.js", "gzip");
    expect(compressionMisses(), "one encoding's body was served for the other").toBe(2);
  });

  // A deploy replaces the file under the same name; a cache keyed on the path alone would serve
  // the old bytes until the process restarted.
  it("recompresses when the file changes", async () => {
    await get("/widget.js", "br");
    writeFileSync(join(pub, "widget.js"), `${JS}// changed`);
    const r = await get("/widget.js", "br");
    expect(text(brotliDecompressSync(await bytes(r)))).toBe(`${JS}// changed`);
  });

  it("preserves the headers the uncompressed path sets", async () => {
    const r = await get("/widget.js", "br");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(r.headers.get("Content-Type")).toBe("application/javascript; charset=utf-8");
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe("*"); // SRI needs it
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=60, must-revalidate");
  });
});
