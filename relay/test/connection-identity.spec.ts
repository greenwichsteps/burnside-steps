// The Linear lookup accepts a key whose answer has a viewer, even when the organization
// part of the same query errored: the key works, only the name is missing.
import { describe, it, expect, afterEach, vi } from "vitest";
import { identify } from "../src/connection-identity";

afterEach(() => vi.unstubAllGlobals());

function answer(body: unknown, status = 200) {
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", f);
  return f;
}

describe("identify(linear)", () => {
  it("names the workspace and viewer when both answer (positive control)", async () => {
    answer({ data: { viewer: { name: "Ada" }, organization: { name: "Acme" } } });
    expect(await identify("linear", "lin_x")).toEqual({ ok: true, name: "Acme", viewer: "Ada" });
  });

  it("accepts a viewer whose organization errored, with no name", async () => {
    const f = answer({ data: { viewer: { name: "Ada" }, organization: null }, errors: [{ message: "Cannot read organization", path: ["organization"] }] });
    const r = await identify("linear", "lin_x");
    expect(f).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ ok: true, viewer: "Ada" });
  });

  it("refuses an answer with no viewer as auth", async () => {
    answer({ data: { viewer: null, organization: null }, errors: [{ message: "Forbidden" }] });
    expect(await identify("linear", "lin_x")).toEqual({ ok: false, reason: "auth" });
  });

  it("refuses an authentication error even beside a viewer", async () => {
    answer({ data: { viewer: { name: "Ada" } }, errors: [{ message: "x", extensions: { code: "AUTHENTICATION_ERROR" } }] });
    expect(await identify("linear", "lin_x")).toEqual({ ok: false, reason: "auth", tokenRefused: true });
  });
});
