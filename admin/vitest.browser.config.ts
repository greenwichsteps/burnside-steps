import { defineConfig } from "vitest/config";
// Real Chromium, so a separate run from the jsdom suite: `pnpm test:browser`, after
// `pnpm exec playwright-core install chromium-headless-shell`. Node environment, because the test
// drives the browser from outside rather than running inside a DOM.
export default defineConfig({ test: { environment: "node", include: ["test/browser/**/*.browser.ts"], testTimeout: 60_000, hookTimeout: 60_000 } });
