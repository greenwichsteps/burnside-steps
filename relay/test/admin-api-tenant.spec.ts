import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeKV } from "./helpers/fakeKV";
import { handleAdminAuthed } from "../src/admin-api";
import { invalidateConfigCache } from "../src/config-store";
import type { Env } from "../src/types";
import { mintTenantId } from "../src/storage";
import { everything } from "./helpers/entitlements";

const env = (kv = fakeKV()) => ({ CONFIG: kv, PROJECT_MAP: {}, LINEAR_TOKEN: "" } as unknown as Env);
const reqOf = (path: string, method: string, payload?: unknown) =>
  new Request("https://relay.example" + path, {
    method,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => invalidateConfigCache());

describe("handleAdminAuthed tenant isolation", () => {
  it("keeps projects separate per tenant", async () => {
    const e = env();
    const created = await handleAdminAuthed(
      reqOf("/admin/api/projects", "POST", { id: "acme", teamId: "tA", origins: ["https://a.com"] }),
      e, "/admin/api/projects", "POST", mintTenantId("t1"), everything,
    );
    expect(created.status).toBe(200);

    const list2 = await handleAdminAuthed(reqOf("/admin/api/projects", "GET"), e, "/admin/api/projects", "GET", mintTenantId("t2"), everything);
    const b2 = (await list2.json()) as { projects: { id: string }[] };
    expect(b2.projects.map((p) => p.id)).not.toContain("acme");

    const list1 = await handleAdminAuthed(reqOf("/admin/api/projects", "GET"), e, "/admin/api/projects", "GET", mintTenantId("t1"), everything);
    const b1 = (await list1.json()) as { projects: { id: string }[] };
    expect(b1.projects.map((p) => p.id)).toContain("acme");
  });

  it("keeps integration tokens separate per tenant", async () => {
    const e = env();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { viewer: { name: "Op" } } }), { status: 200 })));
    await handleAdminAuthed(
      reqOf("/admin/api/integrations/linear", "POST", { token: "lin_t1token" }),
      e, "/admin/api/integrations/linear", "POST", mintTenantId("t1"), everything,
    );
    const g1 = await handleAdminAuthed(reqOf("/admin/api/integrations", "GET"), e, "/admin/api/integrations", "GET", mintTenantId("t1"), everything);
    expect(((await g1.json()) as { linear: { connections: unknown[] } }).linear.connections, "control: t1 holds the key").toHaveLength(1);
    const g2 = await handleAdminAuthed(reqOf("/admin/api/integrations", "GET"), e, "/admin/api/integrations", "GET", mintTenantId("t2"), everything);
    const b2 = (await g2.json()) as { linear: { connections: unknown[] } };
    expect(b2.linear.connections).toEqual([]);
  });
});
