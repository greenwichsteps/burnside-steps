// Narrow ambient module declarations for the Node builtins the self-host adapter and the
// relay's own tests use. relay/tsconfig.json scopes `types` to @cloudflare/workers-types only
// (full @types/node's global fetch/Response collide with the Workers ambient types), so each
// node: builtin used here is declared as a narrow importable module. Web types (Request/Response/
// ReadableStream/Blob/crypto/URL) come from the Workers global scope and are shared with the
// imported handler.
//
// These signatures are deliberately narrower than real Node's. Widen one when a caller needs a
// shape Node genuinely supports; do not widen it to `any` to silence an error, since this file and
// scripts/node-builtins.d.ts (node:process, node:child_process) are the only things typechecking
// node: usage in relay.
declare module "node:fs" {
  export function existsSync(path: string | URL): boolean;
  export function readFileSync(path: string | URL, encoding: string): string;
  export function writeFileSync(path: string, data: string): void;
  export function createReadStream(path: string): import("node:stream").Readable;
  export function mkdirSync(path: string | URL, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function statSync(path: string): { mode: number; isFile(): boolean; isDirectory(): boolean; mtimeMs: number };
  // Node's Dirent. `parentPath` is the directory holding the entry (Node >=20.12; only relay's
  // tests read it, and they run on the workspace's Node); it replaced the deprecated `path`.
  export interface Dirent {
    name: string;
    parentPath: string;
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function readdirSync(path: string): string[];
  export function readdirSync(
    path: string | URL,
    options: { recursive?: boolean; withFileTypes: true },
  ): Dirent[];
}
declare module "node:fs/promises" {
  export interface FileHandle {
    writeFile(data: string | Uint8Array): Promise<void>;
    sync(): Promise<void>;
    close(): Promise<void>;
    // autoClose defaults true: the stream closes this handle on end/error.
    createReadStream(options?: { autoClose?: boolean }): import("node:stream").Readable;
  }
  export interface FileStat {
    isDirectory(): boolean;
    isFile(): boolean;
    mtimeMs: number;
    size: number;
  }
  export function open(path: string, flags: string, mode?: number): Promise<FileHandle>;
  // Test-only, but declared here with the rest: this shim exists because relay ships no
  // @types/node (Node globals collide with the Workers ambient types), so a test reaching for an
  // undeclared fs function fails typecheck rather than resolving to `any`.
  export function mkdtemp(prefix: string): Promise<string>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function writeFile(path: string, data: string | Uint8Array, options?: { mode?: number }): Promise<void>;
  export function readFile(path: string, encoding: string): Promise<string>;
  export function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  export function rename(oldPath: string, newPath: string): Promise<void>;
  export function unlink(path: string): Promise<void>;
  export function mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<void>;
  export function readdir(path: string): Promise<string[]>;
  export function stat(path: string): Promise<FileStat>;
  export function utimes(path: string, atime: Date | number, mtime: Date | number): Promise<void>;
}
declare module "node:path" {
  export function join(...parts: string[]): string;
  export function resolve(...parts: string[]): string;
  export function normalize(p: string): string;
  export function extname(p: string): string;
  export function dirname(p: string): string;
  export const sep: string;
  export function basename(p: string, suffix?: string): string;
  export function relative(from: string, to: string): string;
}
declare module "node:module" {
  export const builtinModules: readonly string[];
}
declare module "node:os" {
  export function tmpdir(): string;
}
declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}
declare module "node:stream" {
  export class Readable {
    static toWeb(readable: Readable): ReadableStream;
    static fromWeb(readableStream: ReadableStream): Readable;
    pipe<T>(destination: T): T;
    on(event: string, listener: (...args: unknown[]) => void): this;
    destroy(error?: Error): this;
  }
  export class Writable {
    on(event: string, listener: (...args: unknown[]) => void): this;
    destroy(error?: Error): this;
  }
}
declare module "node:http" {
  import { Readable, Writable } from "node:stream";
  export interface IncomingMessage extends Readable {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string };
  }
  export interface ServerResponse extends Writable {
    statusCode: number;
    /** False until the status line and headers reach the socket; after that they cannot change. */
    headersSent: boolean;
    setHeader(name: string, value: string): void;
    end(data?: string | Uint8Array): void;
  }
  export interface Server {
    listen(port: number, callback?: () => void): Server;
    close(callback?: () => void): void;
    address(): { port: number } | string | null;
  }
  export function createServer(listener: (req: IncomingMessage, res: ServerResponse) => void): Server;
}

// Only what the static compression path and its tests use.
declare module "node:zlib" {
  export const constants: { BROTLI_PARAM_QUALITY: number };
  export function brotliCompress(
    buf: Uint8Array,
    options: { params?: Record<number, number> },
    cb: (err: Error | null, result: Uint8Array<ArrayBuffer>) => void,
  ): void;
  export function gzip(
    buf: Uint8Array,
    options: { level?: number },
    cb: (err: Error | null, result: Uint8Array<ArrayBuffer>) => void,
  ): void;
  export function brotliDecompressSync(buf: Uint8Array): Uint8Array<ArrayBuffer>;
  export function gunzipSync(buf: Uint8Array): Uint8Array<ArrayBuffer>;
}
