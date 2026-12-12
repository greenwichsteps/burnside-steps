import { installConsoleBuffer } from "./console-buffer";
import type { ConsoleEntry } from "./types";
import { readConfig } from "./config";
import { FeedbackWidget } from "./widget";

/**
 * Nothing at all happens until start() when the embed says so.
 *
 * Otherwise, on a default `data-mode="on"` embed, three things happen before the visitor does
 * anything: installConsoleBuffer patches console.* and begins retaining output, mount() inserts the
 * widget and reads localStorage for the rail's stored position, and a visible rail fetches
 * widget-config from the relay. In `key` mode a POST carrying the key from the page's query string
 * too.
 *
 * `manual` mode makes no request until the widget is shown, but it has still patched the console
 * and read storage. The default does all three, and the default is what customers install, so
 * without this an EU/UK customer would have no supported way to gate any of it short of templating
 * the embed away entirely.
 *
 * WHY A FUNCTION RATHER THAN AN ATTRIBUTE THE OPERATOR FLIPS. Consent is a per-visitor answer, not
 * a per-site setting, and only the customer's own banner knows it. So the script loads normally,
 * costs one request they were making anyway, and waits. Any CMP can drive that: one call from the
 * accept handler.
 *
 * The whole boot is inside start(), rather than mounting eagerly and hiding: a hidden widget has
 * still patched the console and read the visitor's storage, which is the collection this exists to
 * prevent. Deferred means not begun, not begun-and-invisible.
 */
function boot(): void {
  // A module script has no document.currentScript, so the widget finds its tag by its own URL.
  // A name match, `script[src*="widget.js"]`, never matches a pinned embed
  // (`widget-<version>.<hash>.js`), so alone it would leave a pinned install logging "no script
  // element found" and stopping. It stays last, for a bundle that is somehow not loaded as a module.
  const self = (document.currentScript as HTMLScriptElement | null)
    ?? [...document.querySelectorAll<HTMLScriptElement>("script[src]")].find((s) => s.src === import.meta.url)
    ?? document.querySelector<HTMLScriptElement>('script[src*="widget.js"]');
  const config = readConfig(self);
  if (!config) return;

  let widget: FeedbackWidget | null = null;

  const begin = () => {
    // Idempotent. A banner that fires its accept handler twice, or a site that calls start() on
    // every route change, must not end up with two widgets on the page.
    if (widget) return;
    // Install (and start buffering) console capture only when the embed opts in (default on);
    // data-console="off" skips it entirely so nothing is captured or forwarded.
    // The buffer lives for the page lifetime, so the uninstall handle is deliberately dropped here;
    // it exists for tests, which install repeatedly.
    const buffer = config.consoleCapture === false ? null : installConsoleBuffer();
    const getLog: () => ConsoleEntry[] = buffer ? buffer.snapshot : () => [];
    widget = new FeedbackWidget(config, getLog, buffer?.quiet);
    widget.mount();
  };

  // Named so the error says what to do rather than that something went wrong. A host calling
  // open() before start() is more likely to be a wiring mistake than a consenting visitor, and
  // treating it as consent would let a programmatic call bypass the gate this exists to be.
  const needsStart = (method: string) => {
    console.error(
      `[BurnsideSteps] ${method}() was called before consent. This embed has data-consent="deferred", ` +
      "so call window.BurnsideSteps.start() from your consent banner first.",
    );
  };

  const api = {
    start: () => begin(),
    open: () => { if (!widget) return needsStart("open"); return widget.open(); },
    show: () => { if (!widget) return needsStart("show"); return widget.show(); },
    hide: () => { if (!widget) return needsStart("hide"); return widget.hide(); },
  };

  const publish = () => { (window as unknown as { BurnsideSteps: unknown }).BurnsideSteps = api; };

  if (config.deferred) {
    // Published immediately, and this is the load-bearing half: there has to be something to call
    // before the visitor has consented, or consenting is impossible.
    publish();
    return;
  }

  const start = () => { begin(); publish(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

boot();
