import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { submitToLinear } from "../src/linear";
import { invalidateConfigCache } from "../src/config-store";
import { fakeKV } from "./helpers/fakeKV";
import { PermanentError } from "../src/destinations/outcome";
import type { Env, ProjectConfig, Meta } from "../src/types";

const env: Env = { LINEAR_TOKEN: "lin_test", PROJECT_MAP: {} };
const project: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"] };
const meta: Meta = {
  projectId: "demo", title: "bug", url: "https://x.com",
  viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0",
};
const ua = "Mozilla/5.0 (Macintosh) Chrome/126.0 Safari/537.36";

/** A GraphQL request as a stubbed fetch receives it. */
interface Gql { query: string; variables: { input: { labelIds?: string[] }; after?: string | null } }
const gql = (init?: RequestInit): Gql => JSON.parse(String(init?.body)) as Gql;

function graphqlResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { invalidateConfigCache(); fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("submitToLinear with screenshot", () => {
  it("runs fileUpload → PUT (echoing headers) → issueCreate, returns issue url", async () => {
    fetchMock
      .mockResolvedValueOnce(graphqlResponse({ data: { fileUpload: { success: true, uploadFile: {
        uploadUrl: "https://up.linear.app/put", assetUrl: "https://uploads.linear.app/a.jpg",
        contentType: "image/jpeg", headers: [{ key: "x-amz-meta", value: "v" }] } } } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 })) // PUT
      .mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
        id: "i1", identifier: "ENG-1", url: "https://linear.app/x/issue/ENG-1" } } } }));

    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });
    const url = await submitToLinear(env, project, meta, blob, ua, DEFAULT_TENANT);
    expect(url).toBe("https://linear.app/x/issue/ENG-1");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Auth header is bare key, no Bearer
    const firstInit = fetchMock.mock.calls[0]![1] as RequestInit;
    expect((firstInit.headers as Record<string, string>)["Authorization"]).toBe("lin_test");

    // PUT echoes the returned header + content-type
    const putInit = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(putInit.method).toBe("PUT");
    expect((putInit.headers as Record<string, string>)["x-amz-meta"]).toBe("v");
    expect((putInit.headers as Record<string, string>)["Content-Type"]).toBe("image/jpeg");

    // issueCreate description embeds the asset url
    const issueBody = JSON.parse((fetchMock.mock.calls[2]![1] as RequestInit).body as string);
    expect(issueBody.variables.input.teamId).toBe("team-uuid");
    expect(issueBody.variables.input.description).toContain("![screenshot](https://uploads.linear.app/a.jpg)");
  });
});

describe("submitToLinear without screenshot", () => {
  it("skips upload, creates issue noting unavailable", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
      id: "i1", identifier: "ENG-2", url: "https://linear.app/x/issue/ENG-2" } } } }));
    const url = await submitToLinear(env, project, meta, null, ua, DEFAULT_TENANT);
    expect(url).toBe("https://linear.app/x/issue/ENG-2");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.variables.input.description).toContain("_Screenshot unavailable._");
  });

  it("no key is permanent", async () => {
    invalidateConfigCache();
    const noToken = { LINEAR_TOKEN: "", PROJECT_MAP: {} } as Env;
    const err = await submitToLinear(noToken, project, meta, null, ua, DEFAULT_TENANT).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toBe("no Linear key is connected");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("connections", () => {
    const two = () => ({ LINEAR_TOKEN: "", PROJECT_MAP: {}, CONFIG: fakeKV({ "integration:linear": JSON.stringify({ token: "lin_one" }), "integration:linear:abcdefghij": JSON.stringify({ token: "lin_two" }) }) }) as unknown as Env;
    const okIssueResp = () => graphqlResponse({ data: { issueCreate: { success: true, issue: { id: "i1", identifier: "ENG-2", url: "https://linear.app/x/issue/ENG-2" } } } });
    it("files through the named connection", async () => {
      fetchMock.mockResolvedValueOnce(okIssueResp());
      const p: ProjectConfig = { ...project, destination: { kind: "linear", teamId: "team-uuid", connection: "abcdefghij" } };
      await submitToLinear(two(), p, meta, null, ua, DEFAULT_TENANT);
      expect(((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>)["Authorization"]).toBe("lin_two");
    });
    it("missing connection never falls back", async () => {
      const p: ProjectConfig = { ...project, destination: { kind: "linear", teamId: "team-uuid", connection: "zzzzzzzzzz" } };
      const err = await submitToLinear(two(), p, meta, null, ua, DEFAULT_TENANT).catch((e) => e);
      expect(err).toBeInstanceOf(PermanentError);
      expect(err.message).toBe("the connection this project uses was removed");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("redacts the access key from the console log before it reaches Linear", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
      id: "i1", identifier: "ENG-9", url: "https://linear.app/x/issue/ENG-9" } } } }));
    const keyed: ProjectConfig = { ...project, accessKey: "SECRETKEY0123456", keyParam: "burnside" };
    const withLog: Meta = { ...meta, consoleLog: [{ level: "log", ts: 1, text: "loading https://x.com/p?burnside=SECRETKEY0123456" }] };
    await submitToLinear(env, keyed, withLog, null, ua, DEFAULT_TENANT);
    const desc = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).variables.input.description;
    expect(desc).not.toContain("SECRETKEY0123456");
    expect(desc).toContain("[redacted]");
  });

  it("redacts the access key from the issue title before it reaches Linear", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
      id: "i1", identifier: "ENG-10", url: "https://linear.app/x/issue/ENG-10" } } } }));
    const keyed: ProjectConfig = { ...project, accessKey: "SECRETKEY0123456", keyParam: "burnside" };
    const titled: Meta = { ...meta, title: "checkout broken at https://x.com/p?burnside=SECRETKEY0123456" };
    await submitToLinear(env, keyed, titled, null, ua, DEFAULT_TENANT);
    const title = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).variables.input.title;
    expect(title).not.toContain("SECRETKEY0123456");
    expect(title).toContain("[redacted]");
  });
});

