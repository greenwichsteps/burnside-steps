import { parseTrustedProxies, type TrustedProxies } from "./http";
import type { Env, ProjectConfig } from "../types";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { JsonConfigBackend, JsonConfigStore } from "./config-store";
import { FsBlobStore } from "./blob-store";
import { MemoryRateLimiter } from "./rate-limit";

export interface ServerConfig {
  env: Env;
  port: number;
  publicBaseUrl: string;
  retentionDays: number;
  /** Where the config and screenshots live; also where an operator's own favicon.svg is read from. */
  dataDir: string;
  /** Proxies whose X-Forwarded-For names the visitor (TRUSTED_PROXIES). Empty: none. */
  trustedProxies: TrustedProxies;
}

export function buildServerConfig(processEnv: Record<string, string | undefined>): ServerConfig {
  const port = processEnv.PORT ? Number(processEnv.PORT) : 8787;
  const dataDir = processEnv.DATA_DIR ?? "./data";
  const publicBaseUrl = processEnv.PUBLIC_BASE_URL ?? `http://localhost:${port}`;
  if (!processEnv.PUBLIC_BASE_URL) {
    console.warn(`PUBLIC_BASE_URL is not set; defaulting to ${publicBaseUrl}. Screenshot URLs and CORS will use this origin.`);
  }

  let projectMap: Record<string, ProjectConfig> = {};
  if (processEnv.PROJECT_MAP) {
    try {
      projectMap = JSON.parse(processEnv.PROJECT_MAP) as Record<string, ProjectConfig>;
    } catch {
      throw new Error("PROJECT_MAP is not valid JSON");
    }
  }

  mkdirSync(dataDir, { recursive: true });
  const shotsRoot = join(dataDir, "shots");
  mkdirSync(shotsRoot, { recursive: true });
  const backend = new JsonConfigBackend(join(dataDir, "config.json"));

  const env: Env = {
    // No `?? ""`: an unset token reads as absent, not as an empty string. Every read is
    // truthiness-guarded, so behavior is the same either way.
    LINEAR_TOKEN: processEnv.LINEAR_TOKEN,
    // The Linear app Connect Linear signs in with. Connect Linear is offered only when all
    // three are set (linearOAuthConfig); this list is the only way a setting reaches the relay.
    LINEAR_OAUTH_CLIENT_ID: processEnv.LINEAR_OAUTH_CLIENT_ID,
    LINEAR_OAUTH_CLIENT_SECRET: processEnv.LINEAR_OAUTH_CLIENT_SECRET,
    LINEAR_OAUTH_REDIRECT_URI: processEnv.LINEAR_OAUTH_REDIRECT_URI,
    PROJECT_MAP: projectMap,
    SHOT_SIGNING_KEY: processEnv.SHOT_SIGNING_KEY,
    ADMIN_SETUP_TOKEN: processEnv.ADMIN_SETUP_TOKEN,
    RELAY_RUNTIME: "node",
    // Both read by the relay: without them here, on Node a self-managed GitLab host could not be
    // allow-listed and submit tickets would never be signed.
    GITLAB_ALLOWED_HOSTS: processEnv.GITLAB_ALLOWED_HOSTS,
    SUBMIT_NONCE_KEY: processEnv.SUBMIT_NONCE_KEY,
    makeConfigStore: (tenantId) => new JsonConfigStore(backend, tenantId),
    makeBlobStore: (tenantId) => new FsBlobStore(shotsRoot, tenantId),
    SUBMIT_LIMITER: new MemoryRateLimiter(10, 60), // global-per-project ceiling (protects the destination)
    // Inert on a self-host, and injected anyway. handleSubmit only consults it when ipScopedLimit
    // is set, which only the multi-tenant host does -- here SUBMIT_LIMITER above already IS the
    // unqualified per-project ceiling. Present so that the endpoint is throttled rather than
    // unbounded if a deployment ever does set that flag.
    SUBMIT_PROJECT_LIMITER: new MemoryRateLimiter(120, 60),
    SUBMIT_IP_LIMITER: new MemoryRateLimiter(5, 60), // per-IP: one visitor can't starve the project bucket
    LOGIN_LIMITER: new MemoryRateLimiter(5, 60),
    GATE_LIMITER: new MemoryRateLimiter(30, 60),
    // Injected here for the same reason as the rest: an unbound limiter silently
    // disables the throttle, so the self-host would be the one deployment serving
    // screenshots with no ceiling at all.
    SHOT_LIMITER: new MemoryRateLimiter(120, 60),
  };

  const rawDays = processEnv.SHOT_RETENTION_DAYS ? Number(processEnv.SHOT_RETENTION_DAYS) : 0;
  const retentionDays = Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 0;

  // Parsed here so a typo stops the relay at startup with a message, rather than leaving every
  // visitor in one rate-limit bucket without a word.
  const trustedProxies = parseTrustedProxies(processEnv.TRUSTED_PROXIES);

  return { env, port, publicBaseUrl, retentionDays, dataDir, trustedProxies };
}
