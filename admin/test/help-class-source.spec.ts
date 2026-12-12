// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The source half of help-class.spec.ts (which renders the screens).
// The templates a render here does not reach (updateShareHint with no key typed, a step no fixture
// opens) are covered by reading the source: every remaining `.ds-help` in an admin module is
// listed below with what it is, so a new one outside the list fails. Comments are stripped first,
// and the token is built from parts so this file does not match itself.
const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const HELP = new RegExp("(?<![\\w-])ds-" + "help(?![\\w-])", "g");
/**
 * Each legitimate use: the module, and text unique to the markup around it. All are hints inside a
 * `.ds-field`.
 */
const ALLOWED: [file: string, context: string][] = [
  ["status.ts", 'hint.className = "'],
  ["project-page.ts", "data-field-hint id="],
  ["project-page.ts", 'id="requireConsent-help"'],
  ["project-page.ts", 'id="mode-${m}-help"'],
  ["screenshots.ts", 'id="shot-submission-help"'],
  ["integrations.ts", 'id="${p}-name-hint"'],
  // The connect form's key field, the first run's tracker choices, a repository field's fixed line.
  ["integrations.ts", 'id="${i.token}-hint"'],
  ["first-run.ts", 'id="fr-kind-help"'],
  ["first-run.ts", 'id="fr-kind-about"'],
  ["project-page.ts", 'id="${id}-about"'],
];
/** The markup around each use in `code`. */
const uses = (code: string) => [...code.matchAll(HELP)].map((m) => code.slice(Math.max(0, m.index! - 60), m.index! + 140));
/** The uses in `src` that no entry for `file` explains, as the context around each. */
function unlisted(file: string, src: string): string[] {
  return uses(stripComments(src)).filter((ctx) => !ALLOWED.some(([f, c]) => f === file && ctx.includes(c)));
}
const ADMIN = fileURLToPath(new URL("../", import.meta.url));
describe("source: every .ds-help in an admin module is a listed field hint", () => {
  const files = readdirSync(ADMIN).filter((f) => f.endsWith(".ts"));

  it("reads the modules, and each listed use still exists", () => {
    expect(files, "control: the sweep missed project-page.ts").toContain("project-page.ts");
    for (const [f, c] of ALLOWED) {
      const around = uses(stripComments(readFileSync(ADMIN + f, "utf8")));
      expect(around.some((ctx) => ctx.includes(c)), `stale allowlist entry: ${f} / ${c} is not beside a use`).toBe(true);
    }
  });

  it("no module has an unlisted use", () => {
    expect(files.flatMap((f) => unlisted(f, readFileSync(ADMIN + f, "utf8")).map((c) => `${f}: ${c.replace(/\s+/g, " ")}`))).toEqual([]);
  });

  it("control: an injected offender is reported, and a comment about the class is not", () => {
    const base = readFileSync(ADMIN + "status.ts", "utf8");
    expect(unlisted("status.ts", base), "control: status.ts has an unlisted use already").toEqual([]);
    expect(unlisted("status.ts", base + '\nconst x = `<p class="ds-' + 'help">An explanation</p>`;')).toHaveLength(1);
    expect(unlisted("status.ts", base + "\n// ds-" + "help is for fields\n")).toEqual([]);
  });
});
