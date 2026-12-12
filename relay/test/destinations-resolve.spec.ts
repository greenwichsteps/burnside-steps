import { describe, it, expect } from "vitest";
import { resolveDestination } from "../src/destinations/resolve";
import type { ProjectConfig } from "../src/types";

const base: ProjectConfig = { teamId: "", origins: [] };

describe("resolveDestination", () => {
  it("derives a linear destination from the flat fields when destination is absent", () => {
    const p: ProjectConfig = { ...base, teamId: "team-1", linearProjectId: "proj-1", labelIds: ["l1"] };
    expect(resolveDestination(p)).toEqual({ kind: "linear", teamId: "team-1", projectId: "proj-1", labelIds: ["l1"] });
  });
  it("returns an explicit github destination unchanged", () => {
    const d = { kind: "github", owner: "acme", repo: "web", labels: ["bug"] } as const;
    expect(resolveDestination({ ...base, destination: d })).toBe(d);
  });
  it("returns an explicit gitlab destination unchanged", () => {
    const d = { kind: "gitlab", projectId: "acme/web", host: "gitlab.example.com" } as const;
    expect(resolveDestination({ ...base, destination: d })).toBe(d);
  });
  it("prefers an explicit destination over the flat fields", () => {
    const d = { kind: "github", owner: "a", repo: "b" } as const;
    expect(resolveDestination({ ...base, teamId: "t", destination: d })).toBe(d);
  });
  it("folds top-level labelIds into an explicit linear destination that lacks them", () => {
    const d = { kind: "linear", teamId: "t" } as const;
    const p: ProjectConfig = { ...base, teamId: "t", destination: d, labelIds: ["l1"] };
    expect(resolveDestination(p)).toEqual({ kind: "linear", teamId: "t", labelIds: ["l1"] });
  });
  it("prefers the explicit linear destination's own labelIds over top-level ones", () => {
    const d = { kind: "linear", teamId: "t", labelIds: ["own-l1"] } as const;
    const p: ProjectConfig = { ...base, teamId: "t", destination: d, labelIds: ["top-l1"] };
    expect(resolveDestination(p)).toEqual({ kind: "linear", teamId: "t", labelIds: ["own-l1"] });
  });
  it("keeps connection", () => {
    const l = { kind: "linear", teamId: "t", connection: "abcdefghij" } as const;
    expect(resolveDestination({ ...base, teamId: "t", destination: l })).toEqual({ kind: "linear", teamId: "t", connection: "abcdefghij" });
    const g = { kind: "github", owner: "a", repo: "b", connection: "abcdefghij" } as const;
    expect(resolveDestination({ ...base, destination: g })).toEqual(g);
    const gl = { kind: "gitlab", projectId: "a/b", connection: "abcdefghij" } as const;
    expect(resolveDestination({ ...base, destination: gl })).toEqual(gl);
  });
  it("gives a project with only flat fields no connection", () => {
    expect(resolveDestination({ ...base, teamId: "t" })).not.toHaveProperty("connection");
  });
});
