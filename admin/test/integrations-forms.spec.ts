import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * The Integrations screen's forms, buttons and wording. Among them:
 * - Replace key, Rename and Add another open a form that Cancel closes, back to its button.
 * - Check again for GitHub, and for GitLab where the server is known (on a host that reaches
 *   gitlab.com alone).
 * - a revoked sign-in says so after its details, beside Reconnect, which leads and is the accent.
 */

async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

afterEach(() => vi.unstubAllGlobals());

const SELF_HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" };
/** A host whose relay reaches gitlab.com alone. */
const COM_ONLY = { ...SELF_HOST, gitlabComOnly: true };

type Reply = { status?: number; body?: unknown };
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const focused = () => (document.activeElement as HTMLElement | null)?.id;
const section = (kind: string) => document.getElementById(`sec-${kind}-title`)!.closest("section")!;
const $ = (id: string) => document.getElementById(id)!;
const NOT = { connections: [] };
const key = (c: Record<string, unknown> = {}) => ({ connections: [{ id: "default", last4: "abcd", projects: [] as string[], ...c }] });

function stubRoutes(routes: Record<string, Reply | (() => Reply)>) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    calls.push({ method, url: String(url), body: init?.body as string | undefined });
    const hit = Object.entries(routes).find(([k]) => { const [m, path] = k.split(" "); return m === method && String(url).endsWith(path!); });
    const r = typeof hit?.[1] === "function" ? hit[1]() : hit?.[1] ?? {};
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  return calls;
}

async function render(integrations: unknown, host: typeof SELF_HOST = SELF_HOST, projects: unknown[] = []) {
  const calls = stubRoutes({ "GET /integrations": { body: integrations }, "GET /projects": { body: { projects } }, "POST /test": { body: { ok: true } } });
  const { renderIntegrations } = await mountApp();
  await renderIntegrations(host);
  return calls;
}

describe("Cancel on the forms a connected tracker opens", () => {
  const ONE = { linear: key(), github: NOT, gitlab: NOT };

  it("Rename: Cancel sits beside Save, closes the form and returns focus to Rename", async () => {
    await render(ONE);
    $("linear-rename").click();
    const form = $("linear-rename-form");
    const cancel = $("linear-rename-form-cancel");
    expect(cancel.parentElement, "Cancel shares Save's row").toBe($("linear-name-save").parentElement);
    cancel.click();
    expect(form.hidden).toBe(true);
    expect(form.innerHTML).toBe("");
    expect(focused()).toBe("linear-rename");
  });

  it("Replace key: Cancel sits beside Connect, closes the form and returns focus to Replace key", async () => {
    await render(ONE);
    $("linear-replace").click();
    expect($("linear-replace-form-cancel").parentElement).toBe($("linear-connect").parentElement);
    $("linear-replace-form-cancel").click();
    expect($("linear-replace-form").hidden).toBe(true);
    expect(document.getElementById("linear-token"), "the key field went with the form").toBeNull();
    expect(focused()).toBe("linear-replace");
  });

  it("Replace key on a key projects use: Cancel still works after the question is kept", async () => {
    await render({ linear: key({ projects: ["web"] }), github: NOT, gitlab: NOT }, SELF_HOST, [{ id: "web", name: "Web" }]);
    $("linear-replace").click();
    $("linear-connect").click();
    expect(document.getElementById("linear-replace-form-cancel"), "the question replaced Connect and Cancel").toBeNull();
    $("linear-connect-keep").click();
    $("linear-replace-form-cancel").click();
    expect($("linear-replace-form").hidden).toBe(true);
    expect(focused()).toBe("linear-replace");
  });

  it("Add another: Cancel closes the form and returns focus to Add another", async () => {
    await render(ONE);
    $("linear-add").click();
    expect($("linear-add-form").hidden).toBe(false);
    $("linear-add-form-cancel").click();
    expect($("linear-add-form").hidden).toBe(true);
    expect(focused()).toBe("linear-add");
  });

  it("the first-run and not-connected forms have no Cancel: there's nothing to go back to", async () => {
    await render({ linear: NOT, github: NOT, gitlab: NOT });
    expect(document.querySelector("[id$='-cancel']")).toBeNull();
  });
});

