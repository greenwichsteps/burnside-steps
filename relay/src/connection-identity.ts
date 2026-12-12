import type { ConnectionKind } from "./config-store";
import { INTERACTIVE_TIMEOUT_MS } from "./timeouts";
import { refusesToken } from "./linear-refusal";

/**
 * `tokenRefused`: Linear refused the token itself, by filing's rule (refusesToken). Every other
 * `auth`, a 403 among them, is a refusal a new token would not change, so the Check route renews a
 * sign-in only on this one.
 */
export type Identity = { ok: true; name?: string; viewer?: string; userId?: string; orgId?: string } | { ok: false; reason: "auth"; tokenRefused?: true } | { ok: false; reason: "network" };

/**
 * Who a key belongs to, so a new connection can be named from it: Linear, the workspace
 * (`name`) and the person who owns the key (`viewer`); GitHub, the login; GitLab, the username.
 * The one lookup for each tracker: the Linear test route uses it too.
 *
 * For Linear it also answers the person's and the workspace's ids (`userId`, `orgId`):
 * finishing a sign-in matches an existing one on those, never on names, which repeat and change.
 *
 * Never log the token, the body or an upstream message. `auth` means the tracker refused
 * the key; anything else (a 429, a 5xx, a timeout, a body we cannot read) is `network`, a lookup
 * that says nothing about the key.
 *
 * `host` is GitLab's, already allow-listed by the caller: the key is sent to it.
 */
export async function identify(kind: ConnectionKind, token: string, host?: string): Promise<Identity> {
  try {
    if (kind === "linear") return await linear(token);
    if (kind === "github") {
      const res = await fetch("https://api.github.com/user", { headers: { "Authorization": `Bearer ${token}`, "Accept": "application/vnd.github+json", "User-Agent": "burnside-steps" }, signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS) });
      return await plain(res, "login");
    }
    const res = await fetch(`https://${host || "gitlab.com"}/api/v4/user`, { headers: { "PRIVATE-TOKEN": token }, redirect: "manual", signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS) });
    return await plain(res, "username");
  } catch { return { ok: false, reason: "network" }; }
}

async function plain(res: Response, field: "login" | "username"): Promise<Identity> {
  if (res.status === 401) return { ok: false, reason: "auth" };
  if (!res.ok) return { ok: false, reason: "network" };
  let data: Record<string, unknown>;
  try { data = (await res.json()) as Record<string, unknown>; } catch { return { ok: false, reason: "network" }; }
  const name = data?.[field];
  return typeof name === "string" && name ? { ok: true, name } : { ok: true };
}

async function linear(token: string): Promise<Identity> {
  const res = await fetch("https://api.linear.app/graphql", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": token }, body: JSON.stringify({ query: "{ viewer { id name } organization { id name } }" }), signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS) }); // an operator is watching a form
  let data: { data?: { viewer?: { id?: string; name?: string }; organization?: { id?: string; name?: string } }; errors?: { message?: string; extensions?: { code?: string } }[] } = {};
  let parsed = true;
  try { data = await res.json(); } catch { parsed = false; }
  const errors = Array.isArray(data.errors) ? data.errors : [];
  // Only a refused key is "auth". A 429 or 5xx says nothing about the key.
  if (refusesToken(res.status, data)) return { ok: false, reason: "auth", tokenRefused: true };
  if (res.status === 401 || res.status === 403 || errors.some((e) => e?.extensions?.code === "AUTHENTICATION_ERROR" || /authentication/i.test(String(e?.message ?? "")))) return { ok: false, reason: "auth" };
  if (!res.ok || !parsed) return { ok: false, reason: "network" }; // no verdict on the key
  // A viewer means the key works. An error beside it (say, on `organization`) only costs the name.
  if (!data.data?.viewer) return { ok: false, reason: "auth" };
  const organization = errors.length > 0 ? undefined : data.data.organization;
  const org = organization?.name;
  const orgId = organization?.id;
  const viewer = data.data.viewer.name;
  const userId = data.data.viewer.id;
  return {
    ok: true,
    ...(typeof org === "string" && org ? { name: org } : {}),
    ...(typeof viewer === "string" && viewer ? { viewer } : {}),
    ...(typeof userId === "string" && userId ? { userId } : {}),
    ...(typeof orgId === "string" && orgId ? { orgId } : {}),
  };
}

const TRACKER: Record<ConnectionKind, string> = { linear: "Linear", github: "GitHub", gitlab: "GitLab" };
/** The name a connection gets when the lookup gave none: the tracker and the key's last four. */
export const fallbackName = (kind: ConnectionKind, token: string) => `${TRACKER[kind]} ····${token.slice(-4)}`;
