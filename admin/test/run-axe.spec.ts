// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import axe from "axe-core";
import { runAxe, AXE_TIMEOUT } from "./helpers/run-axe";

// A second run started while one is still going must wait for it, not throw.
describe("runAxe", () => {
  const opts = { resultTypes: ["violations"], rules: { "color-contrast": { enabled: false } } } as axe.RunOptions;

  it("control: plain axe.run refuses a second run while one is going", async () => {
    document.body.innerHTML = "<main><h1>Page</h1><button>Save</button></main>";
    const first = axe.run(document.body, opts);
    // It throws on the spot rather than returning a rejected promise.
    expect(() => axe.run(document.body, opts)).toThrow(/already running/i);
    await first;
  }, AXE_TIMEOUT);

  it("queues a second run behind the first, and both complete", async () => {
    document.body.innerHTML = "<main><h1>Page</h1><button>Save</button></main>";
    const [a, b] = await Promise.all([runAxe(document.body, opts), runAxe(document.body, opts)]);
    expect(a.violations).toEqual([]);
    expect(b.violations).toEqual([]);
  }, AXE_TIMEOUT);

  it("still runs after an earlier run failed", async () => {
    await expect(runAxe("#does-not-exist", opts)).rejects.toThrow();
    document.body.innerHTML = "<main><h1>Page</h1></main>";
    expect((await runAxe(document.body, opts)).violations).toEqual([]);
  }, AXE_TIMEOUT);
});
