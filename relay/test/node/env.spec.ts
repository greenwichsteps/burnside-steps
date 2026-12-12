import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildServerConfig } from "../../src/node/env";
import { limitersReadBy } from "../helpers/limiters";
import { mintTenantId } from "../../src/storage";
import { readFileSync } from "node:fs";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bs-env-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// buildServerConfig copies every string setting Env declares from the process environment. One it
// misses is unset on Node whatever the operator sets: without GITLAB_ALLOWED_HOSTS self-managed
// GitLab cannot be allow-listed, without SUBMIT_NONCE_KEY tickets cannot be signed. A sweep over
// every string setting, so the next one added cannot be missed.
describe("every string setting the relay declares reaches it on Node", () => {
  const declared = () => {
    const types = readFileSync(new URL("../../src/types.ts", import.meta.url), "utf8");
    const env = types.slice(types.indexOf("export interface Env"), types.indexOf("\n}\n", types.indexOf("export interface Env")));
    return [...env.matchAll(/^\s+([A-Z][A-Z0-9_]+)\??: string;/gm)].map((m) => m[1]!);
  };

  it("finds the settings to check", () => {
    expect(declared(), "control: the sweep reads Env").toEqual(expect.arrayContaining(["LINEAR_TOKEN", "GITLAB_ALLOWED_HOSTS", "SUBMIT_NONCE_KEY"]));
  });

  const SETTINGS = ["LINEAR_TOKEN", "ADMIN_SETUP_TOKEN", "SHOT_SIGNING_KEY", "SUBMIT_NONCE_KEY", "GITLAB_ALLOWED_HOSTS", "LINEAR_OAUTH_CLIENT_ID", "LINEAR_OAUTH_CLIENT_SECRET", "LINEAR_OAUTH_REDIRECT_URI"];

  it.each(SETTINGS)("%s", (name) => {
    expect(declared(), `${name} is no longer declared on Env; update this list`).toContain(name);
    const cfg = buildServerConfig({ DATA_DIR: dir, [name]: `value-of-${name}` });
    expect((cfg.env as unknown as Record<string, unknown>)[name]).toBe(`value-of-${name}`);
  });

  it("checks every one Env declares", () => {
    expect(declared().sort(), "a setting Env declares is missing from the list above").toEqual([...SETTINGS].sort());
  });
});

// TRUSTED_PROXIES reaches the server, and a bad entry stops startup.
describe("TRUSTED_PROXIES", () => {
  it("is empty by default, so the socket address is the client", () => {
    expect(buildServerConfig({ DATA_DIR: dir }).trustedProxies).toEqual([]);
  });
  it("is parsed into the server config", () => {
    const t = buildServerConfig({ DATA_DIR: dir, TRUSTED_PROXIES: "127.0.0.1, 172.18.0.0/16" }).trustedProxies;
    expect(t).toHaveLength(2);
    expect(t.some((m) => m("172.18.4.4"))).toBe(true);
  });
  it("stops startup with a message naming the bad entry", () => {
    expect(() => buildServerConfig({ DATA_DIR: dir, TRUSTED_PROXIES: "nginx" })).toThrow(/TRUSTED_PROXIES: "nginx"/);
  });
});

