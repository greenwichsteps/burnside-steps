import type { DestinationConfig } from "../types";
import type { SubmitInput } from "./index";
import { buildRedactedContent } from "../format";
import { getConnectionToken } from "../config-store";
import { mergeLabels, selectedTags } from "./labels";
import { ensureTagLabels, type ColoredTag, type LabelOutcome } from "./label-colors";
import { API_TIMEOUT_MS, INTERACTIVE_TIMEOUT_MS, UPLOAD_TIMEOUT_MS } from "../timeouts";
import { MaybeFiledError, sendOnce, PermanentError, createFailure } from "./outcome";

type GitlabDest = Extract<DestinationConfig, { kind: "gitlab" }>;

/**
 * The GitLab host is interpolated straight into the API base URL and fetched with PRIVATE-TOKEN
 * attached, so a tenant-controlled value is an SSRF sink. It is checked against an allowlist,
 * because a denylist over NAMES cannot work:
 *
 * A check on the name resolves nothing, so `gitlab.corp.internal` would pass, and so would any
 * public hostname whose A record points somewhere private -- which is free to arrange on a domain
 * the attacker owns, and looks entirely ordinary as a string. There is no pattern that separates
 * "a GitLab this operator runs" from "a name pointed at 169.254.169.254"; only a list does.
 *
 * The shape and literal-IP checks also apply, BEHIND the allowlist: an operator who allow-lists an
 * address should still not be able to point us at loopback or a metadata service, and the entry
 * has to be a bare host so it cannot smuggle a scheme, path or credentials into the base URL.
 */
export function isAllowedGitlabHost(host: string, allowed: string | undefined): boolean {
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return false;
  const hostname = host.split(":")[0]!.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return false;
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ip) {
    const a = Number(ip[1]), b = Number(ip[2]);
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return false;
  }
  // Exact match on the hostname, never a suffix: `evil-gitlab.com` and `gitlab.com.attacker.example`
  // both end or begin with an allow-listed string and are neither of them the allow-listed host.
  const list = ["gitlab.com", ...(allowed ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)];
  return list.includes(hostname);
}

export async function submitToGitlab(input: SubmitInput, dest: GitlabDest): Promise<string> {
  // Defense-in-depth: reject a host that is not allow-listed even if a stored config names one.
  if (dest.host && !isAllowedGitlabHost(dest.host, input.env.GITLAB_ALLOWED_HOSTS)) {
    throw new PermanentError("GitLab host is not allow-listed; set GITLAB_ALLOWED_HOSTS to permit it");
  }
  const token = dest.token || (await getConnectionToken(input.env, "gitlab", dest.connection, input.tenantId));
  if (!token) throw new PermanentError(dest.connection ? "the connection this project uses was removed" : "no GitLab key is connected");
  const base = `https://${dest.host || "gitlab.com"}/api/v4/projects/${encodeURIComponent(dest.projectId)}`;
  const auth = { "PRIVATE-TOKEN": token };

  // Started now so it runs alongside the upload, and awaited before the issue names the
  // labels: GitLab would otherwise create a missing one in its default color.
  const tags = selectedTags(input.project.tags, input.meta.tags);
  const labelsReady = ensureTagLabels(input.env, `gitlab-labels:${(dest.host || "gitlab.com").toLowerCase()}/${dest.projectId}`, tags,
    (tag) => createGitlabLabel(base, auth, tag));

  let assetUrl: string | null = null;
  let uploadFailed = false;
  if (input.screenshot) {
    try {
      const form = new FormData();
      form.set("file", input.screenshot, "screenshot.jpg");
      // `redirect: "manual"` because an allowlist is a statement about where the FIRST
      // request goes: following a 302 hands this PRIVATE-TOKEN and the screenshot to a host
      // nobody allow-listed. A 3xx is not ok, so it lands in the failure branch by itself.
      const up = await fetch(`${base}/uploads`, { method: "POST", headers: auth, body: form, redirect: "manual", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
      if (up.ok) assetUrl = ((await up.json()) as { url?: string }).url ?? null;
      else uploadFailed = true;
    } catch (e) { console.error("gitlab upload failed", e); uploadFailed = true; }
  }
  const { title, description } = buildRedactedContent(input.project, input.meta, assetUrl, uploadFailed, input.ua);

  const payload: Record<string, unknown> = { title, description };
  const labels = mergeLabels(dest.labels, tags.map((t) => t.name));
  if (labels.length) payload.labels = labels.join(",");
  if (dest.assignees?.length) payload.assignee_ids = dest.assignees.map((a) => Number(a)).filter((n) => !Number.isNaN(n));
  await labelsReady;

  // Past this point the request has left, so every remaining failure is ambiguous: the
  // tracker may have created the issue and only the answer went missing. Reported as such rather
  // than as one flat "upstream failure", so the reporter is not invited to file it twice.
  const res = await sendOnce(() => fetch(`${base}/issues`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(payload), redirect: "manual", signal: AbortSignal.timeout(API_TIMEOUT_MS) }), "GitLab");
  // A 3xx is !ok, so this already refuses to follow one. Named explicitly because "the redirect
  // was not followed" and "GitLab said no" are the same branch and should not be confused later.
  // The status, never the body. A tracker's error body is free text we do not control:
  // GitLab echoes what the visitor wrote, and this error is logged. What is lost is the upstream's
  // own explanation, which is a real cost to debugging; what is gained is that nothing downstream
  // has to sanitize a string we built out of somebody else's input.
  if (!res.ok) throw createFailure("GitLab", res);
  let data: { web_url?: string };
  try { data = (await res.json()) as { web_url?: string }; }
  catch (cause) { throw new MaybeFiledError("GitLab accepted the issue but its response could not be read", { cause }); }
  if (!data.web_url) throw new MaybeFiledError("GitLab accepted the issue but returned no web_url");
  return data.web_url;
}

/**
 * Creates one tag label in the tag's color. GitLab answers 409 for a name the project has, and
 * that label is left as the project has it. `redirect: "manual"` for the same reason as every call
 * carrying the PRIVATE-TOKEN; the short timeout because a reporter is waiting.
 */
async function createGitlabLabel(base: string, auth: Record<string, string>, tag: ColoredTag): Promise<LabelOutcome> {
  const res = await fetch(`${base}/labels`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ name: tag.name, color: tag.color }),
    redirect: "manual",
    signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS),
  });
  if (res.status === 201) return "created";
  if (res.status === 409) return "exists";
  // The status, never the body, as for the issue itself.
  console.error("gitlab label create refused", res.status);
  return "failed";
}
