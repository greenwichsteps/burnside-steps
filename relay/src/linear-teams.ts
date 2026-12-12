import { INTERACTIVE_TIMEOUT_MS } from "./timeouts";
import { refusesToken } from "./linear-refusal";

export interface LinearTeamListing { id: string; name: string; key: string; projects: { id: string; name: string }[] }

// Complexity is bounded at 50 teams x 50 projects. Linear leaves archived projects out by default.
const QUERY = "query Teams { teams(first: 50) { pageInfo { hasNextPage } nodes { id name key projects(first: 50) { pageInfo { hasNextPage } nodes { id name } } } } }";

type Page<T> = { pageInfo?: { hasNextPage?: boolean }; nodes?: T[] };
type Body = { data?: { teams?: Page<{ id: string; name: string; key: string; projects?: Page<{ id: string; name: string }> }> }; errors?: { extensions?: { code?: string } }[] };

// Never log the token, the response body or a GraphQL message.
// Every refusal is `auth`; `tokenRefused` says it was the token's own
// (filing's rule, refusesToken), the only refusal the teams route renews a sign-in for.
export async function fetchLinearTeams(token: string): Promise<{ ok: true; teams: LinearTeamListing[]; truncated: boolean } | { ok: false; reason: "auth"; tokenRefused?: true } | { ok: false; reason: "network" | "unavailable" }> {
  let res: Response;
  try {
    res = await fetch("https://api.linear.app/graphql", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": token }, body: JSON.stringify({ query: QUERY }), signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS) });
  } catch { return { ok: false, reason: "network" }; }
  let body: Body | null = null;
  try { body = (await res.json()) as Body; } catch { /* handled below by status and shape */ }
  const errors = Array.isArray(body?.errors) ? body!.errors! : [];
  if (refusesToken(res.status, body)) return { ok: false, reason: "auth", tokenRefused: true };
  if (res.status === 403) return { ok: false, reason: "auth" };
  const nodes = body?.data?.teams?.nodes;
  if (!res.ok || errors.length > 0 || !Array.isArray(nodes)) return { ok: false, reason: "unavailable" };
  let truncated = body!.data!.teams!.pageInfo?.hasNextPage === true;
  const named = (n: unknown): n is { id: string; name: string } => !!n && typeof n === "object" && typeof (n as { id?: unknown }).id === "string" && typeof (n as { name?: unknown }).name === "string";
  const teams = nodes.filter(named).map((t) => {
    if (t.projects?.pageInfo?.hasNextPage === true) truncated = true;
    const projects = (Array.isArray(t.projects?.nodes) ? t.projects!.nodes! : []).filter(named).map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
    return { id: t.id, name: t.name, key: typeof t.key === "string" ? t.key : "", projects };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, teams, truncated };
}
