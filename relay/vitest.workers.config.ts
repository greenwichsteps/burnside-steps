import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// A second, deliberately tiny suite that runs inside workerd instead of Node.
//
// It exists because the main suite (vitest.config.ts, `environment: "node"`) structurally cannot
// catch runtime limits that only the real Workers runtime enforces: a PBKDF2 ITER of 600_000 passes
// every Node test and throws NotSupportedError on every Cloudflare request, so relay admin auth
// breaks in production while CI stays green.
//
// Keep this suite small and limited to code whose behavior is runtime-dependent -- crypto limits,
// runtime APIs that differ from Node. Everything else belongs in the fast Node suite.
//
// It does NOT see production's globals. The plugin runs our modules in the isolate Vitest runs in,
// and Vitest needs Node, so nodejs_compat is on here whatever wrangler.jsonc says: `Buffer` and
// `process` exist in this suite and not in production. A Node-only API in Worker code is caught by
// test/worker-runtime.spec.ts instead.
//
// The workerd isolate comes from the `cloudflareTest()` Vite plugin in @cloudflare/vitest-plugin,
// which does not support a custom `environment` or `runner`. That is why this config sets neither.
export default defineConfig({
  plugins: [
    cloudflareTest({
      // Match relay/wrangler.jsonc so tests see production's runtime semantics. No bindings are
      // configured because nothing here needs them; add them only if a test genuinely does.
      miniflare: { compatibilityDate: "2026-07-14" },
    }),
  ],
  test: {
    include: ["test-workers/**/*.spec.ts"],
    // As in the Node config: an unstubbed fetch to anything but loopback fails the test.
    // This suite makes no network call today; the guard is here so the next file added cannot.
    setupFiles: ["./test/helpers/offline-setup.ts"],
  },
});