describe("Check again for GitHub and GitLab", () => {
  it("GitHub has Check again on a relay you run; it checks the stored key, with no body", async () => {
    const calls = await render({ linear: NOT, github: key(), gitlab: NOT });
    expect($("github-check-help").textContent).toBe("Check again tests the saved API key with GitHub again.");
    $("github-check").click();
    await flush();
    const call = calls.find((c) => c.method === "POST")!;
    expect(call.url).toBe("/admin/api/integrations/github/default/test");
    expect(call.body).toBeUndefined();
    expect($("github-result").textContent).toBe("GitHub accepted the API key.");
  });

  it("GitLab on a relay you run has no Check again: its server is set per project, and the relay won't guess", async () => {
    await render({ linear: NOT, github: NOT, gitlab: key() });
    expect(document.getElementById("gitlab-check")).toBeNull();
    expect(document.getElementById("gitlab-replace"), "control: the key's other buttons are there").not.toBeNull();
  });

  it("GitLab on a host that reaches gitlab.com alone has Check again, and names gitlab.com to the relay", async () => {
    const calls = await render({ linear: NOT, github: NOT, gitlab: key() }, COM_ONLY);
    $("gitlab-check").click();
    await flush();
    const call = calls.find((c) => c.method === "POST")!;
    expect(call.url).toBe("/admin/api/integrations/gitlab/default/test");
    expect(JSON.parse(call.body!)).toEqual({ host: "gitlab.com" });
  });

  it("a GitHub key the relay couldn't check points at Check again; a self-host GitLab one at replacing it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      for (const [kind, next] of [["github", "Press Check again to test it."], ["gitlab", "If reports don't arrive, replace the API key."]] as const) {
        const conn = { id: "new1", last4: "wxyz", projects: [] };
        let saved = false;
        stubRoutes({
          // The screen after the save lists the new key.
          "GET /integrations": () => ({ body: { linear: NOT, github: NOT, gitlab: NOT, ...(saved ? { [kind]: { connections: [conn] } } : {}) } }),
          "GET /projects": { body: { projects: [] } },
          [`POST /integrations/${kind}`]: () => { saved = true; return { body: { connection: conn, verified: false } }; },
        });
        const { renderIntegrations } = await mountApp();
        await renderIntegrations(SELF_HOST);
        ($(`${kind}-token`) as HTMLInputElement).value = "tok_123456";
        $(`${kind}-connect`).click();
        await flush(80);
        await vi.runAllTimersAsync();
        expect($(`${kind}-result`).textContent, kind).toContain(next);
      }
    } finally { vi.useRealTimers(); }
  });
});

describe("a revoked sign-in", () => {
  const revoked = { id: "s1", kind: "oauth", name: "Acme", viewer: "Jane Doe", needsReconnect: true, addedAt: Date.UTC(2026, 10, 1), projects: ["web"] };
  const working = { id: "s2", kind: "oauth", name: "Other", viewer: "Jane Doe", addedAt: Date.UTC(2026, 10, 1), projects: [] };

  it("in a row: the warning follows the details, and Reconnect leads as the accent", async () => {
    await render({ linear: { connections: [revoked, working] }, github: NOT, gitlab: NOT }, SELF_HOST, [{ id: "web", name: "Web" }]);
    const row = $("linear-s1-status").closest("li")!;
    const texts = [...row.querySelectorAll("p")].map((p) => p.textContent);
    const warn = row.querySelector(".ds-message--danger")!;
    expect(texts.indexOf(warn.textContent), "after Used by").toBeGreaterThan(texts.indexOf("Used by: Web"));
    expect(texts.indexOf(warn.textContent), "after who signed in").toBeGreaterThan(texts.findIndex((t) => t?.includes("Jane Doe")));
    expect(warn.nextElementSibling?.id, "right above the buttons").toBe("linear-s1-actions");
    const buttons = [...row.querySelectorAll<HTMLButtonElement>(".app-actions > button")];
    expect(buttons.map((b) => b.id)).toEqual(["linear-s1-reconnect", "linear-s1-rename", "linear-s1-disconnect"]);
    expect(buttons[0]!.className).toBe("ds-btn ds-btn--accent");
    // A working sign-in keeps the quiet order.
    const other = [...$("linear-s2-status").closest("li")!.querySelectorAll<HTMLButtonElement>(".app-actions > button")];
    expect(other.map((b) => b.id)).toEqual(["linear-s2-rename", "linear-s2-reconnect", "linear-s2-disconnect"]);
    expect(other.every((b) => b.className === "ds-btn ds-btn--secondary")).toBe(true);
  });

  it("alone: the warning sits right above its buttons, with Reconnect first", async () => {
    await render({ linear: { connections: [revoked] }, github: NOT, gitlab: NOT });
    const warn = section("linear").querySelector(".ds-message--danger")!;
    expect(warn.nextElementSibling?.id).toBe("linear-actions");
    expect($("linear-actions").querySelector("button")!.id).toBe("linear-reconnect");
  });
});

