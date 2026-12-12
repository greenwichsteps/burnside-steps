import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// admin/dom.ts captures `app` at module load: `export const app =
// document.getElementById("app")!`. So the #app node must exist BEFORE panel.ts
// is imported, and modules must be reset between tests that re-import.
async function mountApp() {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  return await import("../panel");
}

afterEach(() => vi.unstubAllGlobals());

const SELF_HOST = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: (projectId: string, mode?: string) => `<script data-project="${projectId}"${mode ? ` data-mode="${mode}"` : ""}></script>` };

type Reply = { status?: number; body?: unknown };
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const focused = () => (document.activeElement as HTMLElement | null)?.id || document.activeElement?.tagName;
const section = (kind: string) => document.getElementById(`sec-${kind}-title`)!.closest("section")!;
const $ = (id: string) => document.getElementById(id)!;
const NOT = { connections: [] };
/** One connection, `default`, as GET /integrations lists it. */
const key = (c: Record<string, unknown> = {}) => ({ connections: [{ id: "default", last4: "abcd", projects: [] as string[], ...c }] });
const NONE = { linear: NOT, github: NOT, gitlab: NOT };

/**
 * `METHOD path` routes, first key whose path the URL ends with; the calls are returned for
 * inspection. The screens call global fetch through apiFor(host.apiBase), so stubbing fetch is
 * enough.
 */
function stubRoutes(routes: Record<string, Reply | ((init?: RequestInit) => Reply)>) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const method = (init?.method || "GET").toUpperCase();
    calls.push({ method, url: String(url), body: init?.body as string | undefined });
    const hit = Object.entries(routes).find(([k]) => { const [m, path] = k.split(" "); return m === method && String(url).endsWith(path!); });
    const r = typeof hit?.[1] === "function" ? hit[1](init) : hit?.[1] ?? {};
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  return calls;
}

