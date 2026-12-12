// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Signing in with the wrong password puts "That password isn't right." into `#msg` and nothing
 * else happens. Without a live region a screen-reader user hears nothing at all and the screen is
 * unchanged as far as they can tell. That is the product's FIRST screen.
 *
 * It is not one screen. Status messages go into containers whose id ends in `msg`: sign-in, the
 * project editor, each integration card, both wizard screens, the first run and every
 * confirmation. Those are swept here. A few regions named otherwise (an integration's `-result`,
 * the project page's key notes) carry the role too, and are not swept.
 *
 * The widget does this too: its live regions (popover.ts, annotator.ts, widget.ts) carry a role
 * alone, and popover.ts and annotator.ts explain why the role is not doubled with an explicit
 * aria-live.
 *
 * `role="status"` rather than `role="alert"` because the container carries successes ("Saved.",
 * "Connected as …") as well as failures, and every one of them answers something the operator just
 * did. Polite still announces; assertive would interrupt whatever is being read to shout a
 * confirmation. The widget's popover uses `alert` for the reporter's send failure, which is the
 * case that genuinely wants to interrupt -- the distinction is deliberate, not an inconsistency.
 *
 * Asserted over the source because the sink is written as a literal in several files and a new
 * screen should not be able to add an unannounced one.
 */
const SRC = new URL("../", import.meta.url);
const sources = readdirSync(fileURLToPath(SRC))
  .filter((f) => f.endsWith(".ts"))
  .map((f) => ({ file: f, code: readFileSync(fileURLToPath(new URL(f, SRC)), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "") }));

// Every place a status container is DECLARED, in any tag: the secret screen's is a `<p>`.
// Any id ENDING in msg, not just `msg`: an exact match misses confirmThen's `${triggerId}-msg`.
// An id that is one interpolation ends in `msg}`: a connect form's `${i.msg}`.
const DECL = new RegExp(`<[a-z]+[^>]*\\sid=["'][^"']*msg\\}?["'][^>]*>`, "g");
const LIVE = /role=["'](status|alert|log)["']|aria-live=/;

describe("status messages in the admin panel", () => {
  it("declares at least one status container, so this sweep cannot pass by finding none", () => {
    const total = sources.reduce((n, s) => n + (s.code.match(DECL)?.length ?? 0), 0);
    expect(total, "no #msg container found -- the sweep below would be vacuous").toBeGreaterThan(0);
  });

  it("finds a connect form's container, whose id is one interpolation", () => {
    const decls = sources.find((s) => s.file === "integrations.ts")?.code.match(DECL) ?? [];
    expect(decls.some((d) => d.includes("${i.msg}")), "the sweep skips integrations.ts's connect form").toBe(true);
  });

  it("announces every one of them to a screen reader", () => {
    const silent: string[] = [];
    for (const { file, code } of sources) {
      for (const decl of code.match(DECL) ?? []) if (!LIVE.test(decl)) silent.push(`${file}: ${decl}`);
    }
    expect(silent, "these status containers say nothing to a screen reader").toEqual([]);
  });
});
