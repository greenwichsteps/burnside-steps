// @vitest-environment node
import { describe, it, expect } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { originProblem, projectIdProblem } from "../validate";

/**
 * The relay is loaded by a computed path, not a static import: its source needs the Workers
 * ambient types, which admin's tsconfig (DOM lib) does not have, so a static import fails the
 * admin typecheck on files this test never calls. The cast is the whole of what is used.
 *
 * The project page checks a site address and a project id in the browser before Save, with the
 * rules the relay applies. admin/ ships to browsers and does not import the relay, so validate.ts
 * mirrors the rules and this table runs the SAME inputs through the relay's own isAcceptableOrigin
 * (the cap included) and PROJECT_ID_RE, the very predicates the relay's handlers call, so no rule
 * is restated in this file. A rule that drifts on either side fails here rather than as a surprise
 * on Save.
 */
const RELAY = resolve(dirname(fileURLToPath(import.meta.url)), "../../relay/src/admin-api.ts");
const { isAcceptableOrigin, PROJECT_ID_RE } = (await import(/* @vite-ignore */ RELAY)) as { isAcceptableOrigin: (o: string) => boolean; PROJECT_ID_RE: RegExp };
const ORIGINS = [
  "https://acme.test", "http://localhost:8787", "https://Acme.test", "https://acme.test/",
  "https://acme.test/path", "acme.test", "ftp://acme.test", "https://acme.test:443",
  "https://acme.test:8443", "https://xn--bcher-kva.example", "https://bücher.example", "", " ",
  "https://user@acme.test", "https://" + "a".repeat(246) + ".test",
  // What a person pastes (case, stray spaces, a query or fragment, a default port, a trailing
  // dot), and a script URL.
  "HTTPS://acme.test", "javascript:alert(1)", " https://acme.test", "https://acme.test ", "https://acme.test\n",
  "https://acme.test?x=1", "https://acme.test/?x=1", "https://acme.test#frag", "http://acme.test:80", "https://acme.test:80",
  "http://acme.test:80/", "https://acme.test.", "https://ACME.test:8443",
  // The 253 cap, both sides of it (253 and 254 characters, the host padded to length).
  "https://" + "a".repeat(245), "https://" + "a".repeat(246),
];

describe("originProblem agrees with the relay", () => {
  const relay = isAcceptableOrigin;
  for (const o of ORIGINS) {
    it(`${JSON.stringify(o.length > 40 ? o.slice(0, 20) + "..." + o.length : o)}`, () => {
      expect(originProblem(o) === null).toBe(relay(o));
    });
  }
  it("has both kinds of answer, so a constant answer fails", () => {
    expect(ORIGINS.filter(relay).length).toBeGreaterThanOrEqual(4);
    expect(ORIGINS.filter((o) => !relay(o)).length).toBeGreaterThanOrEqual(4);
  });
  it("names the relay's wire token, so the sentence comes from MESSAGES", () => {
    expect(originProblem("acme.test")).toBe("each origin must be a valid scheme://host[:port]");
  });
});

describe("projectIdProblem agrees with the relay", () => {
  const IDS = [
    "acme", "a-1", "-", "0", "a".repeat(40), "a".repeat(41), "A".repeat(40), "A" + "a".repeat(39), "a".repeat(39) + "A",
    "a_b", "a".repeat(39) + "_", "a".repeat(41) + "_", "Acme", "", "a b", " acme", "acme ", "acme\n", "ac.me", "acmé",
  ];
  const label = (id: string) => JSON.stringify(id.length > 10 ? `${id.slice(0, 3)}... (${id.length})` : id);
  for (const id of IDS) {
    it(label(id), () => {
      expect(projectIdProblem(id) === null).toBe(PROJECT_ID_RE.test(id));
    });
  }
  it("has both kinds of answer, so a constant answer fails", () => {
    expect(IDS.filter((i) => PROJECT_ID_RE.test(i)).length).toBeGreaterThanOrEqual(4);
    expect(IDS.filter((i) => !PROJECT_ID_RE.test(i)).length).toBeGreaterThanOrEqual(8);
  });
  it("names the relay's wire token, so the sentence comes from MESSAGES", () => {
    expect(projectIdProblem("Acme")).toBe("id must be [a-z0-9-]{1,40}");
    expect(projectIdProblem("acme")).toBeNull();
  });
});
