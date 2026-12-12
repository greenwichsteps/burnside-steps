// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { writeAtomic } from "../build.mjs";

// `pnpm -r test` runs sibling packages in parallel and more than one of them invokes this build,
// which writes into relay/public. One of them can read widget-manifest.json while another build is
// rewriting it and die on `JSON.parse` with "Unexpected end of JSON input".
//
// So a reader can only ever see a whole file. rename(2) is atomic within a filesystem: it swaps
// the directory entry, so the old file stays intact for anyone already reading it and the new one
// appears complete or not at all. writeFileSync into the destination truncates it first, which is
// the window a parallel reader falls into.

let dir: string;
const dest = () => pathToFileURL(join(dir, "artifact.json"));
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "burnside-atomic-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("writeAtomic", () => {
  it("writes the content", () => {
    writeAtomic(dest(), '{"a":1}');
    expect(readFileSync(fileURLToPath(dest()), "utf8")).toBe('{"a":1}');
  });

  // The distinguishing property, and the reason this is a test rather than a comment: an in-place
  // writeFileSync keeps the same inode, so a reader mid-read watches its file change underneath it.
  // A rename gives the name a NEW inode and leaves the old one whole for whoever holds it open.
  it("replaces the file instead of rewriting it in place", () => {
    writeFileSync(fileURLToPath(dest()), "old");
    const before = statSync(fileURLToPath(dest())).ino;
    writeAtomic(dest(), "new");
    expect(statSync(fileURLToPath(dest())).ino).not.toBe(before);
  });

  it("leaves no temporary file beside the destination", () => {
    writeAtomic(dest(), "x");
    expect(readdirSync(dir)).toEqual(["artifact.json"]);
  });

  // The temp file has to be on the same filesystem as the destination or rename is not atomic --
  // Node raises EXDEV across devices. Same directory is the only way to guarantee that.
  it("cleans up its temporary file when the rename fails", () => {
    expect(() => writeAtomic(pathToFileURL(join(dir, "no-such-dir", "x.json")), "x")).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});

// Nothing asserts that relay/public holds no `.tmp` files: under `pnpm -r test` a sibling package's
// build can be in flight, and a live temp file in that directory is exactly what this design
// produces. Such a test could only ever be a race against the concurrency it is about. The cleanup
// guarantee is asserted above instead, in a directory nothing else is writing to.
