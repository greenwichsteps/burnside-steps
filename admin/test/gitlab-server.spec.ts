import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * A host whose relay reaches gitlab.com alone sets `gitlabComOnly`: its panel must not offer a Host
 * field or tell anyone how to use a GitLab server of their own. On a relay you run, the key form's
 * "Open GitLab settings" link opens the token page on the server the project's Host field names,
 * not always gitlab.com's.
 *
 * dom.ts captures #app at module load, so every case mounts #app and then imports afresh.
 */

const SELF = { apiBase: "/admin/api", tabs: [], signOut: () => {}, buildSnippet: () => "" };
const COM_ONLY = { ...SELF, gitlabComOnly: true };
const OWN_SERVER = /your own GitLab server/i;
const GITLAB_COM = "https://gitlab.com/-/user_settings/personal_access_tokens";

const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); for (let i = 0; i < 40; i++) await Promise.resolve(); };

/** A GitLab project, with no GitLab key connected, so the page shows the key form in place. */
async function mountProject(host: object, destination: object = { kind: "gitlab", projectId: "acme/infra" }) {
  document.body.innerHTML = `<div id="app"></div>`;
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (/\/integrations$/.test(u)) return json({ linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } });
    if (u.includes("/entitlements")) return json({ maxProjects: 3 });
    if (u.includes("/projects")) return json({ projects: [{ id: "acme", name: "Acme", origins: ["https://acme.test"], mode: "on", destination }] });
    return json({});
  }));
  const { renderProjectPage } = await import("../project-page");
  await renderProjectPage(host as never, "acme");
  await settle();
}

const link = () => document.getElementById("pc-gitlab-token-settings") as HTMLAnchorElement | null;
const gitlabBox = () => document.getElementById("dest-gitlab")!;

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the GitLab token link", () => {
  it("opens the token page on the server named in Host, as it is typed", async () => {
    await mountProject(SELF);
    expect(link()!.href).toBe(GITLAB_COM);
    const field = document.getElementById("glHost") as HTMLInputElement;
    field.value = "GitLab.Example.com";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(link()!.href).toBe("https://gitlab.example.com/-/user_settings/personal_access_tokens");
    field.value = "";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(link()!.href, "clearing Host goes back to gitlab.com").toBe(GITLAB_COM);
  });

  it("starts on a saved project's own server", async () => {
    await mountProject(SELF, { kind: "gitlab", projectId: "acme/infra", host: "git.acme.test" });
    expect(link()!.href).toBe("https://git.acme.test/-/user_settings/personal_access_tokens");
  });

  it("never becomes anything but an https link to a token page", async () => {
    const { gitlabTokenUrl } = await import("../integrations");
    for (const typed of ["javascript:alert(1)", "evil.test/phish", "a b", "//evil.test", "evil.test?x", "user@evil.test"]) {
      expect(gitlabTokenUrl(typed), typed).toBe(GITLAB_COM);
    }
    expect(gitlabTokenUrl("git.acme.test:8443")).toBe("https://git.acme.test:8443/-/user_settings/personal_access_tokens");
  });
});

describe("a host that reaches gitlab.com alone", () => {
  it("has no Host field and no instructions for a server of your own", async () => {
    await mountProject(COM_ONLY);
    expect(document.getElementById("glHost")).toBeNull();
    expect(gitlabBox().textContent).not.toMatch(OWN_SERVER);
    expect(link()!.href).toBe(GITLAB_COM);
  });

  it("a relay you run keeps both", async () => {
    await mountProject(SELF);
    expect(document.getElementById("glHost")).not.toBeNull();
    expect(gitlabBox().textContent).toMatch(OWN_SERVER);
  });

  it("the key form and the tracker choice say so wherever they appear", async () => {
    const { connectFormHtml, trackerAbout } = await import("../integrations");
    expect(connectFormHtml("gitlab", "", false, COM_ONLY as never)).not.toMatch(OWN_SERVER);
    expect(connectFormHtml("gitlab", "", false, SELF as never)).toMatch(OWN_SERVER);
    expect(trackerAbout("gitlab", COM_ONLY as never)).not.toMatch(/own GitLab server/i);
    expect(trackerAbout("gitlab", COM_ONLY as never)).toContain("gitlab.com");
    expect(trackerAbout("gitlab", SELF as never)).toMatch(/own GitLab server/i);
  });
});

// A host that reaches gitlab.com alone sends its GitLab keys there to be checked. On a relay you
// run, a key with no server address is never sent to gitlab.com on a guess.
describe("which GitLab a new key is checked against", () => {
  const connect = async (host: object) => {
    document.body.innerHTML = `<div id="app"></div>`;
    vi.resetModules();
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (init?.method === "POST" && u.endsWith("/integrations/gitlab")) {
        posts.push(JSON.parse(String(init.body)));
        return json({ connection: { id: "default", last4: "zzzz", projects: [] } });
      }
      if (u.endsWith("/integrations")) return json({ linear: { connections: [] }, github: { connections: [] }, gitlab: { connections: [] } });
      return json({ projects: [] });
    }));
    const { renderIntegrations } = await import("../panel");
    await renderIntegrations(host as never);
    (document.getElementById("gitlab-token") as HTMLInputElement).value = "glpat_zzzz";
    (document.getElementById("gitlab-connect") as HTMLButtonElement).click();
    await settle();
    return posts;
  };

  it("on a host that reaches gitlab.com alone, gitlab.com", async () => {
    const posts = await connect(COM_ONLY);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.host).toBe("gitlab.com");
  });

  it("on a relay you run, none: the key may be for your own server", async () => {
    const posts = await connect(SELF);
    expect(posts).toHaveLength(1);
    expect("host" in posts[0]!).toBe(false);
  });
});
