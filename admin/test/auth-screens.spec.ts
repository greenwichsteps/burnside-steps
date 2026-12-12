import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The self-host sign-in and "could not reach" screens, rendered from their own module
 * (auth-screens.ts) rather than through app.ts's boot(), which fetches on import.
 *
 * Sign-in submits on Enter and on the button, a 200 hands over to the caller, a failure leaves
 * focus on the password field (also driven end to end by focus-on-failure.spec.ts); the
 * unreachable screen offers a retry that calls the caller's function. The page-level header holds
 * the mark, the intro is a lede, and no screen links out to the project's own site, the
 * password-reset docs link excepted.
 */

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

async function load() {
  vi.resetModules();
  document.body.innerHTML = `<div id="app"></div>`;
  return import("../auth-screens");
}
const app = () => document.getElementById("app")!;

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("the sign-in screen's layout", () => {
  it("holds the mark in a page-level header and the column in main", async () => {
    (await load()).renderLogin(() => {});
    const header = app().querySelector("header");
    const main = app().querySelector("main");
    expect(header, "control: no page-level header").not.toBeNull();
    expect(main, "control: no main column").not.toBeNull();
    expect(header!.querySelector("img"), "the mark is not in the header").not.toBeNull();
    expect(main!.contains(header), "the header sits inside the column").toBe(false);
    expect(main!.querySelector("h1")?.textContent).toBe("Sign in");
  });

  it("the intro is a lede, not a field hint", async () => {
    (await load()).renderLogin(() => {});
    const lede = app().querySelector("main .ds-lede");
    expect(lede?.textContent, "control: the intro is not a lede").toBe("Sign in to manage this relay's projects and integrations.");
    const hints = [...app().querySelectorAll(".ds-help")].map((e) => e.textContent ?? "");
    expect(hints.filter((t) => /Sign in to manage/.test(t)), "the intro is a field hint").toEqual([]);
  });
});

describe("the sign-in and unreachable screens' links", () => {
  it("the login's mark is an image, not a link", async () => {
    (await load()).renderLogin(() => {});
    const mark = app().querySelector("header img");
    expect(mark?.getAttribute("alt")).toBe("Burnside Steps");
    expect(mark!.closest("a"), "the mark links to the project's site from the operator's own relay").toBeNull();
  });

  it("the login's only link is the reset docs page", async () => {
    (await load()).renderLogin(() => {});
    const links = [...app().querySelectorAll("a")];
    expect(links.map((a) => a.textContent), "control: the reset link is missing").toEqual(["Forgot your password?"]);
    expect(links[0]!.getAttribute("href")).toBe("https://docs.burnsidesteps.com/maintenance#resetting-the-admin-password");
  });

  // Under the card, the link sits out of line with the button. Inside the card's action row, both
  // start from the card's padding.
  it("puts the reset link beside the button, inside the card", async () => {
    (await load()).renderLogin(() => {});
    const forgot = app().querySelector("a")!;
    expect(forgot.closest(".ds-card"), "the link is outside the card").not.toBeNull();
    expect(forgot.parentElement, "the link is not in the button's row").toBe(document.getElementById("go")!.parentElement);
  });

  it("the unreachable screen has no link at all, and a mark that is not one", async () => {
    (await load()).renderUnreachable(() => {});
    expect(app().querySelector("header img")?.getAttribute("alt"), "control: the mark is missing").toBe("Burnside Steps");
    expect(app().querySelectorAll("a").length).toBe(0);
  });
});

describe("the sign-in screen's behavior, from its own module", () => {
  async function signIn(status: number) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "bad-password" }), { status })));
    const onSignedIn = vi.fn();
    (await load()).renderLogin(onSignedIn);
    return onSignedIn;
  }

  it("a 200 hands over to the caller", async () => {
    const onSignedIn = await signIn(200);
    (document.getElementById("go") as HTMLButtonElement).click();
    await flush();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it("Enter in the password field submits", async () => {
    const onSignedIn = await signIn(200);
    document.getElementById("pw")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it("a failure keeps the operator on the screen, with focus on the password field", async () => {
    const onSignedIn = await signIn(401);
    (document.getElementById("go") as HTMLButtonElement).click();
    await flush();
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(document.getElementById("msg")!.textContent?.trim(), "control: nothing was announced").toBeTruthy();
    expect(document.activeElement?.id).toBe("pw");
  });

  it("Try again calls the caller's retry", async () => {
    const retry = vi.fn();
    (await load()).renderUnreachable(retry);
    (document.getElementById("retry") as HTMLButtonElement).click();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
