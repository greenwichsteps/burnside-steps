import { defineConfig } from "vitest/config";
// Dates on screen are in the viewer's time zone, so the suite pins one: a test written in one zone
// then reads the same in CI and in any other.
process.env.TZ = "UTC";
export default defineConfig({ test: { include: ["test/**/*.spec.ts"], environment: "jsdom", env: { TZ: "UTC" } } });
