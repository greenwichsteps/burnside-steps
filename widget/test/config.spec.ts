import { describe, it, expect } from "vitest";
import { readConfig } from "../src/config";

function script(attrs: Record<string, string>): HTMLScriptElement {
  const s = document.createElement("script");
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  return s;
}

describe("readConfig", () => {
  it("derives relay origin from src", () => {
    const c = readConfig(script({ src: "https://relay.example.com/widget.js", "data-project": "acme" }));
    expect(c).toEqual({ projectId: "acme", relay: "https://relay.example.com", mode: "on", consoleCapture: true });
  });
  // Dry run is a SUBMISSION axis, deliberately separate from data-mode, which is a
  // VISIBILITY axis. Every combination is meaningful (a keyboard-triggered demo widget,
  // for instance), so folding it into mode would make some of them unexpressible.
  it("is not dry-run by default", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme" }));
    expect(c!.dryRun).toBeFalsy();
  });
  it("enables dry-run from a valueless data-dry-run", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-dry-run": "" }));
    expect(c!.dryRun).toBe(true);
  });
  it("treats data-dry-run='false' as off, so the attribute can be templated", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-dry-run": "false" }));
    expect(c!.dryRun).toBeFalsy();
  });
  it("keeps dry-run independent of mode", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-mode": "key", "data-dry-run": "" }));
    expect(c!.mode).toBe("key");
    expect(c!.dryRun).toBe(true);
  });
  it("defaults consoleCapture on and honors data-console='off'", () => {
    const on = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme" }));
    expect(on!.consoleCapture).toBe(true);
    const off = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-console": "off" }));
    expect(off!.consoleCapture).toBe(false);
  });
  it("honors data-relay override and data-mode", () => {
    const c = readConfig(script({ src: "https://cdn.example.com/widget.js", "data-project": "acme", "data-relay": "https://r.example.com", "data-mode": "query" }));
    expect(c!.relay).toBe("https://r.example.com");
    expect(c!.mode).toBe("query");
  });
  it("returns null when data-project missing", () => {
    expect(readConfig(script({ src: "https://r.example.com/widget.js" }))).toBeNull();
  });
  it("falls back to mode 'on' for an invalid mode", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-mode": "bogus" }));
    expect(c!.mode).toBe("on");
  });
  it("returns null for a null script element", () => {
    expect(readConfig(null)).toBeNull();
  });
  it("accepts data-mode 'key'", () => {
    const c = readConfig(script({ src: "https://r.example.com/widget.js", "data-project": "acme", "data-mode": "key" }));
    expect(c!.mode).toBe("key");
  });
});
