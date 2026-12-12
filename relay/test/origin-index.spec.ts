// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  originInAnyProject, writeProject, deleteProject, invalidateConfigCache,
} from "../src/config-store";
import type { Env, ProjectConfig } from "../src/types";
import { fakeKV } from "./helpers/fakeKV";
import { mintTenantId } from "../src/storage";

// originInAnyProject runs on the submit path, the gate path and every CORS preflight. Through
// listProjects -> loadConfig it would cost a KV list plus one get per project and more besides,
// concurrently and uncapped. maxProjects can be Infinity, so a large tenant does not merely make
// that slow: past Cloudflare's subrequest ceiling the unauthenticated path fails outright, and
// it is reachable by anyone who can send a preflight.

const cfg = (origins: string[]): ProjectConfig => ({ teamId: "t", origins } as ProjectConfig);

// A single KV, addressed through the real getConfigStore, which is what applies the tenant prefix
// (physicalKey). A helper that handed every tenant the SAME unprefixed store would fail "keeps
// tenants apart" against correct code -- a fake that does not model tenant scoping cannot test
// tenant scoping, and would hide a real leak just as easily as invent one.
function env() {
  const kv = fakeKV();
  const get = vi.spyOn(kv, "get");
  const e = { CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env;
  invalidateConfigCache();
  return { e, get, map: (kv as unknown as { _map: Map<string, string> })._map };
}

describe("asking whether an origin is known", () => {
  it("answers yes for an indexed origin", async () => {
    const { e } = env();
    await writeProject(e, "p1", cfg(["https://a.example"]), mintTenantId("t1"));
    expect(await originInAnyProject(e, "https://a.example", mintTenantId("t1"))).toBe(true);
  });

  it("answers no for one nobody registered", async () => {
    const { e } = env();
    await writeProject(e, "p1", cfg(["https://a.example"]), mintTenantId("t1"));
    expect(await originInAnyProject(e, "https://evil.example", mintTenantId("t1"))).toBe(false);
  });

  it("keeps tenants apart", async () => {
    const { e } = env();
    await writeProject(e, "p1", cfg(["https://a.example"]), mintTenantId("t1"));
    expect(await originInAnyProject(e, "https://a.example", mintTenantId("t2")),
      "one tenant's origin answered for another").toBe(false);
  });

  // The point of the index. Without it this reads every project in the tenant.
  it("does not read every project to answer", async () => {
    const { e, get } = env();
    for (let i = 0; i < 30; i++) await writeProject(e, `p${i}`, cfg([`https://s${i}.example`]), mintTenantId("t1"));
    invalidateConfigCache();
    get.mockClear();

    expect(await originInAnyProject(e, "https://s7.example", mintTenantId("t1"))).toBe(true);
    const projectReads = get.mock.calls.map(([k]) => String(k)).filter((k) => k.includes("project:"));
    expect(projectReads, "still fanning out over the whole tenant").toEqual([]);
  });
});

describe("the index follows the projects", () => {
  it("retires an origin the operator removed from a project", async () => {
    const { e } = env();
    await writeProject(e, "p1", cfg(["https://old.example", "https://keep.example"]), mintTenantId("t1"));
    await writeProject(e, "p1", cfg(["https://keep.example"]), mintTenantId("t1"));
    invalidateConfigCache();
    expect(await originInAnyProject(e, "https://old.example", mintTenantId("t1")),
      "a removed origin stayed allow-listed for CORS").toBe(false);
    expect(await originInAnyProject(e, "https://keep.example", mintTenantId("t1"))).toBe(true);
  });

  it("retires a deleted project's origins", async () => {
    const { e } = env();
    await writeProject(e, "p1", cfg(["https://gone.example"]), mintTenantId("t1"));
    await deleteProject(e, "p1", mintTenantId("t1"));
    invalidateConfigCache();
    expect(await originInAnyProject(e, "https://gone.example", mintTenantId("t1"))).toBe(false);
  });

  // Two projects sharing an origin is ordinary. Deleting one must not break the other's widget,
  // which is why removal reads what is still in use rather than deleting the old list outright.
  it("keeps an origin a second project still uses", async () => {
    const { e, map } = env();
    await writeProject(e, "p1", cfg(["https://shared.example"]), mintTenantId("t1"));
    await writeProject(e, "p2", cfg(["https://shared.example"]), mintTenantId("t1"));
    await deleteProject(e, "p1", mintTenantId("t1"));
    invalidateConfigCache();

    expect(await originInAnyProject(e, "https://shared.example", mintTenantId("t1")),
      "deleting one project broke the other project's preflight").toBe(true);

    // Asserted on the INDEX, not only on the answer. The fallback scan makes a wrongly-retired
    // entry invisible through the public API -- the answer stays correct and every preflight for
    // that origin quietly fans out over the tenant again, which is the cost the index exists to
    // remove. Asserted on the answer alone, deleting the shared entry would pass.
    const indexed = [...map.keys()].filter((k) => k.includes("origin:https://shared.example"));
    expect(indexed, "the index entry was retired while a project still used it").toHaveLength(1);
  });
});

describe("a missing index is not an answer", () => {
  // A project saved without index entries has none until it is next written, and its origins have
  // to keep working meanwhile.
  it("falls back to the scan rather than refusing a legitimate origin", async () => {
    const { e, map } = env();
    await writeProject(e, "p1", cfg(["https://a.example"]), mintTenantId("t1"));
    // Exactly that state: projects, no index.
    for (const k of [...map.keys()]) if (k.includes("origin:")) map.delete(k);
    invalidateConfigCache();
    expect(await originInAnyProject(e, "https://a.example", mintTenantId("t1")),
      "a relay with projects but no index refuses every widget until its projects are rewritten").toBe(true);
  });

  it("falls back when the index read throws", async () => {
    const { e, get } = env();
    await writeProject(e, "p1", cfg(["https://a.example"]), mintTenantId("t1"));
    invalidateConfigCache();
    get.mockImplementationOnce(async () => { throw new Error("kv down"); });
    expect(await originInAnyProject(e, "https://a.example", mintTenantId("t1"))).toBe(true);
  });
});
