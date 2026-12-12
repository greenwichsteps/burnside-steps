import type { ConfigStore } from "../storage/types";
import { physicalKey } from "../storage/types";
import { existsSync, readFileSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import type { TenantId } from "../storage/types";

export class JsonConfigBackend {
  private map = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {
    if (!existsSync(filePath)) return;
    const raw = readFileSync(filePath, "utf8");
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error(`config file is corrupt (invalid JSON): ${filePath}`);
    }
    for (const [k, v] of Object.entries(obj)) this.map.set(k, String(v));
  }

  getPhys(physKey: string): string | null {
    return this.map.get(physKey) ?? null;
  }

  list(physPrefix: string): string[] {
    return [...this.map.keys()].filter((k) => k.startsWith(physPrefix));
  }

  put(physKey: string, value: string): Promise<void> {
    this.map.set(physKey, value);
    return this.persist();
  }

  delete(physKey: string): Promise<void> {
    this.map.delete(physKey);
    return this.persist();
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(Object.fromEntries(this.map), null, 2);
    const tmp = `${this.filePath}.tmp`;
    const run = this.queue.catch(() => {}).then(async () => {
      const fh = await open(tmp, "w", 0o600);
      try {
        await fh.writeFile(snapshot);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, this.filePath);
    });
    this.queue = run;
    return run;
  }
}

export class JsonConfigStore implements ConfigStore {
  constructor(private readonly backend: JsonConfigBackend, private readonly tenantId: TenantId) {}
  private phys(key: string): string { return physicalKey(this.tenantId, key); }

  async get(key: string): Promise<string | null> {
    return this.backend.getPhys(this.phys(key));
  }
  async put(key: string, value: string): Promise<void> {
    await this.backend.put(this.phys(key), value);
  }
  async delete(key: string): Promise<void> {
    await this.backend.delete(this.phys(key));
  }
  async list(prefix: string): Promise<string[]> {
    const physPrefix = this.phys(prefix);
    const strip = physicalKey(this.tenantId, ""); // "" for default, "${tenantId}/" for a real tenant
    return this.backend
      .list(physPrefix)
      .map((name) => (strip && name.startsWith(strip) ? name.slice(strip.length) : name));
  }
}
