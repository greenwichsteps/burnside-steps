import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const typesUrl = new URL("../src/types.ts", import.meta.url);
const exampleUrl = new URL("../.dev.vars.example", import.meta.url);

// relay/.dev.vars.example is the template local development copies into relay/.dev.vars, and the
// one file that lists the Worker's secrets for someone learning what is configurable. A secret
// missing from it is one a new operator never learns to set: without ADMIN_SETUP_TOKEN, /admin
// cannot be claimed.
//
// The Env interface is the source of truth for what counts as a secret. `pnpm -r typecheck` fails
// on any env.X not declared there, so this derivation cannot miss a secret the source reads. A
// field typed `string` is a secret; KVNamespace / R2Bucket / RateLimiter / DurableObjectNamespace
// are bindings declared in wrangler.jsonc, and PROJECT_MAP is a Record the Node self-host supplies
// from process.env rather than from .dev.vars.
function envBlock(): string {
  const src = readFileSync(typesUrl, "utf8");
  const start = src.indexOf("export interface Env {");
  if (start === -1) throw new Error("no `export interface Env {` in src/types.ts");
  const end = src.indexOf("\n}", start);
  if (end === -1) throw new Error("unterminated Env interface in src/types.ts");
  return src.slice(start, end);
}

// Both syntactic forms: `NAME: string;` and `NAME?: string;`.
function secretsFromEnv(): string[] {
  return [...envBlock().matchAll(/^\s*([A-Z_][A-Z0-9_]*)\??:\s*string;/gm)].map((m) => m[1]!).sort();
}

// A declaration is a line whose first non-whitespace character starts the key. A `#`-commented line
// is NOT one, so this does not credit it. That distinction is load-bearing, because the file carries
// comments that name variables, including one about DEMO_TEAM_ID that exists to say the variable is
// NOT read from here.
function declaredInExample(): string[] {
  return readFileSync(exampleUrl, "utf8")
    .split("\n")
    .map((line) => /^([A-Z_][A-Z0-9_]*)=/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m[1]!)
    .sort();
}

describe("dev vars example", () => {
  // If the Env-block regex stops matching, the derived set goes empty and both checks below pass
  // trivially, forever, in silence. A non-empty assertion is not enough on its own, because the
  // breakage to fear is partial: a regex that matches one syntactic form but not the other.
  //
  // Every string field on Env is currently OPTIONAL, so there is one form to prove and one anchor
  // proves it. A regex that matched only the required form would derive ZERO names, which the
  // toContain catches outright, so one anchor is sufficient.
  it("parses the optional string form out of the Env interface", () => {
    expect(secretsFromEnv()).toContain("ADMIN_SETUP_TOKEN");

    // The anchor only proves what it proves if it is still the form it was chosen for.
    expect(envBlock()).toMatch(/^\s*ADMIN_SETUP_TOKEN\?: string;/m);

    // And "one form" is a premise, not a standing fact, so assert it rather than assume it. If Env
    // ever gains a required `NAME: string;` secret this fails: add a second anchor for it above,
    // rather than deleting this line to make the red go away.
    expect(envBlock()).not.toMatch(/^\s*[A-Z_][A-Z0-9_]*: string;/m);
  });

  it("declares every secret the relay reads", () => {
    const declared = declaredInExample();
    const missing = secretsFromEnv().filter((s) => !declared.includes(s));
    expect(missing, `not declared in relay/.dev.vars.example: ${missing.join(", ")}`).toEqual([]);
  });

  // The same failure running backwards, and just as silent: a secret deleted from the code leaves a
  // stale entry that tells operators to set something nothing reads.
  it("declares nothing that is not a secret", () => {
    const secrets = secretsFromEnv();
    const extra = declaredInExample().filter((k) => !secrets.includes(k));
    expect(extra, `declared in relay/.dev.vars.example but not a string field on Env: ${extra.join(", ")}`).toEqual([]);
  });
});
