import type { TagDef } from "./types";
import { isValidAccent } from "./theme";

export interface FetchedWidgetConfig {
  removeBranding: boolean;
  tags: TagDef[];
  theme?: { accent: string };
  /** Which query parameter carries the access key, so key mode posts just that one rather than
   *  the whole query string. Falls back to the relay's own default. */
  keyParam: string;
  /**
   * Whether the relay actually answered. False means every field above is a fallback rather than
   * the operator's configuration.
   *
   * Without this, a relay that is down, misconfigured, or refusing this origin is
   * indistinguishable from an operator who defined no tags: both produce `tags: []`. The operator's
   * tags simply vanish from their own site.
   */
  configLoaded: boolean;
}

/** The relay publishes the same fallback from widget-config; both sides have to agree on it, or
 *  when the config cannot be fetched a project that never set a name would read a parameter its
 *  links do not carry. */
const DEFAULT_KEY_PARAM = "burnside";

const FAILED = { removeBranding: false, tags: [], keyParam: DEFAULT_KEY_PARAM, configLoaded: false };

/**
 * The only channel this has to the operator, so it carries what they need to act: the exact URL and
 * why it failed. A widget on a customer's site cannot surface this anywhere else, and the person
 * who has to fix it is not the person looking at the page.
 *
 * `warn` rather than `error`: nothing is broken for the visitor, who can still file feedback
 * without tags. It is the operator's configuration that is not being applied.
 */
function warnConfigFailed(url: string, project: string, why: string): void {
  console.warn(`[BurnsideSteps] could not load the widget config for project "${project}" (${why}). `
    + `Tags, theme, and badge settings are not being applied. Requested: ${url}`);
}

export async function fetchWidgetConfig(relay: string, projectId: string): Promise<FetchedWidgetConfig> {
  const url = `${relay}/api/widget-config?project=${encodeURIComponent(projectId)}`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      // 403 is the common one and it is deliberately ambiguous on the relay side: it means the
      // project does not exist OR this origin is not on its allow-list, and the endpoint must not
      // say which. Naming the origin here is what makes it actionable from the other end.
      warnConfigFailed(url, projectId, `HTTP ${res.status}${res.status === 403
        ? `; the project may not exist, or ${typeof location === "undefined" ? "this page's origin" : location.origin} may not be in its allowed origins`
        : ""}`);
      return { ...FAILED };
    }
    const data = (await res.json()) as { removeBranding?: boolean; tags?: TagDef[]; keyParam?: unknown };
    // Same fail-safe posture as tags: an invalid accent yields no theme at all,
    // never a half-applied one. isValidAccent is enforced again here even though
    // the relay also enforces it, because the value crosses a trust boundary.
    const accent = (data as { theme?: { accent?: unknown } }).theme?.accent;
    const theme = isValidAccent(accent) ? { accent } : undefined;
    return {
      removeBranding: data.removeBranding === true,
      tags: Array.isArray(data.tags) ? data.tags : [],
      // A non-string or empty value falls back rather than being trusted: it crosses a trust
      // boundary like the accent does, and an empty name would make the widget read the parameter
      // called "" and gate against nothing.
      keyParam: typeof data.keyParam === "string" && data.keyParam ? data.keyParam : DEFAULT_KEY_PARAM,
      configLoaded: true,
      ...(theme ? { theme } : {}),
    };
  } catch (e) {
    // A throw here is the network failing, CORS refusing the response, or a body that is not JSON.
    warnConfigFailed(url, projectId, String(e));
    return { ...FAILED }; // fail-safe: badge shows, no tags, default palette
  }
}
