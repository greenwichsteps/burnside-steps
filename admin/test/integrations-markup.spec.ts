import { describe, it, expect, vi, afterEach } from "vitest";

// The Integrations screen. The layout half (the numbered steps' left edge, the badge on the
// heading's line) is measured by the browser suite; this pins the markup.

function host() {
  return { apiBase: "/admin/api", tabs: [], signOut: () => {}, upgradeHint: "", buildSnippet: (p: string) => p };
}

async function render(integrations: unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const body = u.endsWith("/integrations") ? integrations : { projects: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  const { renderIntegrations } = await import("../panel");
  await renderIntegrations(host() as never);
}

/** GET /integrations as the relay answers it: each tracker's list of connections. */
const key = (c: Record<string, unknown>) => ({ connections: [{ id: "default", projects: [], ...c }] });
const CONNECTED = { linear: key({ last4: "abcd" }), github: key({ last4: "wxyz" }), gitlab: { connections: [] } };
const section = (kind: string) => document.querySelector<HTMLElement>(`[aria-labelledby="sec-${kind}-title"]`)!;

afterEach(() => vi.unstubAllGlobals());

describe("a connected tracker", () => {
  it("frames every action the same way: Check again, Rename, Replace key and Disconnect are all secondary buttons", async () => {
    await render(CONNECTED);
    const buttons = [...section("linear").querySelectorAll<HTMLButtonElement>(".app-actions > button")];
    expect(buttons.map((b) => b.id)).toEqual(["linear-check", "linear-rename", "linear-replace", "linear-disconnect"]);
    for (const b of buttons) expect(b.className, b.id).toBe("ds-btn ds-btn--secondary");
    // GitHub has Check again too; its four buttons match.
    expect([...section("github").querySelectorAll(".app-actions > button")].map((b) => b.className)).toEqual(["ds-btn ds-btn--secondary", "ds-btn ds-btn--secondary", "ds-btn ds-btn--secondary", "ds-btn ds-btn--secondary"]);
    // Add another is about the tracker, not this key: it sits under the row, framed the same.
    const add = section("linear").querySelector<HTMLButtonElement>("#linear-add")!;
    expect(add.closest(".app-actions"), "Add another sits in the key's row of actions").toBeNull();
    expect(add.className).toBe("ds-btn ds-btn--secondary");
  });

  it("frames Check again on a key set in the relay's environment too", async () => {
    await render({ linear: key({ last4: "abcd", fromEnv: true }), github: { connections: [] }, gitlab: { connections: [] } });
    expect(document.getElementById("linear-check")!.className).toBe("ds-btn ds-btn--secondary");
  });

  it("puts Connected beside the tracker's heading, not at the top of the body", async () => {
    await render(CONNECTED);
    for (const kind of ["linear", "github"]) {
      const badges = section(kind).querySelectorAll(".ds-badge");
      expect(badges, kind).toHaveLength(1);
      const badge = badges[0]!;
      expect(badge.textContent).toBe("Connected");
      expect(badge.parentElement!.querySelector("h2")!.id, `${kind}: the badge is not on the heading's row`).toBe(`sec-${kind}-title`);
      expect(section(kind).querySelector(".ds-settings__body")!.firstElementChild!.id, `${kind}: the body does not open with the status line`).toBe(`${kind}-status`);
    }
    expect(section("gitlab").querySelector(".ds-badge"), "an unconnected tracker shows a badge").toBeNull();
  });
});

describe("every tracker section", () => {
  it("carries no note under its heading: the page's lede already says what a tracker is for", async () => {
    await render(CONNECTED);
    for (const kind of ["linear", "github", "gitlab"]) {
      const aside = section(kind).querySelector(".ds-settings__aside")!;
      expect(aside.querySelector("h2"), `${kind}: control, the heading is there`).not.toBeNull();
      expect(aside.querySelector("p"), `${kind}: the aside holds a sentence`).toBeNull();
    }
  });

  it("numbers the steps to get a key with the app's numbered list", async () => {
    await render(CONNECTED);
    expect(section("gitlab").querySelector("ol")!.classList.contains("app-numbered")).toBe(true);
  });
});

// A note under a row of four buttons has to name its button, or it isn't clear which button it
// describes.
describe("the notes under a key's buttons", () => {
  it("each opens with the name of the button it describes, as that button reads", async () => {
    await render(CONNECTED);
    for (const [kind, suffix] of [["linear", "check"], ["linear", "replace"], ["github", "replace"]] as const) {
      const note = document.getElementById(`${kind}-${suffix}-help`);
      expect(note, `${kind} ${suffix}: control: no note`).not.toBeNull();
      const button = document.getElementById(`${kind}-${suffix}`)!;
      expect(note!.querySelector("strong")?.textContent, `${kind} ${suffix}`).toBe(button.textContent);
      expect(note!.textContent!.startsWith(button.textContent!), `${kind} ${suffix}: the name isn't first`).toBe(true);
    }
  });
});

describe("the Disconnect question", () => {
  it("stacks the question over its buttons, each at its own width, with Keep it a real button", async () => {
    await render(CONNECTED);
    document.getElementById("linear-disconnect")!.click();
    const go = document.getElementById("linear-disconnect-confirm")!;
    const keep = document.getElementById("linear-disconnect-keep")!;
    const question = document.getElementById("linear-disconnect-consequence")!;
    expect(go.parentElement, "the buttons stretch to fill the row").toBe(keep.parentElement);
    expect(go.parentElement!.classList.contains("app-actions")).toBe(true);
    expect(keep.className, "Keep it has no outline, so it reads as loose text").toBe("ds-btn ds-btn--secondary");
    expect(question.parentElement, "nothing spaces the question from its buttons").toBe(go.parentElement!.parentElement);
    expect(question.parentElement!.classList.contains("ds-stack")).toBe(true);
  });
});
