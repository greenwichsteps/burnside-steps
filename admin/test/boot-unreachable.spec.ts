import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * `apiFor` returns `status: 0` when a request never got an answer (offline, DNS, aborted). Read as
 * a body alone, an unreachable relay yields `{}`, and `resolveStep({setup: false, setupReady:
 * false})` returns "secret" -- the FIRST-RUN wizard. An operator whose connection dropped would be
 * shown "Set the setup secret" and told to run `wrangler secret put ADMIN_SETUP_TOKEN` against a
 * relay that is already set up and working.
 *
 * That is worse than showing nothing. A blank page is confusing; this is confidently wrong, and
 * following it rotates a working deployment's setup token for no reason.
 */

async function boot(routes: Record<string, { status: number; body?: unknown }>) {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => {
    const key = Object.keys(routes).find((k) => String(u).includes(k));
    if (!key) return new Response("{}", { status: 200 });
    const r = routes[key]!;
    // status 0 is not a real HTTP status: it is apiFor's sentinel for "never got an answer", and
    // the way to produce it is a fetch that throws, exactly as an offline browser does.
    if (r.status === 0) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  }));
  await import("../app");
  await new Promise((r) => setTimeout(r, 20));
  return (document.body.innerText || document.body.textContent || "").replace(/\s+/g, " ");
}

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => vi.unstubAllGlobals());

describe("when the relay cannot be reached", () => {
  it("does not tell a set-up operator to set the secret", async () => {
    const text = (await boot({ "/session": { status: 0 } })).toLowerCase();
    expect(text, "an operator with a dropped connection is told to reconfigure a working relay")
      .not.toMatch(/wrangler secret put|admin_setup_token/);
  });

  it("says the relay could not be reached", async () => {
    const text = (await boot({ "/session": { status: 0 } })).toLowerCase();
    expect(text, "a dropped connection renders something that is not about the connection")
      .toMatch(/could not reach|couldn't reach|unreachable|not reach/);
  });

  it("offers a way to try again", async () => {
    await boot({ "/session": { status: 0 } });
    const retry = [...document.querySelectorAll("button")].map((b) => b.textContent?.toLowerCase() ?? "");
    expect(retry.some((t) => /try again|retry|reload/.test(t)), "no way out except closing the tab").toBe(true);
  });

  // Retry re-renders the screen it is on; when the relay is still down the pressed
  // button is destroyed, so focus has to land on its replacement.
  it("when Try again fails again, focus is on the new Try again button", async () => {
    await boot({ "/session": { status: 0 } });
    const before = document.getElementById("retry")!;
    before.focus();
    expect(document.activeElement, "precondition: focus starts on Try again").toBe(before);
    before.click();
    await vi.waitFor(() => expect(document.getElementById("retry")).not.toBe(before));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("retry"));
  });
});

describe("when the relay answers", () => {
  it("shows first-run setup when it is unconfigured", async () => {
    const text = (await boot({ "/session": { status: 200, body: { setupReady: true, setup: false } } })).toLowerCase();
    expect(text, "an unconfigured relay did not show first-run setup").toMatch(/set your password/);
  });

  it("shows the panel for a configured relay", async () => {
    const text = (await boot({
      "/session": { status: 200, body: { setupReady: true, setup: true, authed: true } },
      "/projects": { status: 200, body: { projects: [{ id: "a", origins: [], teamId: "t" }] } },
      "/entitlements": { status: 200, body: { maxProjects: 3 } },
    })).toLowerCase();
    expect(text).toMatch(/projects/);
  });
});

// The same for an error answer: a 5xx must not read as "not set up" either.
describe("when the relay answers with a server error", () => {
  for (const status of [500, 502, 503]) {
    it(`a ${status} says so, offers Try again, and never shows the setup steps`, async () => {
      const text = (await boot({ "/session": { status, body: { error: "internal error" } } })).toLowerCase();
      expect(text).toMatch(/something went wrong on the relay/);
      expect(text, "a set-up operator was told to rotate the setup token").not.toMatch(/wrangler secret put|admin_setup_token/);
      expect([...document.querySelectorAll("button")].some((b) => /try again/i.test(b.textContent ?? ""))).toBe(true);
    });
  }
});
