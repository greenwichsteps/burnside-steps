import { describe, it, expect } from "vitest";
import { DEFAULT_TENANT } from "../../src/storage";
import { getConfigStore, getBlobStore } from "../../src/storage";
import type { Env } from "../../src/types";
import type { ConfigStore, BlobStore } from "../../src/storage/types";

const stubConfig: ConfigStore = { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => [] };
const stubBlob: BlobStore = {
  put: async () => "h",
  get: async () => null,
  delete: async () => {},
  deleteOlderThan: async () => ({ deleted: 0, remainingBytes: 0 }),
  deleteAll: async () => ({ deleted: 0, complete: true }),
  listShots: async () => ({ shots: [], truncated: false }),
};

describe("getConfigStore seam", () => {
  it("returns null when neither CONFIG nor makeConfigStore is present", () => {
    expect(getConfigStore({} as Env, DEFAULT_TENANT)).toBeNull();
  });
  it("uses the injected makeConfigStore when CONFIG is absent", () => {
    const env = { makeConfigStore: () => stubConfig } as unknown as Env;
    expect(getConfigStore(env, DEFAULT_TENANT)).toBe(stubConfig);
  });
  it("prefers the Cloudflare CONFIG binding over the injected factory", () => {
    const env = { CONFIG: {} as KVNamespace, makeConfigStore: () => stubConfig } as unknown as Env;
    expect(getConfigStore(env, DEFAULT_TENANT)).not.toBe(stubConfig);
  });
});

describe("getBlobStore seam", () => {
  it("uses the injected makeBlobStore when SHOTS is absent", () => {
    const env = { makeBlobStore: () => stubBlob } as unknown as Env;
    expect(getBlobStore(env, DEFAULT_TENANT)).toBe(stubBlob);
  });
  it("returns null when neither SHOTS nor makeBlobStore is present", () => {
    expect(getBlobStore({} as Env, DEFAULT_TENANT)).toBeNull();
  });
});
