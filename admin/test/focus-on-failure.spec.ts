import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * A failed sign-in must not leave `document.activeElement` on `<body>`.
 *
 * The operator pressed a button, the button is still there, and focus would be above everything. A
 * keyboard user would have to tab back down through the whole document to reach the password field
 * and try again -- on the product's first screen, where the recovery is always that same field.
 *
 * The sibling half, that the message is announced, is guarded by status-announced.spec.ts.
 *
 * This file covers sign-in, the single-field screen, where every failure lands on the one field.
 * The rule for every other sink -- the field a failure names, else the control that was pressed,
 * and never on a success -- is in admin/status.ts, with one test per sink in focus-rule.spec.ts.
 */

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

beforeEach(() => { document.body.innerHTML = `<div id="app"></div>`; });
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("a failed sign-in leaves focus where the operator has to type next", () => {
  /**
   * Drives app.ts into its real login screen: boot() asks /session, and a set-up-but-not-authed
   * answer resolves to "login" (resolveStep in wizard-state.ts). Then /login answers however the
   * test says.
   */
  async function login(loginStatus: number) {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/session")) {
        return new Response(JSON.stringify({ setupReady: true, setup: true, authed: false }), { status: 200 });
      }
      if (String(url).includes("/login") && init?.method === "POST") {
        return new Response(JSON.stringify({ error: "bad-password" }), { status: loginStatus });
      }
      return new Response("{}", { status: 200 });
    }));
    await import("../app");
    await flush();
    return document.getElementById("pw") as HTMLInputElement;
  }

  it("renders the login screen, so this test is driving what it claims to", async () => {
    const pw = await login(401);
    expect(pw, "boot() did not reach renderLogin, so nothing below is testing sign-in").toBeTruthy();
  });

  it("puts focus on the password field the operator has to correct", async () => {
    await login(401);
    (document.getElementById("go") as HTMLButtonElement).click();
    await flush();
    expect((document.activeElement as HTMLElement)?.id,
      "focus is on <body>, so a keyboard user tabs the whole document to retry").toBe("pw");
  });

  it("still announces the failure, so moving focus does not cost the announcement", async () => {
    await login(401);
    (document.getElementById("go") as HTMLButtonElement).click();
    await flush();
    const msg = document.getElementById("msg")!;
    expect(msg.getAttribute("role"), "the live region was lost").toBe("status");
    expect(msg.textContent?.trim(), "nothing was written for a screen reader to announce").toBeTruthy();
  });
});

