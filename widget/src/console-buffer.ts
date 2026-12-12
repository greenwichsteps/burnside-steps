import type { ConsoleEntry } from "./types";

const MAX_ENTRIES = 50;
const MAX_TEXT = 500;
const MAX_SERIALIZED_BYTES = 20 * 1024;

/** A cut at a UTF-16 boundary can leave half an emoji, which some trackers refuse. */
export function cut(s: string, n: number): string {
  const out = s.slice(0, n);
  return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out;
}

/**
 * An Error, or anything shaped like one (an error from another frame fails instanceof):
 * JSON.stringify of an Error is "{}", because name, message and stack aren't own enumerable
 * properties, so `console.error("Checkout failed:", e)` would reach the issue as
 * "Checkout failed: {}".
 * The error's own fields (an Axios or Firebase `code`) follow, then the stack, which the length
 * cap trims.
 */
function describeError(a: { name: string; message: string; stack?: unknown }): string {
  let own = "";
  try { own = JSON.stringify(a); } catch { /* circular */ }
  const extra = own && own !== "{}" ? ` ${own.replace(/,?"stack":"(?:[^"\\]|\\.)*"/, "").replace(/^\{,/, "{")}` : "";
  const stack = typeof a.stack === "string" ? a.stack.split("\n").slice(1).join("\n") : "";
  return `${a.name}: ${a.message}${extra === " {}" ? "" : extra}${stack ? `\n${stack}` : ""}`;
}
const isErrorLike = (a: unknown): a is { name: string; message: string; stack?: unknown } =>
  !!a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string" && typeof (a as { message?: unknown }).message === "string"
  && (a instanceof Error || "stack" in a);

function stringifyArgs(args: unknown[]): string {
  return cut(args
    .map((a) => {
      if (typeof a === "string") return a;
      if (isErrorLike(a)) return describeError(a);
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(" "), MAX_TEXT);
}

// Each entry is stored with its own serialized length so the running total is maintained
// incrementally. Calling JSON.stringify(buffer) inside the trim loop would make every console call
// on the HOST PAGE re-serialize up to 50 entries (~25KB). This code patches the customer's console,
// so a chatty app would pay that on every single log line. The only serialization per call is of
// the one new entry (~500 bytes).
//
// JSON.stringify of an array is exactly "[" + entries joined by "," + "]", so the total is
// 2 brackets + the sum of entry lengths + (n - 1) commas. Storing size alongside the entry
// (rather than in a parallel array) makes the two impossible to desync.
interface Buffered { entry: ConsoleEntry; size: number }

export interface ConsoleBuffer {
  /** The entries captured so far, oldest first. */
  snapshot: () => ConsoleEntry[];
  /**
   * Restore the original console methods and detach the window listeners. Production installs
   * once for the page lifetime and never calls this; tests must, because without it each install
   * wraps the previous one and a single console.log runs every stacked layer's push.
   */
  uninstall: () => void;
  /**
   * Runs `work` with recording suspended, so what the widget itself causes to be logged
   * -- the capture library's warnings, mostly -- never reaches a report as though the page had
   * logged it. The output still goes to the real console. A counter rather than a flag, so the
   * first of two overlapping captures finishing does not unmute the second.
   */
  quiet: <T>(work: () => Promise<T>) => Promise<T>;
}

export function installConsoleBuffer(): ConsoleBuffer {
  const buffered: Buffered[] = [];
  let sizeSum = 0;
  const serializedLength = () => (buffered.length ? 2 + sizeSum + buffered.length - 1 : 2);
  const drop = () => { sizeSum -= buffered.shift()!.size; };

  let quietDepth = 0;
  const push = (level: string, text: string) => {
    if (quietDepth > 0) return;
    const entry: ConsoleEntry = { level, ts: Date.now(), text: cut(text, MAX_TEXT) };
    buffered.push({ entry, size: JSON.stringify(entry).length });
    sizeSum += buffered[buffered.length - 1]!.size;
    if (buffered.length > MAX_ENTRIES) drop();
    // `buffered.length` guards the loop as well as the size: an entry is capped at MAX_TEXT so
    // it can never exceed MAX_SERIALIZED_BYTES alone, but draining to empty must terminate
    // regardless rather than relying on that.
    while (buffered.length && serializedLength() > MAX_SERIALIZED_BYTES) drop();
  };

  const levels: Array<"log" | "info" | "warn" | "error"> = ["log", "info", "warn", "error"];
  // Keep the UNBOUND original so uninstall can put back the exact reference it replaced. Restoring
  // a `.bind(console)` copy would behave the same but compare unequal, which breaks any caller
  // (vi.spyOn included) that restores by identity.
  const originals = new Map<string, (...args: unknown[]) => void>();
  for (const level of levels) {
    const original = console[level] as (...args: unknown[]) => void;
    originals.set(level, original);
    console[level] = (...args: unknown[]) => { push(level, stringifyArgs(args)); original.apply(console, args); };
  }

  const onError = (e: ErrorEvent) => push("error", `${e.message} @ ${e.filename}:${e.lineno}`);
  const onRejection = (e: Event) => push("error", `Unhandled rejection: ${String((e as PromiseRejectionEvent).reason)}`);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  return {
    snapshot: () => buffered.map((b) => b.entry),
    quiet: async (work) => {
      quietDepth++;
      try { return await work(); } finally { quietDepth--; }
    },
    uninstall: () => {
      for (const level of levels) console[level] = originals.get(level)!;
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    },
  };
}
