import type { DestinationConfig } from "../types";
import type { SubmitInput } from "./index";
import { buildRedactedContent } from "../format";
import { storeScreenshot, type StoredScreenshot } from "./screenshot";
import { getBlobStore } from "../storage";
import { MaybeFiledError, sendOnce, PermanentError, createFailure, GATEWAY_STATUSES } from "./outcome";
import { getConnectionToken } from "../config-store";
import { mergeLabels, selectedTags } from "./labels";
import { ensureTagLabels, type ColoredTag, type LabelOutcome } from "./label-colors";
import { API_TIMEOUT_MS, INTERACTIVE_TIMEOUT_MS } from "../timeouts";

/** GitHub's limit on an issue body, in characters. */
const GITHUB_BODY_MAX = 65_536;

type GithubDest = Extract<DestinationConfig, { kind: "github" }>;

export async function submitToGithub(input: SubmitInput, dest: GithubDest): Promise<string> {
  const token = dest.token || (await getConnectionToken(input.env, "github", dest.connection, input.tenantId));
  if (!token) throw new PermanentError(dest.connection ? "the connection this project uses was removed" : "no GitHub key is connected");

  // Started now so it runs alongside the screenshot upload, and awaited before the issue
  // names the labels: GitHub would otherwise create a missing one in its default gray.
  const tags = selectedTags(input.project.tags, input.meta.tags);
  const labelsReady = ensureTagLabels(input.env, `github-labels:${dest.owner.toLowerCase()}/${dest.repo.toLowerCase()}`, tags,
    (tag) => createGithubLabel(token, dest, tag));

  let stored: StoredScreenshot | null = null;
  let uploadFailed = false;
  if (input.screenshot) {
    // What this object is for, recorded with it. The submission id names the report, so a
    // support request quoting one report can reach exactly one object.
    try {
      stored = await storeScreenshot(input.env, input.screenshot, input.relayOrigin, input.tenantId, {
        projectId: input.meta.projectId,
        submittedAt: Date.now(),
        ...(input.meta.submissionId ? { submissionId: input.meta.submissionId } : {}),
      });
    }
    catch (e) { console.error("screenshot store failed", e); uploadFailed = true; }
  }
  const assetUrl = stored?.url ?? null;
  // GitHub refuses an issue body over 65,536 characters with a 422, which reads as a
  // permanent refusal. Escaping can grow visitor text up to fivefold ("&" becomes "&amp;"), so a
  // report inside every relay cap could cross it. The console is what grows: its oldest half is
  // dropped until the body fits, and only if that isn't enough is the body cut.
  let meta = input.meta;
  let { title, description } = buildRedactedContent(input.project, meta, assetUrl, uploadFailed, input.ua);
  while (description.length > GITHUB_BODY_MAX && meta.consoleLog.length) {
    meta = { ...meta, consoleLog: meta.consoleLog.slice(Math.ceil(meta.consoleLog.length / 2)) };
    ({ title, description } = buildRedactedContent(input.project, meta, assetUrl, uploadFailed, input.ua));
  }
  if (description.length > GITHUB_BODY_MAX) description = `${description.slice(0, GITHUB_BODY_MAX - 80)}\n\n_Cut short: the report was longer than GitHub allows._`;

  const payload: Record<string, unknown> = { title, body: description };
  const labels = mergeLabels(dest.labels, tags.map((t) => t.name));
  if (labels.length) payload.labels = labels;
  if (dest.assignees?.length) payload.assignees = dest.assignees;
  await labelsReady;

  // Encoded as well as validated at the point of storage (relay/src/admin-api.ts): a stored config
  // is not re-validated on read, and this is the call that carries the PAT.
  // Past this point the request has left, so every remaining failure is ambiguous: the
  // tracker may have created the issue and only the answer went missing. Reported as such rather
  // than as one flat "upstream failure", so the reporter is not invited to file it twice.
  const res = await sendOnce(() => fetch(`https://api.github.com/repos/${encodeURIComponent(dest.owner)}/${encodeURIComponent(dest.repo)}/issues`, {
    method: "POST",
    headers: githubHeaders(token),
    body: JSON.stringify(payload),
    // Without it, a stalled api.github.com would outlive the widget's own 30s abort, and the
    // reporter would be told "Timed out" about an issue that may well have been created.
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  }), "GitHub");
  if (!res.ok) {
    // The blob is written before the issue exists, so a refusal leaves an object nothing
    // references, taking up screenshot storage until a retention sweep or the operator removes it.
    //
    // ONLY on an explicit refusal, which is narrower than "any failure" on purpose. A thrown fetch
    // is a timeout or a dropped connection and GitHub may well have created the issue -- the
    // timeout comment above says exactly that -- and a 2xx with an unreadable body certainly did.
    // In both of those the issue's body already links this object, so reclaiming it would break the
    // image in a real issue to save a few hundred kilobytes. A non-2xx is the one case where we
    // know nothing was created.
    // Not on a gateway error, which can come after the issue was created (createFailure).
    if (!GATEWAY_STATUSES.has(res.status)) await reclaim(input, stored);
    // The status, never the body. A tracker's error body is free text we do not control:
    // GitLab echoes what the visitor wrote, and this error is logged. What is lost is the upstream's
    // own explanation, which is a real cost to debugging; what is gained is that nothing downstream
    // has to sanitize a string we built out of somebody else's input.
    //
    // A 4xx here is a refusal the operator has to fix -- a revoked token, a repo that is
    // gone, a field the API will never accept -- so the reporter must not be told to try again.
    throw createFailure("GitHub", res);
  }
  // A 2xx means the issue exists, whatever came back in the body. Both of these are "filed, but we
  // cannot tell you where", which is not the same as "not filed".
  let data: { html_url?: string };
  try { data = (await res.json()) as { html_url?: string }; }
  catch (cause) { throw new MaybeFiledError("GitHub accepted the issue but its response could not be read", { cause }); }
  if (!data.html_url) throw new MaybeFiledError("GitHub accepted the issue but returned no html_url");
  return data.html_url;
}

