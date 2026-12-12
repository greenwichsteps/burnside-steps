// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { errorMessage, MESSAGES } from "../messages";

// The server's `error` field is a token, not a sentence. Rendered verbatim, a wrong password
// produces the single word "invalid", and other paths produce a TypeScript type
// (`origins must be a string[]`), a raw regex (`id must be [a-z0-9-]{1,40}`), an internal wire
// field name (`linear teamId required`) and the bare word `failed` -- and the dashboard is
// meant to explain what went wrong in plain words.
//
// panel.ts is shared: the self-hosted relay renders it against its admin API, and another host
// may render the same file against its own router. This file reads the relay's tokens; a host
// with its own router needs its own check that its tokens have sentences too.

const REPO = fileURLToPath(new URL("../../", import.meta.url));
// A token built from the repo list's `kind` (a template string) is read as one token per kind, so
// the map cannot be missing one and cannot hold one nothing sends.
const tokensIn = (path: string) => {
  const src = readFileSync(REPO + path, "utf8");
  return [
    ...[...src.matchAll(/error: "([^"]+)"/g)].map((m) => m[1]!),
    ...[...src.matchAll(/error: `\$\{kind\} ([^`$]+)`/g)].flatMap((m) => ["github", "gitlab"].map((k) => `${k} ${m[1]!}`)),
  ];
};

afterEach(() => vi.restoreAllMocks());

describe("every token a server can send has a sentence", () => {
  // Finish's "different workspace" is decided in linear-signin.ts, which
  // admin-api.ts forwards as `error: stored.error`.
  const SOURCES = ["relay/src/admin-api.ts", "relay/src/linear-signin.ts"];

  it.each(SOURCES)("covers %s", (path) => {
    const tokens = tokensIn(path);
    expect(tokens.length, `read no tokens out of ${path}, so this guard proves nothing`)
      .toBeGreaterThan(0);
    const missing = tokens.filter((t) => !(t in MESSAGES));
    expect(missing, `${path} can send tokens with no sentence: they reach the screen raw`).toEqual([]);
  });

  // The inverse: a map entry for a token no server sends is dead copy that reads as coverage.
  it("has no entry for a token no server sends", () => {
    const known = new Set(SOURCES.flatMap(tokensIn));
    expect(Object.keys(MESSAGES).filter((k) => !known.has(k)), "dead entries in the map").toEqual([]);
  });
});

describe("the sentences are sentences", () => {
  it.each(Object.entries(MESSAGES))("%s reads as English", (token, message) => {
    expect(message, `"${token}" maps to something that is still a token`)
      .toMatch(/^[A-Z].*[.?]$/s);
    expect(message.split(/\s+/).length, `"${token}" maps to too few words to explain anything`)
      .toBeGreaterThanOrEqual(4);
    expect(message, "a message that is just the token with a capital letter")
      .not.toBe(token[0]!.toUpperCase() + token.slice(1) + ".");
  });

  it("has no em dash", () => {
    for (const m of Object.values(MESSAGES)) expect(m).not.toContain("—");
  });
});

describe("what happens to a token with no sentence", () => {
  it("never puts the raw token on the screen", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(errorMessage("some_new_token_v2", 400)).not.toContain("some_new_token_v2");
  });

  // Losing it entirely would be worse than showing it: the operator running a self-host IS the
  // person who has to debug this, and the panel is the only place the token appears.
  it("still tells the console which token it was", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    errorMessage("some_new_token_v2", 400);
    expect(warn.mock.calls.flat().join(" ")).toContain("some_new_token_v2");
  });

  it.each([
    [0, /reach|connection|offline/i],
    [401, /sign in|session/i],
    [403, /permission|allowed|sign in|session/i],
    [429, /too many|wait|slow/i],
    [500, /our end|server|went wrong/i],
  ])("falls back on status %i to something that fits", (status, shape) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(errorMessage(undefined, status)).toMatch(shape);
  });

  it("says something rather than nothing when there is no token and no status", () => {
    expect(errorMessage(undefined, undefined)).toMatch(/^[A-Z].*[.?]$/s);
  });

  // A known token beats the status fallback: 400 "unauthorized" must not become "check the
  // form", which says nothing, when the map has the sentence that names the actual problem.
  it("prefers the token's own sentence over the status fallback", () => {
    expect(errorMessage("unauthorized", 400)).toBe(MESSAGES["unauthorized"]);
  });
});

// A map nothing calls is worse than no map, because the next reader sees the file and assumes the
// screens use it.
describe("the screens actually use it", () => {
  // Every module, not a list of the ones known to render: screens live in many files (shell.ts,
  // confirm.ts), and a list is a guess about where the next one lives.
  // Covers: every screen that renders a server error goes through the map and imports it.
  const SCREENS = readdirSync(REPO + "admin").filter((f) => f.endsWith(".ts") && f !== "messages.ts").map((f) => `admin/${f}`);

  it.each(SCREENS)("%s renders no error field raw", (path) => {
    const src = readFileSync(REPO + path, "utf8");
    // Any line that writes innerHTML and reads an `.error` off a response, unless it goes through
    // the map. Deliberately not keyed to the name of the destructured variable: integrations.ts
    // reads it as `b`, so a pattern looking for `body.error` would miss it.
    //
    // A fixed default -- `|| "failed"`, `|| "invalid"` -- is part of the defect rather than a
    // mitigation. "failed" is exactly as unhelpful as the token it replaces.
    const raw = src.split("\n")
      .map((line, i) => [i + 1, line] as const)
      .filter(([, l]) => /innerHTML/.test(l) && /\.error\b/.test(l) && !/errorMessage\(/.test(l))
      .map(([n, l]) => `${path}:${n} ${l.trim().slice(0, 90)}`);
    expect(raw, `${path} puts a server token straight into the DOM`).toEqual([]);
  });

  it("imports the map everywhere it renders an error", () => {
    expect(SCREENS, "control: the sweep lost the screens it exists for").toEqual(expect.arrayContaining(["admin/panel.ts", "admin/wizard.ts", "admin/app.ts", "admin/auth-screens.ts"]));
    for (const path of SCREENS) {
      // Comments stripped: status.ts explains field errors in prose and renders none of its own.
      const src = readFileSync(REPO + path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      if (!/\berror\b/.test(src)) continue;
      // dom.ts reads a response's error token only to notice a session ending, and
      // renders no sentence of its own; every caller that shows the error goes through the map.
      if (path === "admin/dom.ts") continue;
      expect(src, `${path} renders errors without importing the sentences`).toMatch(/from "\.\/messages"/);
    }
  });
});
