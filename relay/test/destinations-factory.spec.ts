import { describe, it, expect } from "vitest";
import { getDestination } from "../src/destinations";
import type { ProjectConfig } from "../src/types";

describe("getDestination", () => {
  it("returns a submit function for a project with no destination (flat Linear fields)", () => {
    const d = getDestination({ teamId: "t", origins: [] } as ProjectConfig);
    expect(typeof d.submit).toBe("function");
  });
  it("returns a submit function for a github project", () => {
    const d = getDestination({ teamId: "", origins: [], destination: { kind: "github", owner: "a", repo: "b" } } as ProjectConfig);
    expect(typeof d.submit).toBe("function");
  });
  it("returns a submit function for a gitlab project", () => {
    const d = getDestination({ teamId: "", origins: [], destination: { kind: "gitlab", projectId: "a/b" } } as ProjectConfig);
    expect(typeof d.submit).toBe("function");
  });
});
