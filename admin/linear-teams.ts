import { apiFor } from "./dom";
import type { errorMessage } from "./messages";

/**
 * The connected Linear key's teams, and the sentence a project row uses to say where its feedback
 * goes.
 *
 * A raw team UUID ("team 1a2b3c4d-...") is something nobody can read. Linear names exist only on
 * Linear's side, so the list asks the relay for them (GET /integrations/linear/<connection>/teams)
 * and says the name is unavailable when that answer is missing: no token, a revoked key, Linear
 * down, or a team the key cannot see. The fallback IS the answer in those cases, not an error to
 * report: the row is still correct, only less friendly.
 */

export interface LinearTeam { id: string; name: string; key: string; projects: { id: string; name: string }[] }

/** The project fields a destination is read from, including the top-level Linear pair. */
export type ProjectSummary = {
  /** ms since epoch of the last accepted feedback; absent when the project has never filed one. */
  lastFeedbackAt?: number;
  /** The tracker refused a report in a way retrying can't fix, since the last one filed. */
  lastFailureAt?: number;
  teamId?: string;
  linearProjectId?: string;
  destination?: { kind?: string; teamId?: string; projectId?: string; owner?: string; repo?: string; host?: string; connection?: string };
};

/**
 * Never rejects: apiFor turns a dropped connection into status 0. `token` goes to errorMessage.
 * `connection` is the Linear key to ask with; with none, `default`.
 */
export async function loadLinearTeams(apiBase: string, connection?: string): Promise<
  { ok: true; teams: LinearTeam[]; truncated: boolean } | { ok: false; token: Parameters<typeof errorMessage>[0]; status: number }
> {
  const { status, body } = await apiFor(apiBase)(`/integrations/linear/${encodeURIComponent(connection ?? "default")}/teams`);
  // A 200 without a teams array is not an answer either (a proxy's error page, say).
  if (status !== 200 || !Array.isArray(body?.teams)) return { ok: false, token: body?.error, status };
  return { ok: true, teams: body.teams as LinearTeam[], truncated: body.truncated === true };
}

/**
 * Which tracker a project files into, mirroring the relay's resolveDestination: a stored
 * destination wins, and a project saved without one files to Linear through its top-level teamId
 * and linearProjectId. The relay stores a top-level teamId on every project, GitHub and GitLab ones
 * included, so its presence alone never means Linear. A destination with no kind is Linear, as the
 * editor reads it.
 */
export function goesToLinear(p: ProjectSummary): boolean {
  const kind = p.destination?.kind;
  return kind !== "github" && kind !== "gitlab";
}

export function describeDestination(p: ProjectSummary, teams: LinearTeam[] | null): string {
  const d = p.destination;
  if (d?.kind === "github") return `GitHub · ${d.owner ?? ""}/${d.repo ?? ""}`;
  if (d?.kind === "gitlab") return `GitLab · ${d.projectId ?? ""}${d.host ? ` on ${d.host}` : ""}`;
  const teamId = (d ? d.teamId : p.teamId) ?? "";
  const projectId = d ? d.projectId : p.linearProjectId;
  const team = teams?.find((t) => t.id === teamId);
  // An unknown team says only that: a project id under a team we cannot name is noise, and so is
  // the team's short id, which names nothing a person could recognize.
  if (!team) return "Linear · team name unavailable";
  if (!projectId) return `Linear · ${team.name}`;
  const project = team.projects.find((x) => x.id === projectId);
  // Likewise a project the team's list doesn't name: its id would mean nothing either.
  return `Linear · ${team.name} / ${project ? project.name : "project name unavailable"}`;
}
