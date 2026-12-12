import { INTERACTIVE_TIMEOUT_MS } from "./timeouts";

export interface RepoListing { path: string; name: string }
export type RepoResult = { ok: true; repos: RepoListing[]; truncated: boolean } | { ok: false; reason: "auth" | "network" | "rate" | "unavailable" };
type Failure = Extract<RepoResult, { ok: false }>;

// GitHub's search accepts a query of at most 256 characters.
const SEARCH_QUERY_MAX = 256;

/**
 * The repositories (GitHub) or projects (GitLab) a stored key can reach, for the dashboard's
 * pickers. `host` and `q` are already validated by the caller: the key is sent to `host`.
 * Never log the token or a response body.
 */
export async function fetchRepos(kind: "github" | "gitlab", token: string, opts: { host?: string; q?: string }): Promise<RepoResult> {
  try {
    return kind === "github" ? await github(token, opts.q) : await gitlab(token, opts.host, opts.q);
  } catch { return { ok: false, reason: "network" }; }
}

const GH_HEADERS = (token: string) => ({ "Authorization": `Bearer ${token}`, "Accept": "application/vnd.github+json", "User-Agent": "burnside-steps" });

function failure(res: Response): Failure | null {
  if (res.status === 429) return { ok: false, reason: "rate" };
  // GitHub's secondary limit is a 403 carrying `retry-after`; the primary one is a 403 with none left.
  if (res.status === 403) return { ok: false, reason: res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after") ? "rate" : "auth" };
  if (res.status === 401) return { ok: false, reason: "auth" };
  if (!res.ok) return { ok: false, reason: "unavailable" }; // includes a 3xx, which fetch does not follow under redirect: "manual"
  return null;
}

async function body(res: Response): Promise<unknown> {
  try { return await res.json(); } catch { return undefined; }
}

function pick(items: unknown, pathField: string): RepoListing[] | null {
  if (!Array.isArray(items)) return null;
  const out: RepoListing[] = [];
  for (const it of items) {
    const rec = it as Record<string, unknown> | null;
    const path = rec?.[pathField];
    if (typeof path !== "string" || !path) continue;
    out.push({ path, name: typeof rec!.name === "string" ? rec!.name : path.slice(path.lastIndexOf("/") + 1) });
  }
  return out;
}

async function ghGet(url: string, token: string): Promise<Response> {
  return fetch(url, { headers: GH_HEADERS(token), signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS) });
}

const GH_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

async function github(token: string, q?: string): Promise<RepoResult> {
  const recentUrl = "https://api.github.com/user/repos?sort=pushed&per_page=100";
  if (!q) {
    const res = await ghGet(recentUrl, token);
    const f = failure(res); if (f) return f;
    const repos = pick(await body(res), "full_name");
    if (!repos) return { ok: false, reason: "unavailable" };
    return { ok: true, repos, truncated: /rel="next"/.test(res.headers.get("link") ?? "") };
  }
  const slash = q.lastIndexOf("/");
  const owner = slash >= 0 ? q.slice(0, slash).trim() : "";
  // Only a real login may become a `user:` term; anything else is as good as no owner typed.
  const typedOwner = GH_OWNER.test(owner) ? owner : "";
  if (owner && !typedOwner && !q.slice(slash + 1).trim()) return { ok: true, repos: [], truncated: false };
  if (typedOwner) {
    // A typed owner/repo path: that owner is the only account searched, the name part is the term.
    const name = q.slice(slash + 1).trim();
    const typed = name ? `${name} in:name user:${typedOwner}` : `user:${typedOwner}`;
    return ghSearch(typed.slice(0, SEARCH_QUERY_MAX), token, false);
  }
  if (slash >= 0) q = q.slice(slash + 1).trim() || q;
  const [who, recent] = await Promise.all([ghGet("https://api.github.com/user", token), ghGet(recentUrl, token)]);
  const wf = failure(who); if (wf) return wf;
  const rf = failure(recent); if (rf) return rf;
  const login = (await body(who) as { login?: unknown } | undefined)?.login;
  const recentRepos = pick(await body(recent), "full_name");
  if (!recentRepos) return { ok: false, reason: "unavailable" };
  const counts = new Map<string, number>();
  for (const r of recentRepos) { const o = r.path.split("/")[0] ?? ""; counts.set(o, (counts.get(o) ?? 0) + 1); }
  const owners = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([o]) => o); // sort is stable: ties keep recency order
  const wanted = (typeof login === "string" && login ? [login] : []).concat(owners.filter((o) => !(typeof login === "string" && o.toLowerCase() === login.toLowerCase())));
  let query = `${q} in:name`;
  let left = false;
  for (const o of wanted) {
    const next = `${query} user:${o}`;
    if (next.length > SEARCH_QUERY_MAX) { left = true; break; }
    query = next;
  }
  return ghSearch(query, token, left);
}

async function ghSearch(query: string, token: string, left: boolean): Promise<RepoResult> {
  const res = await ghGet(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=50`, token);
  const sf = failure(res); if (sf) return sf;
  const data = await body(res) as { items?: unknown; total_count?: unknown; incomplete_results?: unknown } | undefined;
  const repos = pick(data?.items, "full_name");
  if (!repos) return { ok: false, reason: "unavailable" };
  const more = data?.incomplete_results === true || (typeof data?.total_count === "number" && data.total_count > repos.length);
  return { ok: true, repos, truncated: left || more };
}

async function gitlab(token: string, host?: string, q?: string): Promise<RepoResult> {
  // A typed path: GitLab's search matches a project's own name, so search the last segment and
  // filter by the whole path.
  let term = q;
  if (q && q.includes("/")) {
    const parts = q.split("/");
    term = parts.pop() || parts.pop() || "";
  }
  const url = `https://${host || "gitlab.com"}/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100${term ? `&search=${encodeURIComponent(term)}` : ""}`;
  const res = await fetch(url, { headers: { "PRIVATE-TOKEN": token }, redirect: "manual", signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS) });
  const f = failure(res); if (f) return f;
  let repos = pick(await body(res), "path_with_namespace");
  if (!repos) return { ok: false, reason: "unavailable" };
  if (q && q.includes("/")) { const whole = q.toLowerCase(); repos = repos.filter((r) => r.path.toLowerCase().includes(whole)); }
  return { ok: true, repos, truncated: !!res.headers.get("x-next-page") };
}
