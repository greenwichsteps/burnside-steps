// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { pruneStale, tempName } from "../build.mjs";

// writeAtomic cleans up after an error it can catch; it cannot clean up after the process being
// killed, and a build killed between the write and the rename leaves its temp behind in
// relay/public. relay/public is copied WHOLESALE into the Docker image and the npm tarball, so
// debris from an interrupted build would ship inside the published artifact.

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "burnside-prune-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string) => writeFileSync(join(dir, name), "x");
const left = () => readdirSync(dir).sort();
const url = () => pathToFileURL(dir + "/");

describe("pruning the widget's output directory", () => {
  it("removes a pinned build that is no longer the current one", () => {
    write("widget-2.0.0.aaaaaaaa.js");
    write("widget-2.0.0.bbbbbbbb.js");
    pruneStale(url(), "widget-2.0.0.bbbbbbbb.js");
    expect(left()).toEqual(["widget-2.0.0.bbbbbbbb.js"]);
  });

  it("removes a temporary file left by a process that has died", () => {
    write("widget.js.999999.0.tmp");
    pruneStale(url(), "widget-2.0.0.bbbbbbbb.js");
    expect(left(), "an interrupted build's debris ships inside the image").toEqual([]);
  });

  // The half that makes it safe to do at all: another build running RIGHT NOW has a temp file in
  // this directory, and deleting it would make its rename fail. That is the whole reason the pid
  // is in the name.
  it("leaves a temporary file belonging to a live process alone", () => {
    write(tempName("widget.js"));
    pruneStale(url(), "widget-2.0.0.bbbbbbbb.js");
    expect(left().length, "a concurrent build's in-flight temp was deleted under it").toBe(1);
  });

  it("leaves anything that is not ours alone", () => {
    write("index.html");
    write("tokens.css");
    write("widget-manifest.json");
    pruneStale(url(), "widget-2.0.0.bbbbbbbb.js");
    expect(left()).toEqual(["index.html", "tokens.css", "widget-manifest.json"]);
  });
});
