import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The image every self-hoster runs is built from three inputs that move unless pinned:
// `node:22-slim` twice, and `docker/dockerfile:1`, which is not a base image but a BuildKit
// frontend that is fetched and EXECUTED inside the release build.

const text = readFileSync(fileURLToPath(new URL("../../Dockerfile", import.meta.url)), "utf8");
const lines = text.split("\n");

describe("the Dockerfile", () => {
  // The trap this file exists to keep shut. A parser directive is honored only before any
  // comment, blank line or instruction; once one is read, BuildKit stops looking and silently
  // falls back to its built-in frontend. Putting the explanation above the directive, which is the
  // natural thing to do, disables the pin without failing anything.
  it("keeps the syntax directive on the very first line", () => {
    expect(lines[0]).toMatch(/^# syntax=/);
  });

  it("pins the frontend by digest", () => {
    expect(lines[0]).toMatch(/^# syntax=\S+@sha256:[0-9a-f]{64}$/);
  });

  it("pins every base image by digest", () => {
    const froms = lines.filter((l) => /^FROM /.test(l));
    expect(froms.length, "no FROM lines found; this file cannot be checking anything").toBeGreaterThan(0);
    const unpinned = froms.filter((l) => !/@sha256:[0-9a-f]{64}(\s|$)/.test(l));
    expect(unpinned, `pin these by digest: ${unpinned.join(" | ")}`).toEqual([]);
  });

  // Digest-pinning a base image freezes its security updates, which is only acceptable because
  // something moves them forward. If that ever stops being true, these pins become the problem.
  it("is watched by an updater that can move those digests", () => {
    const dependabot = readFileSync(fileURLToPath(new URL("../../.github/dependabot.yml", import.meta.url)), "utf8");
    expect(dependabot).toContain("package-ecosystem: docker");
  });
});
