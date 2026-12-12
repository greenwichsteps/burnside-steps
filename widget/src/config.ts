import type { WidgetConfig } from "./types";

const MODES = new Set(["on", "query", "manual", "key"]);

/**
 * `data-consent="deferred"` holds everything until start() is called.
 *
 * AN UNRECOGNIZED VALUE DEFERS, and says so. The two failure directions are not symmetric.
 * Deferring when you did not mean to gives a widget that does not appear, which someone notices in
 * seconds. Not deferring when you did mean to gives silent collection on every visitor, which
 * someone notices when a regulator asks. A privacy control should fail in the direction that is
 * loud, so a typo costs a console error and a missing launcher rather than a disclosure.
 *
 * Empty is the exception, and it is not a special case so much as the absence of one: an attribute
 * templated as `data-consent="${consent}"` with nothing to put in it renders empty, and treating that
 * as a request to defer would switch off every embed built that way. Absent and empty both
 * mean "not configured".
 */
function readDeferred(raw: string | null): boolean {
  if (raw === null || raw.trim() === "") return false;
  if (raw.trim() === "deferred") return true;
  console.error(
    `[BurnsideSteps] data-consent="${raw}" is not a value I understand; the only one is "deferred". ` +
    "Deferring anyway, because that is the safe direction: nothing will load until " +
    "window.BurnsideSteps.start() is called.",
  );
  return true;
}

export function readConfig(scriptEl: HTMLScriptElement | null): WidgetConfig | null {
  if (!scriptEl) { console.error("[BurnsideSteps] no script element found"); return null; }
  const projectId = scriptEl.getAttribute("data-project");
  if (!projectId) { console.error("[BurnsideSteps] data-project attribute is required"); return null; }

  let relay = scriptEl.getAttribute("data-relay") ?? "";
  if (!relay) {
    try { relay = new URL(scriptEl.src).origin; }
    catch { console.error("[BurnsideSteps] cannot derive relay origin"); return null; }
  }
  const rawMode = scriptEl.getAttribute("data-mode") ?? "on";
  const mode = (MODES.has(rawMode) ? rawMode : "on") as WidgetConfig["mode"];
  // A CSS selector list whose matches are left out of the screenshot entirely. The page's own
  // author is the only one who knows which parts of it are sensitive; without this, capture renders
  // document.body whole, with no allowlist, no denylist and no masking of any kind.
  const mask = scriptEl.getAttribute("data-mask")?.trim() || undefined;
  // Console capture is on by default; operators can opt out per-embed with data-console="off"
  // to avoid forwarding page/third-party console output (which may contain secrets) into the
  // issue tracker.
  const consoleCapture = scriptEl.getAttribute("data-console") !== "off";
  // Opt-in, so presence alone enables it (`data-dry-run` with no value). "false" is
  // honored so the attribute can be templated without conditionally omitting it.
  // Capture and annotation still run for real; only the submit is skipped.
  const dryRun = scriptEl.hasAttribute("data-dry-run") && scriptEl.getAttribute("data-dry-run") !== "false";
  const deferred = readDeferred(scriptEl.getAttribute("data-consent"));
  return { projectId, relay: relay.replace(/\/$/, ""), mode, ...(mask ? { mask } : {}), consoleCapture, ...(dryRun ? { dryRun: true } : {}), ...(deferred ? { deferred: true } : {}) };
}
