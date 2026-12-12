import type { TagDef } from "../types";

// Resolve the visitor's selected tag ids against the project vocabulary, in vocabulary
// order, dropping ids that don't exist. This is where "visitor picks from the operator's
// set only" is enforced: an unknown id is not in `tags`, so it is ignored.
export function selectedTags(tags: readonly TagDef[] | undefined, ids: readonly string[] | undefined): TagDef[] {
  if (!tags?.length || !ids?.length) return [];
  const want = new Set(ids);
  return tags.filter((t) => want.has(t.id));
}

// Merge tag label names into a base label-name list (GitHub/GitLab), de-duplicated,
// base first. Used by the name-based destinations.
export function mergeLabels(base: readonly string[] | undefined, tagNames: readonly string[]): string[] {
  const out = [...(base ?? [])];
  for (const n of tagNames) if (!out.includes(n)) out.push(n);
  return out;
}
