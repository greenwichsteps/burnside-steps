import { describe, it, expect, vi, afterEach } from "vitest";
import { installConsoleBuffer } from "../src/console-buffer";

const MAX_SERIALIZED_BYTES = 20 * 1024;

// Install through this, never directly, so every patch is detached after the test. Installing
// without uninstalling wraps the previous install, and one console.log then runs every stacked
// layer's push, so a count assertion reads a multiple of its true value.
const pending: Array<() => void> = [];
function install() {
  const handle = installConsoleBuffer();
  pending.push(handle.uninstall);
  return handle;
}
afterEach(() => { while (pending.length) pending.pop()!(); });

describe("installConsoleBuffer", () => {
  it("captures console.log entries and calls through", () => {
    const original = vi.spyOn(console, "log").mockImplementation(() => {});
    const { snapshot } = install();
    console.log("hello", 42);
    expect(original).toHaveBeenCalledWith("hello", 42);
    const entries = snapshot();
    expect(entries.at(-1)!.level).toBe("log");
    expect(entries.at(-1)!.text).toContain("hello");
    expect(entries.at(-1)!.text).toContain("42");
    original.mockRestore();
  });

  it("keeps only the last 50 entries", () => {
    const { snapshot } = install();
    for (let i = 0; i < 70; i++) console.log("n" + i);
    expect(snapshot()).toHaveLength(50);
    expect(snapshot()[0]!.text).toContain("n20");
  });

  it("truncates entry text to 500 chars", () => {
    const { snapshot } = install();
    console.log("z".repeat(900));
    expect(snapshot().at(-1)!.text.length).toBe(500);
  });

  it("records window error events", () => {
    const { snapshot } = install();
    window.dispatchEvent(new ErrorEvent("error", { message: "kaboom" }));
    expect(snapshot().some((e) => e.level === "error" && e.text.includes("kaboom"))).toBe(true);
  });

  it("keeps the serialized total under 20KB even with 50 max-length entries", () => {
    const { snapshot } = install();
    for (let i = 0; i < 50; i++) console.log("z".repeat(900)); // each truncates to 500 chars
    const entries = snapshot();
    expect(JSON.stringify(entries).length).toBeLessThanOrEqual(20 * 1024);
  });

  // The size bookkeeping is incremental, so it has to track what JSON.stringify
  // actually produces. Asserting only "under 20KB" would not catch an over-conservative count,
  // which silently throws away console history the operator needs. So assert the tight
  // property instead: the buffer holds the MAXIMUM number of entries that fit. One more would
  // overflow. That pins both directions of a drift in the accounting.
  it("retains as many entries as fit under the cap, not fewer", () => {
    const { snapshot } = install();
    for (let i = 0; i < 50; i++) console.log("z".repeat(900)); // each truncates to 500 chars
    const entries = snapshot();
    const bytes = JSON.stringify(entries).length;
    const perEntry = JSON.stringify(entries[0]).length;

    expect(bytes).toBeLessThanOrEqual(MAX_SERIALIZED_BYTES);
    expect(bytes + perEntry + 1).toBeGreaterThan(MAX_SERIALIZED_BYTES); // +1 for the joining comma
  });

  // Escapable characters are what make a serialized length differ from the raw text length, so
  // they are the case an incremental counter is most likely to get wrong.
  it("accounts for escaped characters when measuring entries", () => {
    const { snapshot } = install();
    for (let i = 0; i < 60; i++) console.log(`${'"\\\n\t'.repeat(120)}${i}`);
    const entries = snapshot();
    expect(JSON.stringify(entries).length).toBeLessThanOrEqual(MAX_SERIALIZED_BYTES);
    // Escaping roughly doubles each entry, so the size cap must bite well before the 50-entry
    // cap. If escapes were counted as raw length this would still be sitting at 50.
    expect(entries.length).toBeLessThan(50);
  });

  // Without an uninstall, every install in this file stacks another layer of patches on console,
  // so one console.log runs N pushes and a count reads 120 instead of 20, like a real regression.
  // These pin the install/uninstall lifecycle.
  it("restores the original console methods on uninstall", () => {
    const before = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    const { uninstall } = installConsoleBuffer();
    expect(console.log).not.toBe(before.log);
    uninstall();
    expect(console.log).toBe(before.log);
    expect(console.info).toBe(before.info);
    expect(console.warn).toBe(before.warn);
    expect(console.error).toBe(before.error);
  });

  // The assertion that matters is on the FIRST buffer: if uninstall did not really detach the
  // patch, the first install would still be capturing and this would read 1, not 0. Asserting
  // only that the second buffer captured would pass even with the patches still stacked.
  it("stops capturing after uninstall, so a later install does not stack onto it", () => {
    const first = installConsoleBuffer();
    first.uninstall();
    const second = installConsoleBuffer();
    console.log("only-second");
    second.uninstall();
    expect(second.snapshot().some((e) => e.text.includes("only-second"))).toBe(true);
    expect(first.snapshot()).toHaveLength(0);
  });

  // The window listeners leak the same way the console patches do. An uninstall that left these
  // attached would still stack on every install.
  it("stops recording window error events after uninstall", () => {
    const { snapshot, uninstall } = installConsoleBuffer();
    uninstall();
    window.dispatchEvent(new ErrorEvent("error", { message: "after-uninstall" }));
    window.dispatchEvent(new Event("unhandledrejection"));
    expect(snapshot()).toHaveLength(0);
  });

  // NOTE: the per-call serialization cost (the point of the incremental count) is deliberately NOT
  // asserted here. The only way to observe it is to spy on JSON.stringify, and that is a global
  // built-in vitest itself uses to ship results back from the worker -- doing so kills the run.
  // The behavioral guarantees above are what a caller can actually depend on, and the exactness
  // test is what would catch the accounting drifting; the cost itself is argued in the source.
});

