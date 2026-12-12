import type { Env, ProjectConfig, Meta, TagDef } from "./types";
import { buildRedactedContent } from "./format";
import { getLinearCredential, type RefreshOutcome } from "./linear-oauth";
import { refusesToken } from "./linear-refusal";
import { resolveDestination } from "./destinations/resolve";
import { MaybeFiledError, PermanentError, statusIsPermanent } from "./destinations/outcome";
import { selectedTags } from "./destinations/labels";
import { API_TIMEOUT_MS, UPLOAD_TIMEOUT_MS } from "./timeouts";
import type { TenantId } from "./storage/types";

const LINEAR_URL = "https://api.linear.app/graphql";

interface UploadFile { uploadUrl: string; assetUrl: string; contentType: string; headers: { key: string; value: string }[] }

// A transport-level failure (fetch threw, or a non-2xx HTTP status): transient, and the
// request may have committed server-side — so the issueCreate retry must NOT treat it as a
// label problem. A GraphQL `errors` response (res.ok) is an application error (e.g. a bad
// label id) and is a plain Error.
class LinearTransientError extends Error {
  /** The HTTP status, when there was one. Absent means the request never got an answer at all. */
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
  /**
   * Whether the request may have been acted on before it failed. No answer at all, or a
   * 5xx, could each have happened after the mutation committed. A 4xx is a refusal: nothing exists.
   */
  get mayHaveCommitted(): boolean {
    return this.status === undefined || this.status >= 500;
  }
}

/**
 * The authorization one filing uses. For a sign-in, `renew` is spent on the first refusal
 * (see graphql below), so a filing makes at most one forced refresh; once a renewal fails, `failed`
 * is what every later call throws, without calling Linear with a token it has refused.
 */
interface Credential { authorization: string; renew?: () => Promise<RefreshOutcome>; failed?: Error; fail: (reason: "reconnect" | "unavailable" | "missing") => Error }

const RECONNECT = "Linear access for this connection was removed. Reconnect it.";

