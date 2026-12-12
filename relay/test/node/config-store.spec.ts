import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonConfigBackend, JsonConfigStore } from "../../src/node/config-store";
import { DEFAULT_TENANT } from "../../src/storage/types";
import { mintTenantId } from "../../src/storage";

let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bs-cfg-")); file = join(dir, "config.json"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("JsonConfigStore - default tenant", () => {
  it("put/get/delete round-trips and persists to disk atomically", async () => {
    const store = new JsonConfigStore(new JsonConfigBackend(file), DEFAULT_TENANT);
    await store.put("project:x", "v");
    expect(await store.get("project:x")).toBe("v");
    expect(JSON.parse(readFileSync(file, "utf8"))["project:x"]).toBe("v");
    expect(existsSync(`${file}.tmp`)).toBe(false); // temp file renamed away, no torn write
    await store.delete("project:x");
    expect(await store.get("project:x")).toBeNull();
  });
  it("list returns logical keys under a prefix", async () => {
    const store = new JsonConfigStore(new JsonConfigBackend(file), DEFAULT_TENANT);
    await store.put("project:a", "1");
    await store.put("project:b", "2");
    await store.put("integration:linear", "t");
    expect((await store.list("project:")).sort()).toEqual(["project:a", "project:b"]);
  });
  it("loads existing config on construction", async () => {
    writeFileSync(file, JSON.stringify({ "integration:linear": "t" }));
    const store = new JsonConfigStore(new JsonConfigBackend(file), DEFAULT_TENANT);
    expect(await store.get("integration:linear")).toBe("t");
  });
  it("serializes concurrent puts (last write persists all keys)", async () => {
    const store = new JsonConfigStore(new JsonConfigBackend(file), DEFAULT_TENANT);
    await Promise.all([store.put("a", "1"), store.put("b", "2"), store.put("c", "3")]);
    const onDisk = JSON.parse(readFileSync(file, "utf8"));
    expect(onDisk).toEqual({ a: "1", b: "2", c: "3" });
  });
});

describe("JsonConfigBackend - corrupt file", () => {
  it("throws on construction rather than overwriting", () => {
    writeFileSync(file, "{ not json");
    expect(() => new JsonConfigBackend(file)).toThrow(/corrupt/);
  });
});

describe("JsonConfigBackend - a failed write does not poison the queue", () => {
  it("recovers and persists after a transient write failure", async () => {
    const sub = join(dir, "nested"); // dir is the per-test mkdtemp dir; `nested` does not exist yet
    const backend = new JsonConfigBackend(join(sub, "config.json"));
    await expect(backend.put("a", "1")).rejects.toThrow(); // open() fails: parent dir missing
    mkdirSync(sub);
    await backend.put("b", "2"); // must run despite the prior rejection
    const onDisk = JSON.parse(readFileSync(join(sub, "config.json"), "utf8"));
    expect(onDisk).toEqual({ a: "1", b: "2" }); // map kept "a" from the failed put; both now persisted
  });
});

describe("JsonConfigStore - real tenant is physically prefixed", () => {
  it("writes under ${tenantId}/ and strips it back on get/list", async () => {
    const backend = new JsonConfigBackend(file);
    const t1 = new JsonConfigStore(backend, mintTenantId("t1"));
    await t1.put("project:x", "v");
    expect(JSON.parse(readFileSync(file, "utf8"))["t1/project:x"]).toBe("v");
    expect(await t1.get("project:x")).toBe("v");
    expect(await t1.list("project:")).toEqual(["project:x"]);
  });
});