// The capture library logs to the console while it works -- "[snapDOM] Network/CORS issue while
// fetching ...", "kept its natural width and may re-wrap" -- and the report is read AFTER the
// capture, so without quiet() every report carries those lines as if the customer's page had logged
// them. A developer reading "CORS issue" in a bug report goes looking for a problem their page does
// not have.
describe("quiet(): what the widget logs while it works is not the page's", () => {
  it("leaves out anything logged while the work runs", async () => {
    const { snapshot, quiet } = install();
    await quiet(async () => { console.warn("[snapDOM] Network/CORS issue while fetching"); console.error("deepClone failed:"); });
    expect(snapshot().map((e) => e.text).join("\n")).not.toMatch(/snapDOM|deepClone/);
  });

  // The window is the work and nothing wider: a quiet that swallowed everything would pass the
  // test above too.
  it("keeps what the page logged before and after", async () => {
    const { snapshot, quiet } = install();
    console.log("before");
    await quiet(async () => { console.log("during"); });
    console.log("after");
    expect(snapshot().map((e) => e.text)).toEqual(["before", "after"]);
  });

  // Nothing is hidden from the developer watching DevTools, only from the report.
  it("still passes the output through to the real console", async () => {
    const original = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { quiet } = install();
    await quiet(async () => { console.warn("from the capture"); });
    expect(original).toHaveBeenCalledWith("from the capture");
    original.mockRestore();
  });

  it("resumes recording when the work throws, and passes the error on", async () => {
    const { snapshot, quiet } = install();
    await expect(quiet(async () => { throw new Error("capture blew up"); })).rejects.toThrow("capture blew up");
    console.log("after a failed capture");
    expect(snapshot().at(-1)?.text).toBe("after a failed capture");
  });

  // Two presses in quick succession overlap; the first finishing must not unmute the second.
  it("stays quiet until the last of two overlapping runs finishes", async () => {
    const { snapshot, quiet } = install();
    let releaseFirst!: () => void;
    const first = quiet(() => new Promise<void>((r) => { releaseFirst = r; }));
    let releaseSecond!: () => void;
    const second = quiet(() => new Promise<void>((r) => { releaseSecond = r; }));
    releaseFirst(); await first;
    console.warn("still inside the second capture");
    releaseSecond(); await second;
    expect(snapshot().map((e) => e.text)).not.toContain("still inside the second capture");
  });

  it("returns the work's result", async () => {
    const { quiet } = install();
    expect(await quiet(async () => 42)).toBe(42);
  });
});

// The commonest way an app logs a caught error: JSON.stringify of an Error is "{}", so the issue
// would say "Checkout failed: {}" and nothing else.
describe("logged errors keep their message", () => {
  it("an Error argument is written as its name and message, with its own fields", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { snapshot } = install();
    const e = Object.assign(new TypeError("price is undefined"), { code: "ERR_PRICE" });
    console.error("Checkout failed:", e);
    const text = snapshot().at(-1)!.text;
    expect(text).toMatch(/^Checkout failed: TypeError: price is undefined/);
    expect(text, "the error's own fields are dropped").toContain('"code":"ERR_PRICE"');
    expect(text).not.toContain("{}");
    quiet.mockRestore();
  });

  it("an error-shaped object from another frame (no instanceof) is handled the same way", () => {
    const { snapshot } = install();
    console.log({ name: "FirebaseError", message: "Missing permissions", stack: "FirebaseError: Missing permissions\n    at x" });
    expect(snapshot().at(-1)!.text).toMatch(/^FirebaseError: Missing permissions/);
  });

  it("a cut never leaves half an emoji at the end", () => {
    const { snapshot } = install();
    console.log("x".repeat(499) + "😀tail");
    const text = snapshot().at(-1)!.text;
    expect(text.length).toBeLessThanOrEqual(500);
    expect(/[\uD800-\uDBFF]$/.test(text), "a lone high surrogate was kept").toBe(false);
  });
});
