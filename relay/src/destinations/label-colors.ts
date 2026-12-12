import type { Env, TagDef } from "../types";

/**
 * A tag's color reaches GitHub and GitLab as it reaches Linear.
 *
 * Both trackers create a label they haven't seen when an issue names it, in their own default
 * color, so before the issue is filed the relay creates each missing tag label in the tag's
 * color. Three rules, the same as Linear's resolveLinearLabelIds:
 *
 * - **Best-effort.** A label that can't be made costs its color, never the report: the issue is
 *   still filed and the tracker makes the label in its default color.
 * - **An existing label is left alone.** The repository's labels are its owner's; the relay never
 *   recolors one, including a gray label the tracker made in its default color.
 * - **Remembered for a while.** A label made or found is cached in KV for LABEL_CACHE_TTL, so each
 *   report doesn't pay a call per tag. A failure isn't cached, so the next report tries again.
 *   Node self-host has no KV and asks every time, as it does for Linear.
 */

/** Seconds a label made or found is remembered. Linear's label cache uses the same. */
const LABEL_CACHE_TTL = 300;

export type LabelOutcome = "created" | "exists" | "failed";
export type ColoredTag = TagDef & { color: string };

const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * @param cacheKey names the repository or project, not the tenant: whether a label exists there is
 *   the same fact for every tenant filing to it, as Linear's team-keyed cache assumes.
 * @param create makes one label and says what happened. It may throw; that counts as "failed".
 */
export async function ensureTagLabels(
  env: Env, cacheKey: string, tags: readonly TagDef[], create: (tag: ColoredTag) => Promise<LabelOutcome>,
): Promise<void> {
  const colored = tags.filter((t): t is ColoredTag => typeof t.color === "string" && HEX.test(t.color));
  if (!colored.length) return;
  try {
    let known = new Set<string>();
    if (env.CONFIG) {
      const cached = await env.CONFIG.get(cacheKey);
      if (cached) { try { known = new Set(JSON.parse(cached) as string[]); } catch { /* rebuilt below */ } }
    }
    const todo = colored.filter((t) => !known.has(t.name.toLowerCase()));
    if (!todo.length) return;
    const outcomes = await Promise.all(todo.map(async (t) => {
      try { return await create(t); }
      catch (e) { console.error("tag label create failed", t.name, e); return "failed" as const; }
    }));
    let changed = false;
    outcomes.forEach((o, i) => {
      if (o === "failed") return;
      known.add(todo[i]!.name.toLowerCase());
      changed = true;
    });
    if (changed && env.CONFIG) await env.CONFIG.put(cacheKey, JSON.stringify([...known]), { expirationTtl: LABEL_CACHE_TTL });
  } catch (e) {
    console.error("tag label colors failed", cacheKey, e);
  }
}
