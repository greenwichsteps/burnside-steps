import { readFileSync, readdirSync } from "node:fs";

// Every `env.X_LIMITER` the relay source reads. It scans all of relay/src rather than the Worker's
// import graph, and the files there that read a limiter are all the Worker's (src/node, the Node
// build, reads none), so this is exact for the relay Worker: a limiter added to the code but not
// to relay/wrangler.jsonc shows up here as a failure rather than as a silent no-op in production
// (the reads are all `if (env.X)`-guarded, so an unbound limiter simply never runs).
//
// Shared rather than duplicated: relay/test/node/env.spec.ts asserts the Node self-host injects
// every name this returns. `entry.parentPath` from a recursive readdirSync is absolute,
// so the `import.meta.url` base below is irrelevant to the result and moving this file does not
// change what it scans.
export function limitersReadBy(dir: URL): string[] {
  const found = new Set<string>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const src = readFileSync(new URL(`${entry.parentPath}/${entry.name}`, import.meta.url), "utf8");
    for (const m of src.matchAll(/env\.([A-Z_]+_LIMITER)\b/g)) found.add(m[1]!);
  }
  return [...found].sort();
}
