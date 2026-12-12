import type { ProjectConfig, DestinationConfig } from "../types";

// A project with no explicit `destination` files to Linear: its flat
// teamId/linearProjectId/labelIds fields map onto an implicit linear
// destination. A project saved by the panel carries `destination` directly, and a
// project stored with only the flat fields keeps working with no data migration.
export function resolveDestination(project: ProjectConfig): DestinationConfig {
  const d = project.destination;
  if (d) {
    if (d.kind === "linear") {
      const labelIds = d.labelIds ?? project.labelIds;
      return { ...d, ...(labelIds ? { labelIds } : {}) };
    }
    return d;
  }
  return {
    kind: "linear",
    teamId: project.teamId,
    ...(project.linearProjectId ? { projectId: project.linearProjectId } : {}),
    ...(project.labelIds ? { labelIds: project.labelIds } : {}),
  };
}
