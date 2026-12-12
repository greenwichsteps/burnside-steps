import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform, type Loader } from "esbuild";

// What a Worker's own code may use, read from the runtime production actually runs.
//
// The workerd suite (vitest.workers.config.ts) cannot answer this. The test plugin runs our modules
// in the same isolate as Vitest, and Vitest needs Node, so it switches nodejs_compat_v2 on for
// everything it loads -- whatever wrangler.jsonc says. Under `wrangler dev` at our compatibility
// date with no flags, these five are absent, as in production, and present under the plugin:
export const NODE_ONLY_GLOBALS = ["Buffer", "process", "global", "setImmediate", "clearImmediate"] as const;
// Every other global probed (navigator, structuredClone, performance, scheduler, WebSocketPair...)
// matched in both. A `node:` import is the other half: without the flag wrangler only WARNS ("may
// throw errors at runtime") and deploys anyway, and nothing in CI runs it.

// Compatibility dates from here on get nodejs_compat without the flag. Wrangler's own constant
// (NODEJS_COMPAT_DEFAULT_ON_DATE in wrangler-dist/cli.js).
const NODEJS_COMPAT_DEFAULT_ON_DATE = "2026-08-04";

// Minimal JSONC reader. Strips `//` comments only when the slashes are NOT inside a string
// literal, so an origin like "https://example.com" survives -- a naive replace would truncate
// it and silently change what a guard is reading. Block comments are not handled: no config this
// reads uses them.
export function readJsonc(url: URL): Record<string, unknown> {
  const raw = readFileSync(url, "utf8");
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (inString) {
      out += c;
      if (c === "\\") { out += raw[++i] ?? ""; continue; }
      if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    out += c;
  }
  return JSON.parse(out) as Record<string, unknown>;
}

/** Whether a wrangler config's runtime provides Node's globals and built-in modules. */
export function nodeCompatEnabled(cfg: Record<string, unknown>): boolean {
  const flags = (cfg.compatibility_flags as string[] | undefined) ?? [];
  const date = cfg.compatibility_date as string;
  if (flags.includes("nodejs_compat")) return true;
  return date >= NODEJS_COMPAT_DEFAULT_ON_DATE && !flags.includes("no_nodejs_compat");
}

export interface NodeOnlyUse { file: string; use: string }
export interface WorkerScan {
  /** Every source file esbuild reached from `main`, relative to the config's directory. */
  files: string[];
  uses: NodeOnlyUse[];
}

const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
// Built from parts so this file cannot contain the marker it searches for.
const MARK = ["__worker", "runtime", "guard__"].join("_");

const LOADERS: Record<string, Loader> = { ".ts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".jsx": "jsx" };

/**
 * Every Node-only global or built-in import reachable from the Worker that `configUrl` deploys.
 *
 * Reachability is esbuild's (the bundler wrangler uses), so a file only the Node build imports --
 * relay/src/node/ -- is out of scope by construction rather than by an exclusion list. Globals are
 * found with `define`, which rewrites only FREE references: a comment, a string, a property named
 * `process` or a local `const global` cannot match. `typeof process` is a free reference and does
 * match -- deliberately, since a feature-detect for Node in Worker code is itself a smell here.
 *
 * `files` is returned so a caller can prove the scan reached real code: an empty `uses` from a graph
 * that silently resolved nothing would otherwise read as a pass.
 */
export async function scanWorker(configUrl: URL): Promise<WorkerScan> {
  const cfg = readJsonc(configUrl);
  const root = dirname(fileURLToPath(configUrl));
  const entry = resolve(root, cfg.main as string);
  const uses: NodeOnlyUse[] = [];
  const rel = (p: string) => relative(root, p);

  const { metafile } = await build({
    entryPoints: [entry],
    absWorkingDir: root,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    conditions: ["workerd", "worker", "browser"],
    logLevel: "silent",
    plugins: [{
      name: "record-builtins",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:/ }, (a) => ({ path: a.path, external: true }));
        b.onResolve({ filter: /.*/ }, (a) => {
          if (!BUILTINS.has(a.path)) return undefined;
          uses.push({ file: rel(resolve(a.resolveDir, a.importer)), use: `import "${a.path}"` });
          return { path: a.path, external: true };
        });
      },
    }],
  });

  const define = Object.fromEntries(NODE_ONLY_GLOBALS.flatMap((g) => [
    [g, `${MARK}${g}`],
    [`globalThis.${g}`, `${MARK}${g}`],
  ]));
  const found = new RegExp(`${MARK}(${NODE_ONLY_GLOBALS.join("|")})`, "g");

  const files: string[] = [];
  for (const input of Object.keys(metafile.inputs)) {
    if (input.includes(":")) continue; // a namespaced virtual module, not a file on disk
    const path = resolve(root, input);
    files.push(rel(path));
    const loader = LOADERS[path.slice(path.lastIndexOf("."))];
    if (!loader) continue; // .json, .html and the like: data, not code
    const { code } = await transform(readFileSync(path, "utf8"), { loader, define, logLevel: "silent" });
    for (const g of new Set([...code.matchAll(found)].map((m) => m[1]!))) uses.push({ file: rel(path), use: g });
  }
  return { files, uses };
}