const githubHeaders = (token: string): Record<string, string> => ({
  "Authorization": `Bearer ${token}`,
  "Accept": "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "Content-Type": "application/json",
  "User-Agent": "burnside-steps",
});

/**
 * Creates one tag label in the tag's color. GitHub answers 422 "already_exists" for a
 * name it has, matched without regard to case, and that label is left as the repository has it.
 * The short timeout is because a reporter is waiting and the label is only its color.
 */
async function createGithubLabel(token: string, dest: GithubDest, tag: ColoredTag): Promise<LabelOutcome> {
  const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(dest.owner)}/${encodeURIComponent(dest.repo)}/labels`, {
    method: "POST",
    headers: githubHeaders(token),
    body: JSON.stringify({ name: tag.name, color: tag.color.slice(1).toLowerCase() }),
    signal: AbortSignal.timeout(INTERACTIVE_TIMEOUT_MS),
  });
  if (res.status === 201) return "created";
  if (res.status === 422) {
    const body = (await res.json().catch(() => null)) as { errors?: { code?: unknown }[] } | null;
    if (body?.errors?.some((e) => e.code === "already_exists")) return "exists";
  }
  // The status, never the body, as for the issue itself.
  console.error("github label create refused", res.status);
  return "failed";
}

/** Best-effort: a failed reclaim must not replace the caller's real error with a storage one. */
async function reclaim(input: SubmitInput, stored: StoredScreenshot | null): Promise<void> {
  if (!stored) return;
  try { await getBlobStore(input.env, input.tenantId)?.delete(stored.handle); }
  catch (e) { console.error("could not reclaim an unreferenced screenshot", { handle: stored.handle, err: e }); }
}