describe("buildServerConfig", () => {
  // How the setup wizard knows to say .env and not Wrangler. Fixed, not read from the
  // process environment: it says what this code is, not what an operator chose.
  it("says the relay runs on Node", () => {
    expect(buildServerConfig({ DATA_DIR: dir }).env.RELAY_RUNTIME).toBe("node");
    expect(buildServerConfig({ DATA_DIR: dir, RELAY_RUNTIME: "cloudflare" }).env.RELAY_RUNTIME).toBe("node");
  });
  it("defaults port to 8787 and public base to localhost", () => {
    const cfg = buildServerConfig({ DATA_DIR: dir });
    expect(cfg.port).toBe(8787);
    expect(cfg.publicBaseUrl).toBe("http://localhost:8787");
  });
  it("reads PORT and PUBLIC_BASE_URL", () => {
    const cfg = buildServerConfig({ DATA_DIR: dir, PORT: "3000", PUBLIC_BASE_URL: "https://feedback.example.com" });
    expect(cfg.port).toBe(3000);
    expect(cfg.publicBaseUrl).toBe("https://feedback.example.com");
  });
  it("wires the injected stores and limiters, and carries secrets", async () => {
    const cfg = buildServerConfig({ DATA_DIR: dir, LINEAR_TOKEN: "lin", ADMIN_SETUP_TOKEN: "tok" });
    expect(cfg.env.LINEAR_TOKEN).toBe("lin");
    expect(cfg.env.ADMIN_SETUP_TOKEN).toBe("tok");
    expect(typeof cfg.env.makeConfigStore).toBe("function");
    expect(typeof cfg.env.makeBlobStore).toBe("function");
    expect((await cfg.env.SUBMIT_LIMITER!.limit({ key: "x" })).success).toBe(true);
    const store = cfg.env.makeConfigStore!(mintTenantId("default"));
    await store!.put("integration:linear", "t");
    expect(await store!.get("integration:linear")).toBe("t");
  });

  // The Node self-host has to supply these too. wrangler-config.spec.ts ties relay/wrangler.jsonc
  // to what the source reads, and this does the same for node/env.ts. Without it, deleting a
  // limiter from node/env.ts leaves every other test green while the self-host serves that
  // endpoint unthrottled.
  //
  // This checks the BUILT env rather than parsing node/env.ts as text, so it tests the runtime
  // rather than the source, and a limiter named only in a comment cannot satisfy it.
  it("injects every rate limiter the relay source reads", () => {
    const read = limitersReadBy(new URL("../../src/", import.meta.url));
    expect(read.length).toBeGreaterThan(0); // guard against the scan silently matching nothing
    const env = buildServerConfig({ DATA_DIR: dir }).env as unknown as Record<string, unknown>;
    const missing = read.filter((name) => !env[name]);
    expect(missing, `src/node/env.ts does not inject: ${missing.join(", ")}`).toEqual([]);
  });

  it("parses PROJECT_MAP JSON and rejects invalid JSON", () => {
    const cfg = buildServerConfig({ DATA_DIR: dir, PROJECT_MAP: JSON.stringify({ demo: { teamId: "t", origins: ["https://o"] } }) });
    expect(cfg.env.PROJECT_MAP!.demo!.teamId).toBe("t");
    expect(() => buildServerConfig({ DATA_DIR: dir, PROJECT_MAP: "{bad" })).toThrow(/PROJECT_MAP/);
  });
});

describe("SHOT_RETENTION_DAYS parsing", () => {
  // Use the per-test temp dir (cleaned in afterEach) so no stray directory is left behind.
  const base = () => ({ PUBLIC_BASE_URL: "http://localhost:8787", DATA_DIR: dir });
  it("defaults to 0 (disabled) when unset", () => {
    expect(buildServerConfig({ ...base() }).retentionDays).toBe(0);
  });
  it("parses a positive integer", () => {
    expect(buildServerConfig({ ...base(), SHOT_RETENTION_DAYS: "30" }).retentionDays).toBe(30);
  });
  it("treats non-positive or invalid values as disabled", () => {
    expect(buildServerConfig({ ...base(), SHOT_RETENTION_DAYS: "0" }).retentionDays).toBe(0);
    expect(buildServerConfig({ ...base(), SHOT_RETENTION_DAYS: "-5" }).retentionDays).toBe(0);
    expect(buildServerConfig({ ...base(), SHOT_RETENTION_DAYS: "abc" }).retentionDays).toBe(0);
  });
});

// The env is built from a fixed list, so a setting the list leaves out never reaches the relay:
// without the Linear app's three settings, the Node self-host cannot offer Connect Linear. Checked
// through the route the panel asks, not the env object.
describe("the Linear app settings", () => {
  async function integrations(processEnv: Record<string, string>): Promise<Record<string, unknown>> {
    const { handleAdmin } = await import("../../src/admin-api");
    const { invalidateConfigCache } = await import("../../src/config-store");
    const { req } = await import("../helpers/adminReq");
    invalidateConfigCache();
    const { env } = buildServerConfig({ DATA_DIR: dir, PUBLIC_BASE_URL: "https://relay.example.com", ADMIN_SETUP_TOKEN: "test-setup-token-of-adequate-length", ...processEnv });
    await handleAdmin(req("/admin/api/setup", { method: "POST", body: JSON.stringify({ setupToken: "test-setup-token-of-adequate-length", password: "password1" }) }), env);
    const login = await handleAdmin(req("/admin/api/login", { method: "POST", body: JSON.stringify({ password: "password1" }) }), env);
    const cookie = /__Host-bs_admin=[^;]+/.exec(login.headers.get("Set-Cookie") || "")![0];
    const res = await handleAdmin(req("/admin/api/integrations", { headers: { Cookie: cookie } }), env);
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  }
  const app = {
    LINEAR_OAUTH_CLIENT_ID: "client_id_x",
    LINEAR_OAUTH_CLIENT_SECRET: "client_secret_x",
    LINEAR_OAUTH_REDIRECT_URI: "https://relay.example.com/admin/oauth/linear/callback",
  };
  it("with all three set, the Integrations page is told to offer Connect Linear", async () => {
    expect((await integrations(app)).linearOAuth).toBe(true);
  });
  it("without them, it is not", async () => {
    expect(await integrations({})).not.toHaveProperty("linearOAuth");
  });
  it.each(Object.keys(app))("without %s alone, it is not", async (k) => {
    const partial: Record<string, string> = { ...app };
    delete partial[k];
    expect(await integrations(partial)).not.toHaveProperty("linearOAuth");
  });
});