describe("submitToLinear upload failure", () => {
  it("degrades: still creates issue noting upload failed", async () => {
    fetchMock
      .mockResolvedValueOnce(graphqlResponse({ data: { fileUpload: { success: false, uploadFile: null } } }))
      .mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
        id: "i1", identifier: "ENG-3", url: "https://linear.app/x/issue/ENG-3" } } } }));
    const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    const url = await submitToLinear(env, project, meta, blob, ua, DEFAULT_TENANT);
    expect(url).toBe("https://linear.app/x/issue/ENG-3");
    const body = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    expect(body.variables.input.description).toContain("_Screenshot upload failed._");
  });
});

describe("submitToLinear issueCreate failure", () => {
  it("throws when issueCreate fails", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ errors: [{ message: "nope" }] }));
    await expect(submitToLinear(env, project, meta, null, ua, DEFAULT_TENANT)).rejects.toThrow();
  });
});

describe("submitToLinear base labelIds passthrough", () => {
  it("passes the destination's labelIds through to the issue input", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
      id: "i", identifier: "ENG-9", url: "https://linear.app/x/issue/ENG-9" } } } }));
    const proj: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"], labelIds: ["proj-lbl"] };
    await submitToLinear(env, proj, meta, null, ua, DEFAULT_TENANT);
    const input = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).variables.input;
    expect(input.labelIds).toEqual(["proj-lbl"]);
  });
  it("omits labelIds when there are no project labels", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
      id: "i", identifier: "ENG-10", url: "https://linear.app/x/issue/ENG-10" } } } }));
    await submitToLinear(env, project, meta, null, ua, DEFAULT_TENANT);
    const input = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).variables.input;
    expect(input.labelIds).toBeUndefined();
  });
});

