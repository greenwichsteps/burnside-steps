import { describe, it, expect } from "vitest";
import type { Env } from "../src/types";
import { requireConfigStore, getBlobStore, getConfigStore, mintTenantId, DEFAULT_TENANT } from "../src/storage";
import { getProjectConfig, listProjects, loadConfig, originInAnyProject, writeProject } from "../src/config-store";
import { handleSubmit, handleWidgetConfig } from "../src/ingress";
import { handleGate } from "../src/gate";
import { handleAdminAuthed } from "../src/admin-api";
import { everything } from "./helpers/entitlements";

// Tenancy is a required parameter. As a trailing optional one defaulting to DEFAULT_TENANT (on a
// multi-tenant host, the unprefixed namespace beside every tenant's prefix), a new route that
// forgot the argument would compile, typecheck, and read the wrong tenant's data.
//
// With no defaults, forgetting is a type error. This file is how that stays true:
// `@ts-expect-error` FAILS THE TYPECHECK IF THE LINE STOPS ERRORING, so adding a default to any of
// these breaks `pnpm -r typecheck` here rather than silently opening the hole. That is the
// only form a "this must not compile" assertion can take, since a runtime test cannot observe it.
//
// Nothing below is executed. The bodies exist only to be typechecked.
const env = {} as Env;

describe("the tenant argument is required, not defaulted", () => {
  it("does not compile when a caller omits it", () => {
    const omitted = () => {
      // @ts-expect-error tenantId is required
      requireConfigStore(env);
      // @ts-expect-error tenantId is required
      getConfigStore(env);
      // @ts-expect-error tenantId is required
      getBlobStore(env);
      // @ts-expect-error tenantId is required
      getProjectConfig(env, "demo");
      // @ts-expect-error tenantId is required
      listProjects(env);
      // @ts-expect-error tenantId is required
      loadConfig(env);
      // @ts-expect-error tenantId is required
      originInAnyProject(env, "https://acme.com");
      // @ts-expect-error tenantId is required
      writeProject(env, "demo", { teamId: "t", origins: [] });
    };

    // The function is never called: constructing the env above is enough to make it a real
    // reference, and running these would hit stores that do not exist.
    expect(typeof omitted).toBe("function");
  });

  // The other direction. Without this, deleting the parameter entirely would satisfy every
  // suppression above, since omitting an argument that no longer exists is also an error.
  // (Written as "suppression" on purpose: a comment line that starts with the directive text is
  // a directive.)
  it("still accepts an explicit tenant", () => {
    const supplied = () => {
      requireConfigStore(env, mintTenantId("acme"));
      getConfigStore(env, mintTenantId("acme"));
      getBlobStore(env, mintTenantId("acme"));
      getProjectConfig(env, "demo", mintTenantId("acme"));
      listProjects(env, mintTenantId("acme"));
      originInAnyProject(env, "https://acme.com", mintTenantId("acme"));
      writeProject(env, "demo", { teamId: "t", origins: [] }, mintTenantId("acme"));
    };
    expect(typeof supplied).toBe("function");
  });
});

// Required is not enough: a required `string` still accepts the WRONG string -- a
// project id in the tenant position, a value lifted from a request body, the literal "default".
// TenantId is branded, so only mintTenantId (and DEFAULT_TENANT, which it made) can supply one.
// Same mechanism as above: each suppression fails the typecheck the moment its line compiles.
describe("a plain string is not a tenant", () => {
  const req = new Request("https://relay.example.com/");
  it("does not compile when a caller passes one", () => {
    const plain = () => {
      const fromTheRequest: string = "acme";
      // @ts-expect-error a string is not a TenantId
      requireConfigStore(env, fromTheRequest);
      // @ts-expect-error a string is not a TenantId
      getBlobStore(env, "acme");
      // @ts-expect-error a string is not a TenantId
      getProjectConfig(env, "demo", "demo");
      // @ts-expect-error a string is not a TenantId
      listProjects(env, "default");
      // @ts-expect-error a string is not a TenantId
      handleSubmit(req, env, null, {}, "acme");
      // @ts-expect-error a string is not a TenantId
      handleWidgetConfig(req, env, "acme", everything);
      // @ts-expect-error a string is not a TenantId
      handleGate(req, env, null, {}, "acme");
      // @ts-expect-error a string is not a TenantId
      handleAdminAuthed(req, env, "/admin/api/projects", "GET", "acme", everything);
    };
    expect(typeof plain).toBe("function");
  });

  // The positive direction, for the same reason as above: if TenantId collapsed to `never`, every
  // suppression would still be satisfied.
  it("compiles with a minted id or the relay's own constant", () => {
    const minted = () => {
      handleSubmit(req, env, null, {}, DEFAULT_TENANT);
      handleWidgetConfig(req, env, mintTenantId("acme"), everything);
      handleGate(req, env, null, {}, mintTenantId("acme"));
      handleAdminAuthed(req, env, "/admin/api/projects", "GET", DEFAULT_TENANT, everything);
    };
    expect(typeof minted).toBe("function");
  });

  it("costs nothing at runtime: a TenantId is the same string", () => {
    expect(mintTenantId("acme")).toBe("acme");
    expect(DEFAULT_TENANT).toBe("default");
  });
});

// The plan is required for the same reason as the tenant. Defaulted, a host serving tenants on
// plans that forgot to pass its resolver would compile and grant every tenant everything. Same
// mechanism as above: each suppression fails the typecheck the moment its line compiles.
describe("the plan resolver is required, not defaulted", () => {
  const req = new Request("https://relay.example.com/");
  it("does not compile when a caller omits it", () => {
    const omitted = () => {
      // @ts-expect-error the plan resolver is required
      handleWidgetConfig(req, env, mintTenantId("acme"));
      // @ts-expect-error the plan resolver is required
      handleAdminAuthed(req, env, "/admin/api/projects", "GET", mintTenantId("acme"));
    };
    expect(typeof omitted).toBe("function");
  });

  // The other direction. If these calls stopped compiling for any other reason, a collapsed type
  // or one more required parameter, both suppressions above would still be satisfied.
  it("compiles when a caller passes one", () => {
    const supplied = () => {
      handleWidgetConfig(req, env, mintTenantId("acme"), everything);
      handleAdminAuthed(req, env, "/admin/api/projects", "GET", mintTenantId("acme"), everything);
    };
    expect(typeof supplied).toBe("function");
  });
});
