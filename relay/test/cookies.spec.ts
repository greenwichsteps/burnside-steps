// The cookie parser the admin session is read through. See src/cookies.ts for why its
// separator is SP or HTAB and nothing else; admin-cookie-prefix.spec.ts drives the same attack
// through the real admin routes.

import { describe, it, expect } from "vitest";
import { readCookie } from "../src/cookies";

describe("readCookie", () => {
  it("reads a cookie at the start, in the middle, and after SP or HTAB", () => {
    expect(readCookie("__Host-a=1", "__Host-a")).toBe("1");
    expect(readCookie("x=0; __Host-a=1; y=2", "__Host-a")).toBe("1");
    expect(readCookie("x=0;__Host-a=1", "__Host-a")).toBe("1");
    expect(readCookie("x=0;\t __Host-a=1", "__Host-a")).toBe("1");
  });

  it("matches the whole name, not a name it is a prefix or suffix of", () => {
    expect(readCookie("__Host-ab=wrong; __Host-a=right", "__Host-a")).toBe("right");
    expect(readCookie("x__Host-a=wrong; __Host-a=right", "__Host-a")).toBe("right");
    expect(readCookie("bs_session=unprefixed", "__Host-bs_session")).toBeNull();
  });

  it("skips an empty value and returns null when nothing is there", () => {
    expect(readCookie("__Host-a=; __Host-a=1", "__Host-a")).toBe("1");
    expect(readCookie("", "__Host-a")).toBeNull();
    expect(readCookie(null, "__Host-a")).toBeNull();
    expect(readCookie(undefined, "__Host-a")).toBeNull();
  });

  // Every character JavaScript's `\s` matches that the Cookie header grammar does not allow as a
  // separator. Each one in front of a name makes it a different, unprefixed cookie to a browser,
  // which a sibling host is free to set. None may be read as the prefixed one.
  const lookAlikeSpaces = Array.from({ length: 0x10000 }, (_, cp) => String.fromCharCode(cp))
    .filter((c) => /\s/.test(c) && c !== " " && c !== "\t");

  it("the sweep covers the characters that matter", () => {
    expect(lookAlikeSpaces, "U+00A0, the one a real request header can carry").toContain("\u00a0");
    expect(lookAlikeSpaces.length).toBeGreaterThan(20);
  });

  it.each(lookAlikeSpaces.map((c) => [`U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`, c]))(
    "does not read a name led by %s as the real cookie",
    (_code, space) => {
      expect(readCookie(`filler=1;${space}__Host-a=planted; __Host-a=genuine`, "__Host-a")).toBe("genuine");
      expect(readCookie(`filler=1; ${space}__Host-a=planted`, "__Host-a")).toBeNull();
    },
  );

  it("refuses an unprefixed name at compile time (checked by typecheck, not by this run)", () => {
    // @ts-expect-error an unprefixed name must not compile: that is what stops a new cookie from
    // being read without the prefix. The names the relay writes (admin-auth.ts, linear-oauth.ts)
    // are typed HostCookieName too.
    expect(readCookie("bs_session=1", "bs_session")).toBe("1");
  });
});