async function graphql<T>(cred: Credential, query: string, variables: unknown): Promise<T> {
  if (cred.failed) throw cred.failed;
  let res: Response;
  try {
    res = await fetch(LINEAR_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": cred.authorization },
      body: JSON.stringify({ query, variables }),
      // The catch below already turns any fetch throw into a LinearTransientError, so an
      // abort arrives classified as retryable without further work -- which is the behavior we
      // want: a slow network must not cost the reporter their write-up.
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (e) {
    throw new LinearTransientError(`Linear request failed: ${String(e)}`);
  }
  const json = (await res.json().catch(() => ({}))) as { data?: T; errors?: { message: string; extensions?: { code?: string } }[] };
  // A sign-in refused although its record gives it time left was revoked in Linear (or
  // retired early): refresh it once, forced, and try this request once more. A refusal is not a
  // commit, so the retry cannot file twice. A pasted key has no `renew` and fails below.
  if (cred.renew && refusesToken(res.status, json)) {
    const renew = cred.renew;
    cred.renew = undefined;
    const out = await renew();
    if (!out.ok) throw (cred.failed = cred.fail(out.reason));
    cred.authorization = out.authorization;
    return graphql<T>(cred, query, variables);
  }
  // A 4xx from Linear is a refusal: a revoked token, a bad team id, a payload it will never
  // accept. Retrying it cannot work, so it is not a LinearTransientError. 429 stays transient -- it
  // means later, not never.
  if (!res.ok && statusIsPermanent(res.status)) throw new PermanentError(`Linear HTTP ${res.status}`);
  if (!res.ok) throw new LinearTransientError(`Linear HTTP ${res.status}`, res.status);
  if (json.errors?.length) {
    // The CODES, not the messages. A GraphQL error message is free text that can quote the
    // input back -- and the input here is what a visitor wrote -- while `extensions.code` is a fixed
    // vocabulary from the API. The code is also the part that actually diagnoses: a stale label id
    // is what the retry below exists for, and that arrives as a code.
    const codes = json.errors.map((e) => e.extensions?.code).filter(Boolean);
    throw new Error(codes.length
      ? `Linear rejected the request: ${[...new Set(codes)].join(", ")}`
      : `Linear rejected the request with ${json.errors.length} error(s) and no error code`);
  }
  if (!json.data) throw new Error("Linear returned no data");
  return json.data;
}

async function requestUpload(token: Credential, blob: Blob): Promise<UploadFile | null> {
  const query = `mutation FileUpload($contentType: String!, $filename: String!, $size: Int!) {
    fileUpload(contentType: $contentType, filename: $filename, size: $size) {
      success uploadFile { uploadUrl assetUrl contentType headers { key value } }
    }
  }`;
  const data = await graphql<{ fileUpload: { success: boolean; uploadFile: UploadFile | null } }>(
    token, query, { contentType: "image/jpeg", filename: "screenshot.jpg", size: blob.size },
  );
  return data.fileUpload.success ? data.fileUpload.uploadFile : null;
}

async function putBinary(upload: UploadFile, blob: Blob): Promise<void> {
  const headers: Record<string, string> = {
    "Content-Type": upload.contentType || "image/jpeg",
    "Cache-Control": "public, max-age=31536000",
  };
  for (const h of upload.headers) headers[h.key] = h.value;
  // Longer than an API call: this is up to 5 MB leaving our Worker.
  const res = await fetch(upload.uploadUrl, { method: "PUT", headers, body: blob, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Upload PUT failed: ${res.status}`);
}

const LABEL_CACHE_TTL = 300; // seconds

interface TeamLabelsPage {
  team: { labels: { nodes: { id: string; name: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string } } };
}

/**
 * 20 pages at 250 labels each is 5,000 labels, which no real team has and every real team is far
 * under. The cap is not a performance choice, it is a termination guarantee.
 *
 * Without it the loop below trusts `hasNextPage` completely, and anything that answers it `true`
 * forever -- an upstream bug, a paginator that loses its cursor, a hostile response -- never
 * terminates. On Workers the subrequest ceiling eventually throws and the caller's catch degrades
 * to an untagged issue; on the NODE self-host there is no ceiling, so the submit path spins while
 * a reporter waits and the map grows with every page.
 */
const MAX_LABEL_PAGES = 20;

// Pages through the team's labels (250/page) so teams with more than one page of
// labels still yield a complete name→id map — otherwise a tag whose existing label
// sits beyond the first page would miss the lookup and attempt a duplicate create.
async function fetchTeamLabelMap(token: Credential, teamId: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  let after: string | null = null;
  let pages = 0;
  do {
    const data: TeamLabelsPage = await graphql<TeamLabelsPage>(
      token,
      `query TeamLabels($id: String!, $after: String) { team(id: $id) { labels(first: 250, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } } }`,
      { id: teamId, after },
    );
    for (const n of data.team.labels.nodes) map.set(n.name.toLowerCase(), n.id);
    const pi = data.team.labels.pageInfo;
    after = pi?.hasNextPage ? pi.endCursor : null;
    // THROWS rather than returning the pages it has, deliberately. A partial map misses a label
    // that does exist and the caller then CREATES a duplicate in the operator's tracker -- a write
    // we should not make on the strength of a paginator that is misbehaving. resolveLinearLabelIds
    // wraps this, so throwing costs the tagging on one submission and nothing else; the issue is
    // still filed. Writing nothing wrong beats writing something wrong.
    if (after && ++pages >= MAX_LABEL_PAGES) {
      throw new Error(`Linear returned more than ${MAX_LABEL_PAGES} pages of labels for team ${teamId}; not paging further`);
    }
  } while (after);
  return map;
}

// Resolve tag defs to Linear label ids: prefer a cached per-team name→id map (env.CONFIG
// KV, TTL LABEL_CACHE_TTL); query live only on a cache miss or an unseen tag name; create
// any still-missing label (with the tag color) and refresh the cache. Best-effort — a
// create failure (thrown or success:false) is logged and skipped so the issue is still
// created, and the whole resolution (cache read, live fetch, create loop) is wrapped so a
// Linear API blip never fails the issue submission itself, only the tagging. Node
// self-host (no env.CONFIG) queries live every submit.
async function resolveLinearLabelIds(env: Env, token: Credential, teamId: string, tags: TagDef[]): Promise<string[]> {
  if (!tags.length) return [];
  // Keyed by Linear team id alone, deliberately bypassing the tenant-scoped ConfigStore:
  // Linear team ids are globally unique and the labels belong to the Linear team, not to
  // our tenant.
  const cacheKey = `linear-labels:${teamId}`;
  const ids: string[] = [];
  try {
    let byName: Map<string, string> | null = null;
    if (env.CONFIG) {
      const cached = await env.CONFIG.get(cacheKey);
      if (cached) { try { byName = new Map(Object.entries(JSON.parse(cached) as Record<string, string>)); } catch { byName = null; } }
    }
    if (!byName || tags.some((t) => !byName!.has(t.name.toLowerCase()))) {
      byName = await fetchTeamLabelMap(token, teamId);
      if (env.CONFIG) await env.CONFIG.put(cacheKey, JSON.stringify(Object.fromEntries(byName)), { expirationTtl: LABEL_CACHE_TTL });
    }
    let mutated = false;
    for (const tag of tags) {
      const found = byName.get(tag.name.toLowerCase());
      if (found) { ids.push(found); continue; }
      try {
        const created = await graphql<{ issueLabelCreate: { success: boolean; issueLabel: { id: string } } }>(
          token,
          `mutation LabelCreate($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id } } }`,
          { input: { teamId, name: tag.name, ...(tag.color ? { color: tag.color } : {}) } },
        );
        if (created.issueLabelCreate.success) { byName.set(tag.name.toLowerCase(), created.issueLabelCreate.issueLabel.id); ids.push(created.issueLabelCreate.issueLabel.id); mutated = true; }
        else console.error("linear label create failed", tag.name);
      } catch (e) { console.error("linear label create failed", tag.name, e); }
    }
    if (mutated && env.CONFIG) await env.CONFIG.put(cacheKey, JSON.stringify(Object.fromEntries(byName)), { expirationTtl: LABEL_CACHE_TTL });
  } catch (e) {
    console.error("linear label resolution failed", teamId, e);
  }
  return ids;
}

async function createIssueInput(token: Credential, input: Record<string, unknown>): Promise<string> {
  const query = `mutation IssueCreate($input: IssueCreateInput!) {
    issueCreate(input: $input) { success issue { id identifier url } }
  }`;
  const data = await graphql<{ issueCreate: { success: boolean; issue: { url: string } } }>(token, query, { input });
  if (!data.issueCreate.success) throw new Error("issueCreate returned success=false");
  return data.issueCreate.issue.url;
}

export async function submitToLinear(
  env: Env, project: ProjectConfig, meta: Meta, screenshot: Blob | null, ua: string | null, tenantId: TenantId,
): Promise<string> {
  const dest = resolveDestination(project);
  if (dest.kind !== "linear") throw new Error("linear destination expected");
  const fail = (reason: "reconnect" | "unavailable" | "missing"): Error => {
    if (reason === "reconnect") return new PermanentError(RECONNECT);
    if (reason === "unavailable") return new Error("Linear sign-in is temporarily unavailable");
    return new PermanentError(dest.connection ? "the connection this project uses was removed" : "no Linear key is connected");
  };
  const auth = await getLinearCredential(env, dest.connection, tenantId);
  if (!auth.ok) throw fail(auth.reason);
  const token: Credential = { authorization: auth.authorization, ...(auth.renew ? { renew: auth.renew } : {}), fail };
  let assetUrl: string | null = null;
  let uploadFailed = false;
  if (screenshot) {
    try {
      const upload = await requestUpload(token, screenshot);
      if (!upload) throw new Error("fileUpload returned no uploadFile");
      await putBinary(upload, screenshot);
      assetUrl = upload.assetUrl;
    } catch (e) {
      console.error("screenshot upload failed", e);
      uploadFailed = true;
    }
  }
  const { title, description } = buildRedactedContent(project, meta, assetUrl, uploadFailed, ua);
  const input: Record<string, unknown> = { teamId: dest.teamId, title, description };
  if (dest.projectId) input.projectId = dest.projectId;
  const tagLabelIds = await resolveLinearLabelIds(env, token, dest.teamId, selectedTags(project.tags, meta.tags));
  const labelIds = [...new Set([...(dest.labelIds ?? []), ...tagLabelIds])];
  if (labelIds.length) input.labelIds = labelIds;
  try {
    return await createIssueInput(token, input);
  } catch (e) {
    // A transient error here means the mutation was sent and no answer came back, so the
    // issue may well exist -- the same reasoning the label retry below already depends on. Only a
    // transport failure or a 5xx qualifies: a 4xx is Linear refusing the request, and telling a
    // reporter their rejected report might have been filed would be its own small lie.
    //
    // Translated here, so the ingress can tell the reporter, rather than around the label
    // resolution above, which runs before anything is filed, so a transient failure there is an
    // ordinary failure.
    if (e instanceof LinearTransientError && e.mayHaveCommitted) {
      throw new MaybeFiledError(`Linear did not answer, so the report may or may not have been filed: ${e.message}`, { cause: e });
    }
    // A label id can go stale — e.g. an auto-created label deleted within the cache TTL —
    // which fails the entire issueCreate with an application error. Retry once without labels
    // so a tagging hiccup never loses feedback, and drop the possibly-stale cache. But a
    // TRANSIENT transport error is NOT retried: the issue may already be committed, and a
    // retry would file a duplicate.
    // Nor is a sign-in whose renewal failed: the labels were never the problem.
    if (!input.labelIds || e instanceof LinearTransientError || e === token.failed) throw e;
    console.error("issueCreate failed on a label; retrying without labels", e);
    const retry = { ...input };
    delete retry.labelIds;
    if (env.CONFIG) { try { await env.CONFIG.delete(`linear-labels:${dest.teamId}`); } catch { /* best-effort */ } }
    try {
      return await createIssueInput(token, retry);
    } catch (again) {
      if (again instanceof LinearTransientError && again.mayHaveCommitted) {
        throw new MaybeFiledError(`Linear did not answer, so the report may or may not have been filed: ${again.message}`, { cause: again });
      }
      throw again;
    }
  }
}