describe("renderIntegrations", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  for (const [kind, name] of [["linear", "Linear"], ["github", "GitHub"], ["gitlab", "GitLab"]] as const) {
    it(`not connected shows numbered steps, permissions, a link to the provider and Connect (${name})`, async () => {
      stubRoutes({ "GET /integrations": { body: NONE }, "GET /projects": { body: { projects: [] } } });
      const { renderIntegrations } = await mountApp();
      const { TRACKERS } = await import("../integrations");
      await renderIntegrations(SELF_HOST);
      const sec = section(kind);
      expect(sec.querySelector("h2")!.textContent).toBe(TRACKERS[kind].name);
      const steps = sec.querySelectorAll("ol > li");
      // Step 1 is the link to the provider; the rest are TRACKERS' steps.
      expect(steps.length, "no numbered steps in this tracker's section").toBe(TRACKERS[kind].steps.length + 1);
      expect(steps[0]!.querySelector("a")?.textContent).toBe(`${TRACKERS[kind].linkLabel} (opens in a new tab)`);
      expect(steps.length).toBeGreaterThanOrEqual(2);
      expect(sec.textContent).toContain(TRACKERS[kind].permissions);
      const link = steps[0]!.querySelector<HTMLAnchorElement>("a")!;
      expect(link.getAttribute("href")).toBe(TRACKERS[kind].settingsUrl);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener");
      expect(sec.querySelector("input[type=password]"), "no key field").not.toBeNull();
      expect(sec.querySelector(`#${kind}-connect`)!.textContent).toBe("Connect");
      expect(sec.querySelector(".ds-badge"), "an unconnected tracker shows a Connected badge").toBeNull();
    });
  }

  it("the GitHub hint says a fine-grained token covers one owner, so connect one for each", async () => {
    const { TRACKERS } = await import("../integrations");
    expect(TRACKERS.github.permissions).toBe(
      "Recommended: a fine-grained token limited to the repositories you want feedback in, with Issues set to Read and write. A fine-grained token covers one account or organization, so add one for each. A classic token with the repo scope also works, but it can reach every repository you can.");
  });

  // The relay lists a key by its last four characters. Were the key itself in the answer, the
  // screen still prints only those four: on one connection's status line, and on each row of two.
  it("never prints a key the relay sends, only its last four characters", async () => {
    const leaked = (id: string, last4: string) => ({ id, last4, token: `lin_api_supersecret${last4}`, projects: [] });
    const shapes: [unknown[], string][] = [
      [[leaked("default", "abcd")], "the API key ending abcd"],
      [[leaked("default", "abcd"), leaked("bbbbbbbbbb", "efgh")], "API key ····efgh"],
    ];
    for (const [connections, shown] of shapes) {
      stubRoutes({ "GET /integrations": { body: { ...NONE, linear: { connections } } }, "GET /projects": { body: { projects: [] } } });
      const { renderIntegrations } = await mountApp();
      await renderIntegrations(SELF_HOST);
      expect(section("linear").textContent, "control: the connection rendered").toContain(shown);
      expect(document.body.innerHTML).not.toContain("supersecret");
    }
  });

  it("reads integrations from the host's API base", async () => {
    const calls = stubRoutes({ "GET /integrations": { body: NONE }, "GET /projects": { body: { projects: [] } } });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    expect(calls.some((c) => c.url === "/admin/api/integrations")).toBe(true);
  });

  it("connected shows the badge and names the account, with no empty key field", async () => {
    stubRoutes({
      "GET /integrations": { body: { ...NONE, linear: key({ last4: "abcd", viewer: "Jane Doe", addedAt: Date.UTC(2026, 10, 24, 12) }), github: key({ last4: "wxyz" }) } },
      "GET /projects": { body: { projects: [] } },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    const lin = section("linear");
    expect(lin.querySelector(".ds-badge")!.textContent).toBe("Connected");
    expect($("linear-status").textContent).toBe("Connected to Linear as Jane Doe since Nov 24, 2026");
    expect(lin.querySelector("input[type=password]"), "an empty key field sits under a connected tracker").toBeNull();
    expect(lin.querySelector("#linear-check"), "Linear has Check again").not.toBeNull();
    // No viewer, no date: the key's last four are the identity.
    const gh = section("github");
    expect($("github-status").textContent).toBe("Connected with the API key ending wxyz");
    // GitHub has Check again too.
    expect(gh.querySelector("#github-check"), "GitHub has Check again").not.toBeNull();
    expect(section("gitlab").querySelector("input[type=password]"), "control: GitLab is not connected").not.toBeNull();
  });

  it("connect success re-renders to connected and focus lands on the status line", async () => {
    let connected = false;
    const calls = stubRoutes({
      "GET /integrations": () => ({ body: { ...NONE, linear: connected ? key({ last4: "wxyz", viewer: "Jane", addedAt: 1 }) : NOT } }),
      "GET /projects": { body: { projects: [] } },
      "POST /integrations/linear": () => { connected = true; return { body: { connection: { id: "default", last4: "wxyz", viewer: "Jane", addedAt: 1, projects: [] } } }; },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    ($("linear-token") as HTMLInputElement).value = "lin_api_secret";
    $("linear-connect").focus();
    expect(focused(), "control: focus starts on Connect").toBe("linear-connect");
    $("linear-connect").click();
    await flush();
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ token: "lin_api_secret" });
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.url), "the first key went anywhere but a new connection").toEqual(["/admin/api/integrations/linear"]);
    expect(focused()).toBe("linear-status");
    expect($("linear-status").textContent).toContain("Connected to Linear as Jane");
    expect(section("linear").querySelector(".ds-message"), "a success message was written into a region that is replaced").toBeNull();
  });

  it("a key saved without being checked says so, in a neutral message under the status", async () => {
    let connected = false;
    stubRoutes({
      "GET /integrations": () => ({ body: { ...NONE, linear: connected ? key({ last4: "wxyz" }) : NOT } }),
      "GET /projects": { body: { projects: [] } },
      "POST /integrations/linear": () => { connected = true; return { body: { connection: { id: "default", last4: "wxyz", projects: [] }, verified: false } }; },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    ($("linear-token") as HTMLInputElement).value = "lin_x";
    $("linear-connect").click();
    await flush();
    expect(focused()).toBe("linear-status");
    // The note lands a tick after the region exists, so it's announced as a change.
    expect(section("linear").querySelector(".ds-message"), "the note was written in the same tick as its region").toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    await flush();
    const msg = section("linear").querySelector(".ds-message")!;
    expect(msg.textContent).toContain("Check again");
    expect(msg.className).toBe("ds-message");
    expect(document.getElementById("github-status"), "control: only Linear is connected").toBeNull();
  });

  it("connect rejected marks the field invalid and keeps focus off body", async () => {
    stubRoutes({ "GET /integrations": { body: NONE }, "GET /projects": { body: { projects: [] } }, "POST /integrations/linear": { status: 400, body: { error: "auth failed" } } });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    ($("linear-token") as HTMLInputElement).value = "bad";
    $("linear-connect").click();
    await flush();
    expect(focused()).toBe("linear-token");
    expect($("linear-token").getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("github-token")!.hasAttribute("aria-invalid"), "the failure was written on another tracker's field").toBe(false);
  });

  // The connect form's failure focus, Integrations use (no id prefix). The first run's use of
  // the same form is in first-run.spec.ts "the connect form's failures".
  describe.each([
    ["a 500", { status: 500, body: {} }],
    ["an unanswered request (status 0)", "network"],
  ] as const)("connect fails with %s", (_n, reply) => {
    it("keeps focus on Connect and says so in that form's message", async () => {
      const base = { "GET /integrations": { body: NONE }, "GET /projects": { body: { projects: [] } } };
      if (reply === "network") {
        stubRoutes(base);
        const ok = globalThis.fetch;
        vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
          if ((init?.method || "GET").toUpperCase() === "POST") throw new TypeError("network");
          return ok(url as never, init);
        }));
      } else stubRoutes({ ...base, "POST /integrations/linear": reply });
      const { renderIntegrations } = await mountApp();
      await renderIntegrations(SELF_HOST);
      ($("linear-token") as HTMLInputElement).value = "lin_x";
      $("linear-connect").focus();
      expect(focused(), "control: focus starts on Connect").toBe("linear-connect");
      $("linear-connect").click();
      // Drop focus while the request is in flight, as Chrome does once a pressed button is disabled;
      // otherwise jsdom leaves it on the button and "focus stayed" holds with the fallback deleted.
      const away = document.body.appendChild(document.createElement("input")); away.focus(); away.remove();
      expect(document.activeElement, "focus was not dropped, so this proves nothing").toBe(document.body);
      await flush();
      expect(focused()).toBe("linear-connect");
      expect(document.activeElement).not.toBe(document.body);
      expect($("linear-msg").textContent!.trim(), "nothing was announced in the Linear form").not.toBe("");
      expect($("github-msg").textContent!.trim(), "the message went to another tracker's form").toBe("");
    });
  });

  it("connect with a missing token puts focus on that field, marked invalid", async () => {
    stubRoutes({ "GET /integrations": { body: NONE }, "GET /projects": { body: { projects: [] } }, "POST /integrations/linear": { status: 400, body: { error: "token required" } } });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    $("linear-connect").focus();
    $("linear-connect").click();
    await flush();
    expect(focused()).toBe("linear-token");
    expect($("linear-token").getAttribute("aria-invalid")).toBe("true");
    expect($("github-token").hasAttribute("aria-invalid"), "marked on another tracker's field").toBe(false);
  });

  it("disconnect asks first, names the projects that use it, then shows not connected", async () => {
    let connected = true;
    const calls = stubRoutes({
      "GET /integrations": () => ({ body: { ...NONE, linear: connected ? key({ last4: "wxyz", projects: ["a", "b"] }) : NOT } }),
      "GET /projects": { body: { projects: [
        { id: "a", destination: { kind: "linear", teamId: "T" } }, { id: "b", destination: { kind: "linear", teamId: "T" } },
        { id: "c", destination: { kind: "github", owner: "o", repo: "r" } },
      ] } },
      "DELETE /integrations/linear/default": () => { connected = false; return { body: { ok: true } }; },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    $("linear-disconnect").click();
    const ask = $("linear-disconnect-consequence").textContent!;
    expect(ask).toContain("2 projects");
    expect(ask).toContain("stop filing");
    expect(calls.some((c) => c.method === "DELETE"), "it disconnected on the first click").toBe(false);
    $("linear-disconnect-confirm").click();
    await flush();
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/admin/api/integrations/linear/default"]);
    expect(section("linear").querySelector("input[type=password]"), "not connected after disconnecting").not.toBeNull();
    expect(focused(), "focus goes to the page title").toBe("page-title");
  });

  // The relay lists the projects filing through each key; the panel counts that list, not
  // every project of the tracker's kind (one with its own token, or on another key, uses none).
  it("disconnect counts only the projects that use the shared key", async () => {
    const gh = { kind: "github", owner: "o", repo: "r" };
    const run = async (projects: Array<{ id: string; destination: object }>, usedBy: { github: string[]; linear: string[] }) => {
      document.body.innerHTML = "";
      stubRoutes({ "GET /integrations": { body: { ...NONE, github: key({ last4: "wxyz", projects: usedBy.github }), linear: key({ last4: "abcd", projects: usedBy.linear }) } }, "GET /projects": { body: { projects } } });
      const { renderIntegrations } = await mountApp();
      await renderIntegrations(SELF_HOST);
      $("github-disconnect").click();
      return { gh: $("github-disconnect-consequence").textContent!, lin: (() => { $("linear-disconnect").click(); return $("linear-disconnect-consequence").textContent!; })() };
    };
    const mixed = await run([{ id: "a", destination: gh }, { id: "b", destination: { ...gh, hasToken: true, tokenLast4: "1234" } }, { id: "c", destination: { kind: "linear", teamId: "T" } }, { id: "d", destination: { ...gh, connection: "dddddddddd" } }], { github: ["a"], linear: ["c"] });
    expect(mixed.gh).toContain("1 project sends");
    expect(mixed.gh, "the Linear project or the project with its own token was counted").not.toContain("2 projects");
    expect(mixed.lin, "control: Linear counts its own project").toContain("1 project sends");
    const own = await run([{ id: "a", destination: { ...gh, hasToken: true } }, { id: "b", destination: { ...gh, hasToken: true } }], { github: [], linear: [] });
    expect(own.gh).toContain("No project relies on this GitHub API key");
    expect(own.gh, "claimed projects stop filing that keep their own token").not.toContain("stop filing");
    expect(own.gh).not.toMatch(/\d+ projects?/);
  });

  it("Check again success stays put with a success message and does not move focus", async () => {
    stubRoutes({
      "GET /integrations": { body: { ...NONE, linear: key({ last4: "wxyz", viewer: "Jane" }) } },
      "GET /projects": { body: { projects: [] } },
      "POST /integrations/linear/default/test": { body: { ok: true, viewer: "Jane" } },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    $("linear-check").focus();
    $("linear-check").click();
    await flush();
    expect(section("linear").querySelector(".ds-message--success")!.textContent).toContain("Jane");
    expect(focused()).toBe("linear-check");
  });

  it("Check again success refreshes the status line to the account the relay just reported", async () => {
    stubRoutes({
      "GET /integrations": { body: { ...NONE, linear: key({ last4: "wxyz", viewer: "Old Name", addedAt: Date.UTC(2026, 10, 24, 12) }) } },
      "GET /projects": { body: { projects: [] } },
      "POST /integrations/linear/default/test": { body: { ok: true, viewer: "New Name" } },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    expect($("linear-status").textContent, "control: the status starts on the old name").toContain("Old Name");
    $("linear-check").focus();
    $("linear-check").click();
    await flush();
    expect(section("linear").querySelector(".ds-message--success")!.textContent).toContain("New Name");
    expect($("linear-status").textContent).toBe("Connected to Linear as New Name since Nov 24, 2026");
    expect(focused()).toBe("linear-check");
  });

  it("Check again failure names the problem and leaves focus on the button", async () => {
    stubRoutes({
      "GET /integrations": { body: { ...NONE, linear: key({ last4: "wxyz" }) } },
      "GET /projects": { body: { projects: [] } },
      "POST /integrations/linear/default/test": { body: { ok: false, error: "auth failed" } },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    $("linear-check").focus();
    $("linear-check").click();
    await flush();
    expect(section("linear").querySelector(".ds-message--danger")).not.toBeNull();
    expect(focused()).toBe("linear-check");
  });

  it("Replace key reveals the connect form in place and focuses its field", async () => {
    stubRoutes({ "GET /integrations": { body: { ...NONE, linear: key({ last4: "wxyz" }) } }, "GET /projects": { body: { projects: [] } } });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    expect(section("linear").querySelector("input[type=password]"), "control: no field before Replace").toBeNull();
    $("linear-replace").click();
    expect(focused()).toBe("linear-token");
    expect(section("linear").querySelector("input[type=password]")).not.toBeNull();
  });

  // The environment's key can be replaced here. The saved key is then used
  // ahead of LINEAR_TOKEN, which stays set; Disconnect would only clear a name, so it is not offered.
  it("an env-set key offers Replace and no Disconnect, and says where it comes from", async () => {
    let saved = false;
    const calls = stubRoutes({
      "GET /integrations": () => ({ body: { ...NONE, linear: saved ? key({ last4: "new1", envFallback: true }) : key({ last4: "wxyz", fromEnv: true }) } }),
      "GET /projects": { body: { projects: [] } },
      "PUT /integrations/linear/default": () => { saved = true; return { body: { connection: { id: "default", last4: "new1", envFallback: true, projects: [] } } }; },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    const lin = section("linear");
    expect(lin.querySelector(".ds-badge")!.textContent, "control: it is connected").toBe("Connected");
    expect(lin.querySelector("#linear-disconnect"), "a Disconnect that only clears a name is offered").toBeNull();
    expect(lin.querySelector("#linear-replace"), "Replace is offered on the environment's key").not.toBeNull();
    const note = lin.querySelector(".ds-settings__body .ds-note")!.textContent!;
    expect(note).toContain("LINEAR_TOKEN");
    expect(note).toContain("Replace API key");
    expect(note, "the note says the key can only be changed in the environment").not.toMatch(/can't be changed|cannot be changed|only be changed/i);
    $("linear-replace").click();
    ($("linear-token") as HTMLInputElement).value = "lin_saved";
    $("linear-connect").click();
    await flush();
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.url}`)).toEqual(["PUT /admin/api/integrations/linear/default"]);
    expect(JSON.parse(writes[0]!.body!)).toEqual({ token: "lin_saved" });
    expect(focused()).toBe("linear-status");
    expect($("linear-status").textContent, "control: the screen shows the saved key").toContain("new1");
  });

  it("a stored copy of the env key offers Replace and Disconnect, and Disconnect hands Linear back to LINEAR_TOKEN", async () => {
    let removed = false;
    const calls = stubRoutes({
      "GET /integrations": () => ({ body: { ...NONE, linear: removed ? key({ last4: "envk", fromEnv: true }) : key({ last4: "wxyz", envFallback: true, projects: ["a"] }) } }),
      "GET /projects": { body: { projects: [{ id: "a", name: "Alpha", destination: { kind: "linear" } }] } },
      "DELETE /integrations/linear/default": () => { removed = true; return { body: { ok: true } }; },
    });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    const lin = section("linear");
    expect(lin.querySelector(".ds-badge")!.textContent, "control: it is connected").toBe("Connected");
    expect(lin.querySelector("#linear-replace"), "Replace is still offered").not.toBeNull();
    const note = lin.querySelector(".ds-settings__body .ds-note")!.textContent!;
    expect(note).toContain("LINEAR_TOKEN");
    expect(note).toMatch(/used first/i);
    $("linear-disconnect").click();
    const ask = $("linear-disconnect-consequence").textContent!;
    expect(ask).toContain("Linear will go back to the API key set in LINEAR_TOKEN.");
    expect(ask, "the question claims projects stop filing").not.toMatch(/stop filing/i);
    expect(ask, "the question names projects that keep filing").not.toContain("Alpha");
    $("linear-disconnect-confirm").click();
    await flush();
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/admin/api/integrations/linear/default"]);
    expect($("linear-status").textContent, "after it the section shows the environment's key").toContain("envk");
    expect(section("linear").querySelector(".ds-note")!.textContent).toContain("LINEAR_TOKEN");
  });

  it("a failed read of the integrations says so and offers no Connect forms", async () => {
    stubRoutes({ "GET /integrations": { status: 500, body: { error: "down" } }, "GET /projects": { body: { projects: [] } } });
    const { renderIntegrations } = await mountApp();
    await renderIntegrations(SELF_HOST);
    const msg = document.querySelector(".ds-message")!;
    expect(msg, "no message that the state could not be read").toBeTruthy();
    expect(msg.textContent).toMatch(/couldn't read/i);
    expect(msg.classList.contains("ds-message--danger") === false && msg.classList.contains("ds-message--success") === false, "the message is not neutral").toBe(true);
    expect(document.querySelectorAll("input[type=password]").length, "Connect forms offered for a state we could not read").toBe(0);
    expect(document.querySelector("#page-title")!.textContent, "control: the screen still rendered").toBe("Integrations");
  });
});

describe("integrations.ts copy", () => {
  it("has no em dash in any string", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(`${process.cwd()}/integrations.ts`, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(src.length, "control: the file was read").toBeGreaterThan(500);
    expect(src.includes(String.fromCharCode(0x2014))).toBe(false);
  });
});
