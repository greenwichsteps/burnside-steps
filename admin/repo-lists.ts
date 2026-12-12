import { apiFor } from "./dom";
import type { errorMessage } from "./messages";

/**
 * The repositories (GitHub) or projects (GitLab) a connection can see, for the project page's
 * repository field. Asks GET /integrations/<kind>/<connection>/repos.
 */

export interface Repo { path: string; name: string }

/**
 * Never rejects: apiFor turns a dropped connection into status 0. `host` and `q` are sent only
 * when non-blank, because the relay rejects a present-but-empty `q`.
 */
export async function loadRepos(
  apiBase: string,
  kind: "github" | "gitlab",
  connection: string,
  opts: { host?: string; q?: string } = {},
): Promise<{ ok: true; repos: Repo[]; truncated: boolean } | { ok: false; error?: Parameters<typeof errorMessage>[0]; status: number }> {
  const params: string[] = [];
  if (opts.host?.trim()) params.push(`host=${encodeURIComponent(opts.host.trim())}`);
  if (opts.q?.trim()) params.push(`q=${encodeURIComponent(opts.q.trim())}`);
  const query = params.length ? `?${params.join("&")}` : "";
  const { status, body } = await apiFor(apiBase)(`/integrations/${kind}/${encodeURIComponent(connection)}/repos${query}`);
  // A 200 without a repos array is not an answer either (a proxy's error page, say).
  if (status !== 200 || !Array.isArray(body?.repos)) return { ok: false, error: body?.error, status };
  return { ok: true, repos: body.repos as Repo[], truncated: body.truncated === true };
}

/** Whether the typed text is part of any listed repository's path, ignoring case and edge spaces. */
export function matchesAny(text: string, repos: Repo[]): boolean {
  const t = text.trim().toLowerCase();
  return repos.some((r) => r.path.toLowerCase().includes(t));
}
