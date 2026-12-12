import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConsoleEntry } from "../src/types";

// The wiring half. widget.spec.ts proves FeedbackWidget captures inside quiet() when it is handed
// one; only index.ts hands it one, and a boot that dropped the argument would leave that spec green
// while every real report went back to carrying the capture library's warnings. So this boots
// the real entry point and asks the widget it built.
type Quiet = <T>(work: () => Promise<T>) => Promise<T>;
const built = vi.hoisted(() => ({ args: [] as unknown[][] }));
vi.mock("../src/widget", () => ({
  FeedbackWidget: class {
    constructor(...args: unknown[]) { built.args.push(args); }
    mount() {}
  },
}));

const METHODS = ["log", "info", "warn", "error"] as const;
let originals: Record<string, unknown> = {};

function embed(attrs: Record<string, string>): void {
  const el = document.createElement("script");
  el.src = "https://relay.example.com/widget.js";
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.head.appendChild(el);
}
async function boot(attrs: Record<string, string>) {
  embed(attrs);
  vi.resetModules();
  await import("../src/index");
  expect(built.args, "index.ts built no widget, so nothing below was tested").toHaveLength(1);
  const [, getLog, quiet] = built.args[0] as [unknown, () => ConsoleEntry[], Quiet | undefined];
  return { getLog, quiet };
}

beforeEach(() => {
  built.args = [];
  document.head.innerHTML = "";
  delete (window as unknown as { BurnsideSteps?: unknown }).BurnsideSteps;
  originals = Object.fromEntries(METHODS.map((m) => [m, console[m]]));
  // Muted BEFORE boot, so the buffer index.ts installs wraps these and the test output stays clean.
  for (const m of METHODS) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  // The entry point installs for the page's lifetime and never uninstalls; put the console back.
  for (const m of METHODS) (console as unknown as Record<string, unknown>)[m] = originals[m];
  vi.restoreAllMocks();
});

describe("booting the widget", () => {
  it("hands it a quiet() that keeps the capture's own output out of the report", async () => {
    const { getLog, quiet } = await boot({ "data-project": "p" });
    expect(typeof quiet, "the widget was built without quiet(), so captures log into reports").toBe("function");
    console.log("page line");
    await quiet!(async () => { console.warn("[snapdom] from the capture"); });
    const texts = getLog().map((e) => e.text);
    expect(texts, "control: this getLog is the live buffer").toContain("page line");
    expect(texts).not.toContain("[snapdom] from the capture");
  });

  // data-console="off" installs no buffer, so there is nothing to quiet; the widget's default runs
  // the capture unchanged.
  it("hands it none when console capture is off", async () => {
    const { getLog, quiet } = await boot({ "data-project": "p", "data-console": "off" });
    expect(quiet).toBeUndefined();
    expect(getLog()).toEqual([]);
  });
});
