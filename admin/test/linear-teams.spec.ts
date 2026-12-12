import { describe, it, expect, vi, afterEach } from "vitest";
import { describeDestination, loadLinearTeams, type LinearTeam, type ProjectSummary } from "../linear-teams";

// The sentence a project row uses to say where its feedback goes.
//
// The ids are chosen so a swapped or loosened lookup prints a DIFFERENT string: the team in the
// "project not in team" row has a short id unlike its project's, and the "team not found" row's
// team shares its first eight characters with a team that IS listed, so a lookup by short id
// would find it.
const WEBSITE = { id: "9e8d7c6b-0000-4000-8000-000000000000", name: "Website" };
const ACME: LinearTeam = { id: "1a2b3c4d-0000-4000-8000-000000000000", name: "Acme", key: "ACM", projects: [WEBSITE] };
const OTHER_ID_TEAM: LinearTeam = { ...ACME, id: "7c9d0e1f-0000-4000-8000-000000000000" };

const linear = (teamId: string, projectId?: string): ProjectSummary => ({ teamId: "stale", destination: { kind: "linear", teamId, ...(projectId ? { projectId } : {}) } });

const ROWS: [string, ProjectSummary, LinearTeam[] | null, string][] = [
  ["linear, team found, project found", linear(ACME.id, WEBSITE.id), [ACME], "Linear · Acme / Website"],
  ["linear, team found, no projectId", linear(ACME.id), [ACME], "Linear · Acme"],
  ["linear, team found, projectId not in team", linear(OTHER_ID_TEAM.id, "1a2b3c4d-5555-4000-8000-000000000000"), [OTHER_ID_TEAM], "Linear · Acme / project name unavailable"],
  ["linear, team not found", linear("1a2b3c4d-9999-4000-8000-000000000000", WEBSITE.id), [ACME], "Linear · team name unavailable"],
  ["linear, teams === null", linear(ACME.id, WEBSITE.id), null, "Linear · team name unavailable"],
  ["top-level teamId, no destination", { teamId: ACME.id, linearProjectId: WEBSITE.id }, [ACME], "Linear · Acme / Website"],
  ["top-level teamId, teams === null", { teamId: ACME.id, linearProjectId: WEBSITE.id }, null, "Linear · team name unavailable"],
  // A findable top-level teamId beside a GitHub destination: the destination wins.
  ["github", { teamId: ACME.id, destination: { kind: "github", owner: "acme", repo: "web" } }, [ACME], "GitHub · acme/web"],
  ["gitlab, no host", { teamId: ACME.id, destination: { kind: "gitlab", projectId: "acme/web" } }, [ACME], "GitLab · acme/web"],
  ["gitlab, host", { destination: { kind: "gitlab", projectId: "acme/web", host: "gitlab.example.com" } }, null, "GitLab · acme/web on gitlab.example.com"],
];

describe("describeDestination", () => {
  it.each(ROWS)("%s", (_name, project, teams, expected) => {
    expect(describeDestination(project, teams)).toBe(expected);
  });

  // No row may show a piece of a Linear id: it names nothing a person can recognize.
  it.each(ROWS)("%s: shows no part of an id", (_name, project, teams) => {
    expect(describeDestination(project, teams)).not.toMatch(/[0-9a-f]{8}/);
  });
});

describe("loadLinearTeams", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

  it("returns the relay's teams", async () => {
    answer(200, { teams: [ACME], truncated: true });
    expect(await loadLinearTeams("/admin/api")).toEqual({ ok: true, teams: [ACME], truncated: true });
  });

  it("hands back the relay's token on a refusal, without rejecting", async () => {
    answer(502, { error: "auth failed" });
    expect(await loadLinearTeams("/admin/api")).toEqual({ ok: false, token: "auth failed", status: 502 });
  });

  it("does not take a 200 without a teams array as an answer", async () => {
    answer(200, {});
    expect((await loadLinearTeams("/admin/api")).ok).toBe(false);
  });

  it("survives a dropped connection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect(await loadLinearTeams("/admin/api")).toEqual({ ok: false, token: undefined, status: 0 });
  });

  // Each Linear key reaches its own workspace, so the teams are asked of one key.
  it("asks the named connection, and `default` when none is named", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ teams: [] }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    await loadLinearTeams("/admin/api", "bbbbbbbbbb");
    await loadLinearTeams("/admin/api");
    expect(f.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual(["/admin/api/integrations/linear/bbbbbbbbbb/teams", "/admin/api/integrations/linear/default/teams"]);
  });
});
