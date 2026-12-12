import { describe, it, expect } from "vitest";
import { SELF_HOSTED } from "../src/entitlements";

describe("SELF_HOSTED", () => {
  it("is every feature with no project cap", () => {
    expect(SELF_HOSTED).toEqual({ maxProjects: Infinity, removeBranding: true, theming: true });
  });
});
