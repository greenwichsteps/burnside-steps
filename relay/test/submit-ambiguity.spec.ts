import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { DEFAULT_TENANT } from "../src/storage";
import { getDestination } from "../src/destinations";
import { MaybeFiledError } from "../src/destinations/outcome";
import { handleSubmit } from "../src/ingress";
import { writeProject, addConnection, invalidateConfigCache } from "../src/config-store";
import type { Env, ProjectConfig, Meta } from "../src/types";

// A throw out of a destination is not always a refusal. Reported as a plain `502 upstream failure`,
// a timeout after the issue was created looks exactly like a rejected request: the widget
// re-enables Send, the reporter presses it -- from where they sit nothing happened -- and a second
// issue is filed.

const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
const project = (kind: "github" | "gitlab"): ProjectConfig => ({
  teamId: "", origins: ["https://x.com"],
  destination: kind === "github"
    ? { kind: "github", owner: "acme", repo: "web" }
    : { kind: "gitlab", host: "gitlab.com", projectId: "acme%2Fweb" },
});
const env = (): Env => ({
  PROJECT_MAP: {}, LINEAR_TOKEN: "",
  GITLAB_ALLOWED_HOSTS: "gitlab.com",
  CONFIG: fakeKV({ "integration:github": JSON.stringify({ token: "ghp" }), "integration:gitlab": JSON.stringify({ token: "glp" }) }),
} as unknown as Env);

const submit = (kind: "github" | "gitlab") =>
  getDestination(project(kind)).submit({ env: env(), project: project(kind), meta, screenshot: null, ua: null, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { invalidateConfigCache(); fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe.each(["github", "gitlab"] as const)("%s: which failures might still have filed something", (kind) => {
  const ok = kind === "github"
    ? () => new Response(JSON.stringify({ html_url: "u" }), { status: 201, headers: { "content-type": "application/json" } })
    : () => new Response(JSON.stringify({ web_url: "u" }), { status: 201, headers: { "content-type": "application/json" } });

  it("says maybe when the tracker never answered", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    await expect(submit(kind)).rejects.toBeInstanceOf(MaybeFiledError);
  });

  it("says maybe when a 2xx came back with a body we could not read", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 201, headers: { "content-type": "application/json" } }));
    await expect(submit(kind)).rejects.toBeInstanceOf(MaybeFiledError);
  });

  it("says maybe when a 2xx body was not even JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }));
    await expect(submit(kind)).rejects.toBeInstanceOf(MaybeFiledError);
  });

  // The other half, and the one that makes the flag worth anything: a refusal is NOT ambiguous, and
  // telling a reporter their rejected report "may have been filed" would be its own small lie.
  it("does not say maybe when the tracker refused it", async () => {
    fetchMock.mockResolvedValue(new Response("no", { status: 422 }));
    await expect(submit(kind)).rejects.not.toBeInstanceOf(MaybeFiledError);
  });

  // No key connected: the destination refuses before any request goes out.
  it("does not say maybe when nothing was ever sent", async () => {
    fetchMock.mockResolvedValue(ok());
    const e = { ...env(), CONFIG: fakeKV() } as unknown as Env;
    const err = await getDestination(project(kind)).submit({ env: e, project: project(kind), meta, screenshot: null, ua: null, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT }).catch((x: unknown) => x);
    expect(fetchMock, "control: a request went out, so this is not the nothing-sent case").not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(Error);
    expect(err, "a submit that sent nothing was reported as maybe filed").not.toBeInstanceOf(MaybeFiledError);
  });

  it("resolves to the issue's URL when the tracker accepted it", async () => {
    fetchMock.mockResolvedValue(ok());
    await expect(submit(kind)).resolves.toBe("u");
  });
});

describe("what the widget is told", () => {
  const req = () => {
    const f = new FormData();
    f.set("meta", JSON.stringify({ ...meta, projectId: "acme", url: "https://x.com" }));
    return new Request("https://relay.dev/api/submit", { method: "POST", body: f, headers: { Origin: "https://x.com" } });
  };
  const ready = async () => {
    const e = { CONFIG: fakeKV(), PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
    await writeProject(e, "acme", { teamId: "t", origins: ["https://x.com"] }, DEFAULT_TENANT);
    await addConnection(e, "linear", { token: "tok" }, DEFAULT_TENANT);
    return e;
  };

  it("carries maybeFiled when the failure was ambiguous", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const res = await handleSubmit(req(), await ready(), "https://x.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error: "upstream failure", maybeFiled: true });
  });

  it("omits it when the tracker refused the report", async () => {
    fetchMock.mockResolvedValue(new Response("no", { status: 422 }));
    const res = await handleSubmit(req(), await ready(), "https://x.com", {}, DEFAULT_TENANT);
    expect(res.status).toBe(502);
    // Asserted on the field this case is named for rather than on the whole body, which also
    // carries `permanent`, since a 422 IS a refusal. A whole-object assertion turns every addition
    // into a failure and says nothing about the property under test.
    const body = await res.json() as { maybeFiled?: boolean; permanent?: boolean; error?: string };
    expect(body.maybeFiled, "a definite refusal was reported as maybe-filed").toBeUndefined();
    expect(body.error).toBe("upstream failure");
    expect(body.permanent, "a 422 refusal is permanent and should say so").toBe(true);
  });
});
