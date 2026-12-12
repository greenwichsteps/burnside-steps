// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The wizard's animated pulse means something is actually happening. On step 1 it sits beside
// "Watching for the secret...", where a real poll on /session backs the claim and a
// "Check now" link is offered. A pulse with no poll behind it would be a lie rather than a
// flourish, and the relay has no submission count to poll, so no screen claims to be listening for
// the first submission.

const SRC = fileURLToPath(new URL("../wizard.ts", import.meta.url));
const src = readFileSync(SRC, "utf8");

/** The body of one exported render function, for asking what that screen does. */
function screen(name: string): string {
  const start = src.indexOf(`export function ${name}`) >= 0
    ? src.indexOf(`export function ${name}`)
    : src.indexOf(`export async function ${name}`);
  expect(start, `no ${name} in wizard.ts`).toBeGreaterThan(-1);
  const rest = src.slice(start + 10);
  const end = rest.search(/\nexport (?:async )?function /);
  return end === -1 ? rest : rest.slice(0, end);
}

// The first run's step 3 has three cases (no listening claim, no live indicator, still says what to
// do next and where the result appears), in first-run.spec.ts:
//   - no listening claim:    "step 3 makes no listening claim" (its text assertion)
//   - no live indicator:     the same test's two `.pulse` assertions (step 3, then the whole first run)
//   - what to do next and where the result appears:
//                            "step 3 shows the first project's snippet with its consent attribute"
// The property below keeps any wizard screen from adding a pulse without a poll.

/** Every render function wizard.ts exports: one per screen. */
const RENDERS = [...src.matchAll(/^export (?:async )?function (render\w+)/gm)].map((m) => m[1]!);

describe("where the pulse IS used, something is behind it", () => {
  const secret = screen("renderSecret");

  it("step one shows its indicator, because it polls", () => {
    expect(secret).toContain('class="pulse"');
    // Matches either form: a screen's own `setInterval`, or `startPolling`, whose timer pauses while
    // the tab is hidden and backs off. Pinning one timer call here would assert the mechanism, not
    // the property this test is named for.
    expect(secret, "the pulse without the poll that justifies it").toMatch(/setInterval|startPolling/);
  });

  it("control: finds the wizard's screens", () => {
    expect(RENDERS, "the pattern found no screens, so the check below covers none").toEqual(expect.arrayContaining(["renderSecret", "renderClaim"]));
  });

  // The property, rather than the two instances: any screen showing the indicator has to be doing
  // something. Every exported render function is checked, so a third screen is too.
  it.each(RENDERS)(
    "%s does not show a live indicator without a poll behind it", (name) => {
      const body = screen(name);
      if (!body.includes('class="pulse"')) return;
      expect(body, `${name} animates a live indicator and starts no poll`).toMatch(/setInterval|startPolling/);
    },
  );
});
