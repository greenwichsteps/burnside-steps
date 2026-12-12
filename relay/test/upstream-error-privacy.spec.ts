import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_TENANT } from "../src/storage";
import { getDestination } from "../src/destinations";
import { invalidateConfigCache } from "../src/config-store";
import type { Env, ProjectConfig, Meta } from "../src/types";

// A third party's response is not folded into the thrown error: that error is logged. A tracker's
// error body is not ours: GitLab echoes the text a visitor wrote. Nothing downstream can be
// expected to sanitize a string we chose to build out of somebody else's input.

const meta: Meta = { projectId: "demo", title: "bug", url: "https://x.com", viewport: { w: 1, h: 1, dpr: 1 }, consoleLog: [], sdk: "1.0.0" };
const project = (kind: "github" | "gitlab" | "linear"): ProjectConfig => ({
  teamId: "team1", origins: ["https://x.com"],
  destination: kind === "github" ? { kind: "github", owner: "acme", repo: "web" }
    : kind === "gitlab" ? { kind: "gitlab", host: "gitlab.com", projectId: "acme%2Fweb" }
    : { kind: "linear", teamId: "team1" },
});
const env = (): Env => ({
  PROJECT_MAP: {}, LINEAR_TOKEN: "lin_tok", GITLAB_ALLOWED_HOSTS: "gitlab.com",
  CONFIG: {
    get: async (k: string) => (k === "integration:github" ? JSON.stringify({ token: "ghp" }) : k === "integration:gitlab" ? JSON.stringify({ token: "glp" }) : null),
    put: async () => {}, delete: async () => {},
    // `list` is not optional here: without it the Linear path dies on a TypeError before it ever
    // reaches the assertion, and the test passes having checked nothing.
    list: async () => ({ keys: [], list_complete: true, cursor: "" }),
  },
} as unknown as Env);
const submit = (kind: "github" | "gitlab" | "linear") =>
  getDestination(project(kind)).submit({ env: env(), project: project(kind), meta, screenshot: null, ua: null, relayOrigin: "https://r.example.com", tenantId: DEFAULT_TENANT });

// What a tracker might echo back: the reporter's own words, and an address.
const SECRET = "my card number is 4242 4242 4242 4242 and I am dave@example.com";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { invalidateConfigCache(); fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("an upstream refusal", () => {
  it.each(["github", "gitlab"] as const)("%s: says the status and nothing the tracker wrote", async (kind) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: SECRET }), { status: 422 }));
    const err = await submit(kind).catch((e: Error) => e);
    expect(String(err), "the upstream body reached the error message").not.toContain("dave@example.com");
    expect(String(err)).not.toContain("4242");
    // Still diagnosable: the status is ours to report and says what happened.
    expect(String(err)).toContain("422");
  });

  it("linear: says how many errors came back, not what they said", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ errors: [{ message: SECRET }] }), { status: 200, headers: { "content-type": "application/json" } }));
    const err = await submit("linear").catch((e: Error) => e);
    expect(String(err)).not.toContain("dave@example.com");
    expect(String(err)).not.toContain("4242");
  });

  // A GraphQL error code is a fixed vocabulary from the API, not an echo of the input, and it is
  // the thing that actually tells an operator whether their label id went stale.
  it("linear: keeps the error code, which is the part that diagnoses", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ errors: [{ message: SECRET, extensions: { code: "ENTITY_NOT_FOUND" } }] }), { status: 200, headers: { "content-type": "application/json" } }));
    const err = await submit("linear").catch((e: Error) => e);
    expect(String(err)).toContain("ENTITY_NOT_FOUND");
    expect(String(err)).not.toContain("dave@example.com");
  });
});
