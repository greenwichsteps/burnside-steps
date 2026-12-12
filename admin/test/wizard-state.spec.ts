import { describe, it, expect } from "vitest";
import { resolveStep, buildSnippet, effectiveMode, snippetAttr } from "../wizard-state";

describe("resolveStep", () => {
  const base = { setupReady: false, setup: false, authed: false };
  it("routes to secret when the setup token is not yet set", () => {
    expect(resolveStep({ ...base, setupReady: false, setup: false })).toBe("secret");
  });
  it("routes to claim when the secret is set but not yet claimed", () => {
    expect(resolveStep({ ...base, setupReady: true, setup: false })).toBe("claim");
  });
  it("routes to login when claimed but no session", () => {
    expect(resolveStep({ ...base, setup: true, authed: false })).toBe("login");
  });
  // A tracker and a project are the first run's business on Projects (first-run.spec.ts), so an
  // authed operator always reaches the panel.
  it("routes to panel whenever the operator is signed in", () => {
    expect(resolveStep({ setupReady: true, setup: true, authed: true })).toBe("panel");
  });
  it("prefers claim/secret over the signed-in branch", () => {
    expect(resolveStep({ setupReady: false, setup: false, authed: true })).toBe("secret");
    expect(resolveStep({ setupReady: true, setup: false, authed: true })).toBe("claim");
  });
});

describe("buildSnippet", () => {
  it("builds a one-line script tag that loads the widget from the relay's origin", () => {
    expect(buildSnippet("https://relay.example.com", "acme")).toBe(
      '<script src="https://relay.example.com/widget.js" type="module" data-project="acme"></script>'
    );
  });
});

describe("effectiveMode", () => {
  it("resolves to key when an access key is set, regardless of stored mode", () => {
    expect(effectiveMode({ mode: "on", accessKey: "0123456789abcdef" })).toBe("key");
    expect(effectiveMode({ accessKey: "0123456789abcdef" })).toBe("key");
  });
  it("falls back to the stored mode, then to on", () => {
    expect(effectiveMode({ mode: "query" })).toBe("query");
    expect(effectiveMode({ mode: "manual" })).toBe("manual");
    expect(effectiveMode({})).toBe("on");
  });
});

describe("snippetAttr", () => {
  it("omits the attribute for the default on mode", () => {
    expect(snippetAttr("on")).toBeUndefined();
  });
  it("returns the mode for every non-default mode", () => {
    expect(snippetAttr("key")).toBe("key");
    expect(snippetAttr("query")).toBe("query");
    expect(snippetAttr("manual")).toBe("manual");
  });
});