describe("a connect form's hierarchy", () => {
  it("says it isn't connected as body text, then the how-to under its own subheading", async () => {
    await render({ linear: NOT, github: NOT, gitlab: NOT });
    for (const [kind, name] of [["linear", "Linear"], ["github", "GitHub"], ["gitlab", "GitLab"]] as const) {
      const sec = section(kind);
      const status = sec.querySelector(".ds-settings__body > p")!;
      expect(status.textContent, kind).toBe(`Not connected. Connect ${name} so your projects can file issues there.`);
      expect(status.className, "the status is small print").toBe("app-status");
      const how = $(`${kind}-token-how`);
      expect(how.tagName).toBe("H3");
      expect(how.textContent).toBe(`Get an API key from ${name}`);
      // The steps, what the key needs and the settings link are the subheading's block.
      const block = how.parentElement!;
      expect(block.querySelector("ol.app-numbered"), kind).not.toBeNull();
      expect(block.querySelector(`#${kind}-token-settings`), kind).not.toBeNull();
      expect(block.contains($(`${kind}-token`)), "the field is the form, not the how-to").toBe(false);
    }
  });
});

describe("two relay messages in plain words", () => {
  it("a revoked Linear sign-in gets its own sentence, not the rejected-key one", async () => {
    const { errorMessage } = await import("../messages");
    const { COPY } = await import("../linear-oauth");
    expect(errorMessage("reconnect required")).toBe(COPY.needsReconnect);
    expect(errorMessage("reconnect required")).not.toBe(errorMessage("auth failed"));
  });

  it("no stored key names neither screen's sections, since it shows on both", async () => {
    const { errorMessage } = await import("../messages");
    const m = errorMessage("no token configured");
    expect(m).toBe("There's no API key saved for this connection. Replace its API key on Integrations.");
    expect(m).not.toContain("Where feedback goes");
  });
});

describe("the connect form's wording", () => {
  it("the Replace API key form's button says Replace API key, and the first-time form's says Connect", async () => {
    await render({ linear: key(), github: NOT, gitlab: NOT });
    $("linear-replace").click();
    expect($("linear-connect").textContent).toBe("Replace API key");
    expect(section("github").querySelector("#github-connect")!.textContent, "control: a first connect").toBe("Connect");
  });

  it("the Replace question keeps the old API key by name, not \"Keep it\"", async () => {
    await render({ linear: key({ projects: ["web"] }), github: NOT, gitlab: NOT }, SELF_HOST, [{ id: "web", name: "Web" }]);
    $("linear-replace").click();
    $("linear-connect").click();
    expect($("linear-connect-keep").textContent).toBe("Keep the old API key");
    $("linear-disconnect").click();
    expect($("linear-disconnect-keep").textContent, "control: other questions keep Keep it").toBe("Keep it");
  });

  it("each how-to link says where it goes", async () => {
    await render({ linear: NOT, github: NOT, gitlab: NOT });
    expect($("linear-token-settings").textContent).toBe("Open Linear's API keys page (opens in a new tab)");
    expect($("github-token-settings").textContent).toBe("Create a GitHub token (opens in a new tab)");
    expect($("gitlab-token-settings").textContent).toBe("Create a GitLab token (opens in a new tab)");
  });
});

describe("one main button per Linear section", () => {
  it("opening the key form turns Connect Linear into an outlined button", async () => {
    stubRoutes({ "GET /integrations": { body: { linear: NOT, github: NOT, gitlab: NOT, linearOAuth: true } }, "GET /projects": { body: { projects: [] } } });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    const go = $("linear-oauth");
    expect(go.className, "control: it starts as the main button").toContain("ds-btn--accent");
    $("linear-paste").click();
    expect(go.className).toContain("ds-btn--secondary");
    expect(section("linear").querySelectorAll(".ds-btn--accent").length, "two main buttons").toBe(1);
  });
});

// Replacing a GitLab key that projects use goes through the confirm path, which must send the
// host: without it the relay has no GitLab to ask, saves the key unchecked, and a wrong one stops
// them filing.
describe("Replace key on a GitLab key projects use, on a host that reaches gitlab.com alone", () => {
  it("names gitlab.com, so the relay checks the new key before it's saved", async () => {
    const calls = await render({ linear: NOT, github: NOT, gitlab: key({ projects: ["web"] }) }, COM_ONLY, [{ id: "web", name: "Web", origins: [], destination: { kind: "gitlab" } }]);
    $("gitlab-replace").click();
    ($("gitlab-token") as HTMLInputElement).value = "glpat-new";
    $("gitlab-connect").click();
    await flush();
    $("gitlab-connect-confirm").click();
    await flush();
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/admin/api/integrations/gitlab/default");
    expect(JSON.parse(put.body!)).toEqual({ token: "glpat-new", host: "gitlab.com" });
  });
});
