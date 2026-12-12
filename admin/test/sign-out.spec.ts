import { describe, it, expect, vi, beforeEach } from "vitest";
import { signOut } from "../sign-out";

// Self-host's Sign out must not reload whatever the POST answered: a failed sign-out (offline, a
// relay error) would reload straight back into the dashboard, still signed in, as if the click had
// done nothing.

const answering = (status: number) => vi.fn(async () => ({ status, body: {} }));

beforeEach(() => { document.body.innerHTML = `<nav><button id="nav-out">Sign out</button></nav>`; });

describe("self-host Sign out", () => {
  it("reloads once the session is gone", async () => {
    const reload = vi.fn();
    const call = answering(204);
    await signOut(document.getElementById("nav-out"), call, reload);
    expect(call).toHaveBeenCalledWith("/logout", { method: "POST" });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads when the session had already ended", async () => {
    const reload = vi.fn();
    await signOut(document.getElementById("nav-out"), answering(401), reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  for (const status of [0, 500]) {
    it(`stays put and says so when the sign-out fails (status ${status})`, async () => {
      const reload = vi.fn();
      await signOut(document.getElementById("nav-out"), answering(status), reload);
      expect(reload).not.toHaveBeenCalled();
      const msg = document.querySelector("#nav-out + [role=alert]");
      expect(msg?.textContent).toBe("Couldn't sign out. Check your connection, then try again.");
    });
  }

  it("shows one message after repeated failures, not one per click", async () => {
    const button = document.getElementById("nav-out");
    await signOut(button, answering(0), vi.fn());
    await signOut(button, answering(0), vi.fn());
    expect(document.querySelectorAll("[role=alert]").length).toBe(1);
  });
});
