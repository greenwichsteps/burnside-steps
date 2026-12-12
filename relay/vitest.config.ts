import { defineConfig } from "vitest/config";
export default defineConfig({
  // setupFiles: an unstubbed fetch to anything but loopback fails the test.
  test: { environment: "node", include: ["test/**/*.spec.ts"], setupFiles: ["./test/helpers/offline-setup.ts"] },
});
