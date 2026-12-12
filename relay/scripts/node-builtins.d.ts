// Narrow ambient module declarations for node:process, which src/node and relay's tests import,
// and node:child_process, which a test imports. The scripts themselves are .mjs, which the
// typecheck reads without checking. relay/tsconfig.json scopes `types` to @cloudflare/workers-types
// only (full @types/node is not an option: its global fetch/Response collide with the Workers
// ambient types). Declaring these as importable modules keeps the global type scope clean.
interface NodeBuffer extends Uint8Array { toString(encoding?: string): string }
declare module "node:process" {
  const process: {
    argv: string[];
    env: Record<string, string | undefined>;
    exit(code?: number): never;
    on(event: string, listener: (...args: unknown[]) => void): void;
    cwd(): string;
  };
  export default process;
}
declare module "node:child_process" {
  // Narrow to two shapes: a captured, string-decoded run, and a raw one.
  export function execFileSync(
    file: string,
    args: string[],
    options: { encoding: "utf8"; cwd?: string; maxBuffer?: number },
  ): string;
  export function execFileSync(file: string, args: string[], options?: { cwd?: string }): NodeBuffer;
}
declare module "node:module" {
  // The tests resolve a dependency's files by package name, as the scripts that copy them do.
  export function createRequire(from: string | URL): { resolve(specifier: string): string };
}