describe("submitToLinear tag→label resolution", () => {
  it("resolves tags to existing Linear labels and auto-creates missing ones", async () => {
    const calls: Gql[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = gql(init);
      calls.push(body);
      if (body.query.includes("team(id")) {
        return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: "L_bug", name: "Bug" }] } } } }), { status: 200 });
      }
      if (body.query.includes("issueLabelCreate")) {
        return new Response(JSON.stringify({ data: { issueLabelCreate: { success: true, issueLabel: { id: "L_new" } } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/1" } } } }), { status: 200 });
    }));
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "bug", name: "Bug" }, { id: "chk", name: "Checkout", color: "#0af" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["bug", "chk"] };
    await submitToLinear({ LINEAR_TOKEN: "tok", PROJECT_MAP: {} }, project, meta, null, null, DEFAULT_TENANT);
    const created = calls.find((c) => c.query.includes("issueCreate"));
    expect(created!.variables.input.labelIds).toEqual(["L_bug", "L_new"]);
  });

  it("still creates the issue with the resolved existing ids when a label create fails, and logs it", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: Gql[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = gql(init);
      calls.push(body);
      if (body.query.includes("team(id")) {
        return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: "L_bug", name: "Bug" }] } } } }), { status: 200 });
      }
      if (body.query.includes("issueLabelCreate")) {
        return new Response(JSON.stringify({ data: { issueLabelCreate: { success: false, issueLabel: null } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/1" } } } }), { status: 200 });
    }));
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "bug", name: "Bug" }, { id: "chk", name: "Checkout" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["bug", "chk"] };
    const url = await submitToLinear({ LINEAR_TOKEN: "tok", PROJECT_MAP: {} }, project, meta, null, null, DEFAULT_TENANT);
    expect(url).toBe("https://linear.app/x/1");
    const created = calls.find((c) => c.query.includes("issueCreate"));
    expect(created!.variables.input.labelIds).toEqual(["L_bug"]);
    expect(errorSpy).toHaveBeenCalledWith("linear label create failed", "Checkout");
    errorSpy.mockRestore();
  });

  it("degrades to the base labelIds (no exception) when the live team labels query fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: Gql[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = gql(init);
      calls.push(body);
      if (body.query.includes("team(id")) throw new Error("network blip");
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/1" } } } }), { status: 200 });
    }));
    const project: ProjectConfig = { teamId: "T", origins: [], labelIds: ["proj-lbl"], tags: [{ id: "bug", name: "Bug" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["bug"] };
    const url = await submitToLinear({ LINEAR_TOKEN: "tok", PROJECT_MAP: {} }, project, meta, null, null, DEFAULT_TENANT);
    expect(url).toBe("https://linear.app/x/1");
    const created = calls.find((c) => c.query.includes("issueCreate"));
    expect(created!.variables.input.labelIds).toEqual(["proj-lbl"]);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("caches the team label map in env.CONFIG across submits", async () => {
    const CONFIG = fakeKV();
    let teamQueries = 0;
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      const body = gql(init);
      if (body.query.includes("team(id")) { teamQueries++; return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: "L_bug", name: "Bug" }] } } } }), { status: 200 }); }
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "u" } } } }), { status: 200 });
    }));
    const env = { LINEAR_TOKEN: "tok", PROJECT_MAP: {}, CONFIG } as unknown as Env;
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "bug", name: "Bug" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["bug"] };
    await submitToLinear(env, project, meta, null, null, DEFAULT_TENANT);
    await submitToLinear(env, project, meta, null, null, DEFAULT_TENANT);
    expect(teamQueries).toBe(1);
  });

  it("paginates team labels so a label beyond the first page still resolves (no duplicate create)", async () => {
    const calls: Gql[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = gql(init);
      calls.push(body);
      if (body.query.includes("team(id")) {
        if (!body.variables.after) return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: "L_bug", name: "Bug" }], pageInfo: { hasNextPage: true, endCursor: "c1" } } } } }), { status: 200 });
        return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: "L_chk", name: "Checkout" }], pageInfo: { hasNextPage: false, endCursor: null } } } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/1" } } } }), { status: 200 });
    }));
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "chk", name: "Checkout" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["chk"] };
    await submitToLinear({ LINEAR_TOKEN: "tok", PROJECT_MAP: {} }, project, meta, null, null, DEFAULT_TENANT);
    expect(calls.filter((c) => c.query.includes("team(id")).length).toBe(2); // both pages fetched
    expect(calls.some((c) => c.query.includes("issueLabelCreate"))).toBe(false); // page-2 label matched, no dup create
    const created = calls.find((c) => c.query.includes("issueCreate"));
    expect(created!.variables.input.labelIds).toEqual(["L_chk"]);
  });

  /**
   * `fetchTeamLabelMap` is a `do...while(after)` over `hasNextPage`. Without a page cap, an
   * upstream that always answers `hasNextPage: true` -- a bug, a hostile mock, or a paginator that
   * loses its cursor -- never terminates.
   *
   * On Workers the subrequest ceiling eventually throws and `resolveLinearLabelIds`'s catch
   * degrades to an untagged issue. On the NODE self-host there is no such ceiling, so the submit
   * path spins, on the request a reporter is waiting on.
   *
   * The cap throws rather than returning the partial map it has: a partial map misses a label that
   * does exist and then CREATES a duplicate in the operator's tracker, which is a write we should
   * not make on the strength of a broken paginator. Skipping the tagging writes nothing wrong.
   */
  it("stops paginating labels when the cursor never ends, and still files the issue", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let pages = 0;
    const calls: Gql[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = gql(init);
      calls.push(body);
      if (body.query.includes("team(id")) {
        pages++;
        // Always another page, and never the label being looked for.
        return new Response(JSON.stringify({ data: { team: { labels: {
          nodes: [{ id: `L_${pages}`, name: `filler-${pages}` }],
          pageInfo: { hasNextPage: true, endCursor: `c${pages}` } } } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/1" } } } }), { status: 200 });
    }));
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "chk", name: "Checkout" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["chk"] };

    const res = await submitToLinear({ LINEAR_TOKEN: "tok", PROJECT_MAP: {} }, project, meta, null, null, DEFAULT_TENANT);

    expect(pages, "the label paginator did not stop").toBeLessThan(50);
    expect(pages, "it stopped so early it would not page a real team").toBeGreaterThan(1);
    expect(res, "the issue was lost to a broken paginator, not merely left untagged")
      .toBe("https://linear.app/x/1");

    // THE load-bearing assertion, and the entire reason the cap throws rather than breaking with
    // the pages it has. A partial map does not contain "Checkout", so the caller would conclude
    // the label does not exist and CREATE it -- a duplicate in the operator's tracker, made on the
    // strength of a paginator that is misbehaving. Replacing the throw with `break` leaves every
    // other assertion here green.
    expect(calls.some((c) => c.query.includes("issueLabelCreate")),
      "a duplicate label was created off the back of a partial map").toBe(false);
    errorSpy.mockRestore();
  });

  it("retries issueCreate without labels (and drops the stale label cache) when a cached label id fails the create", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const CONFIG = fakeKV({ "linear-labels:T": JSON.stringify({ bug: "L_stale" }) }); // a now-deleted label id
    const inputs: Gql["variables"]["input"][] = [];
    let issueCreateCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      const body = gql(init);
      if (body.query.includes("issueCreate")) {
        issueCreateCalls++;
        inputs.push(body.variables.input);
        if (issueCreateCalls === 1) return new Response(JSON.stringify({ errors: [{ message: "label not found" }] }), { status: 200 }); // stale label fails the create
        return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { url: "https://linear.app/x/2" } } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }));
    const env = { LINEAR_TOKEN: "tok", PROJECT_MAP: {}, CONFIG } as unknown as Env;
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "bug", name: "Bug" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["bug"] };
    const url = await submitToLinear(env, project, meta, null, null, DEFAULT_TENANT);
    expect(url).toBe("https://linear.app/x/2");          // feedback NOT lost
    expect(issueCreateCalls).toBe(2);                     // retried once
    expect(inputs[0]!.labelIds).toEqual(["L_stale"]);      // first attempt carried the cached (stale) label
    expect(inputs[1]!.labelIds).toBeUndefined();           // retry dropped labels
    expect(CONFIG._map.has("linear-labels:T")).toBe(false);        // stale cache dropped
    errorSpy.mockRestore();
  });

  it("does NOT retry issueCreate on a transient transport error (avoids duplicate issues)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let issueCreateCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      const body = gql(init);
      if (body.query.includes("team(id")) return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: "L_bug", name: "Bug" }] } } } }), { status: 200 });
      if (body.query.includes("issueCreate")) { issueCreateCalls++; return new Response("gateway timeout", { status: 502 }); } // transient
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }));
    const project: ProjectConfig = { teamId: "T", origins: [], tags: [{ id: "bug", name: "Bug" }] };
    const meta: Meta = { projectId: "p", title: "t", url: "u", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "x", tags: ["bug"] };
    await expect(submitToLinear({ LINEAR_TOKEN: "tok", PROJECT_MAP: {} }, project, meta, null, null, DEFAULT_TENANT)).rejects.toThrow();
    expect(issueCreateCalls).toBe(1); // NOT retried on a transient error
    errorSpy.mockRestore();
  });
});

describe("submitToLinear keyParam threading", () => {
  it("strips the project's custom keyParam from meta.url before it reaches the issue body", async () => {
    fetchMock.mockResolvedValueOnce(graphqlResponse({ data: { issueCreate: { success: true, issue: {
      id: "i", identifier: "ENG-11", url: "https://linear.app/x/issue/ENG-11" } } } }));
    const proj: ProjectConfig = { teamId: "team-uuid", origins: ["https://x.com"], keyParam: "pass" };
    const keyedMeta: Meta = { ...meta, url: "https://x.com?pass=SECRET" };
    await submitToLinear(env, proj, keyedMeta, null, ua, DEFAULT_TENANT);
    const input = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).variables.input;
    expect(input.description).not.toContain("SECRET");
  });
});
