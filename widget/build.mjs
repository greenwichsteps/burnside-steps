import { build } from "esbuild";
import { readFileSync, writeFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const version = pkg.version;

/**
 * What identifies a build.
 *
 * Each report carries the build that sent it (`reported` in widget-manifest.json, which
 * docs/widget-reference.mdx documents), and with a single rolling URL nothing else can answer
 * "which build produced this report". The package version cannot: it is bumped by hand, and stays
 * put across changes to widget/src.
 *
 * Derived from the bundle rather than from `git rev-parse`. Three reasons, in order of how much
 * they matter:
 *
 *   - The Docker and npm builds have no git. A fallback there would mean the artifact people
 *     actually install is the one carrying the useless value.
 *   - A commit that did not change widget/src would still change the id, so every deployment would
 *     retire the pinned URL and serve a build indistinguishable from the last one under a new name.
 *     The id has to change when, and only when, the widget does.
 *   - Nothing has to remember to bump anything.
 */
export function buildId(bundle, notices) {
  // Both halves, because the notices are prepended to the file that ships: a dependency whose
  // license text changed ships different bytes and is a different build. The separator keeps
  // ("ab", "c") and ("a", "bc") apart.
  return createHash("sha256").update(bundle).update(" ").update(notices).digest("hex").slice(0, 8);
}

let tmpSeq = 0;

/**
 * The temp name for a destination. The PID is in it so a later build can tell its own in-flight
 * file from one abandoned by a process that is gone. See pruneStale.
 */
export function tempName(basename) {
  return `${basename}.${process.pid}.${tmpSeq++}.tmp`;
}

/**
 * Publish an artifact by replacing it, never by rewriting it in place.
 *
 * `pnpm -r test` runs sibling packages in parallel, more than one of them invokes this build, and
 * it writes into relay/public. One of them can read widget-manifest.json while another build is
 * rewriting it: "Unexpected end of JSON input". writeFileSync truncates the destination first, so
 * there is a moment when the published file is empty or half-written.
 *
 * rename(2) has no such moment. The temp file must be in the SAME directory, or it is a different
 * filesystem and Node raises EXDEV -- which is also why the name is derived from the destination
 * rather than put in a temp dir.
 */
export function writeAtomic(url, data) {
  const tmp = new URL(tempName(url.pathname.split("/").pop()), url);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, url);
  } catch (err) {
    // A half-written temp file left in a published directory would be shipped by the Docker and
    // npm packaging, which copy relay/public wholesale.
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Semver build metadata, so the reported value stays a legal version string. */
export function reportedVersion(v, id) {
  return `${v}+${id}`;
}

// Pass one exists only to be hashed, so the value it carries never reaches anybody. Kept obviously
// wrong rather than plausible: if a bug ever ships it, it should be unmistakable in an issue.
export const PLACEHOLDER = "0.0.0+placeholder";

/** @type {(reported: string) => import("esbuild").BuildOptions} */
export const bundleOptions = (reported) => ({
  entryPoints: ["src/index.ts"],
  // outdir rather than outfile, because there is more than one output:
  // snapdom is loaded by a dynamic import in capture.ts and esbuild splits it into its own chunk.
  // Every page load of every customer site fetches only the widget itself; snapdom, most of the
  // bytes, is fetched only when somebody presses the camera button.
  //
  // format: "esm" is not a preference, it is the requirement -- esbuild only supports `splitting`
  // for esm, and without splitting a dynamic import is inlined and nothing is deferred. That is
  // what makes the documented snippet `type="module"`.
  outdir: "../relay/public",
  entryNames: "widget",
  // Named rather than left to esbuild's default so pruneStale, the _headers CORS rule and the
  // manifest can all match one predictable prefix. The hash is esbuild's, over the chunk's
  // contents, so a chunk name is already immutable by construction.
  chunkNames: "widget-chunk-[hash]",
  bundle: true,
  format: "esm",
  splitting: true,
  minify: true,
  target: ["es2020"],
  define: { __WIDGET_VERSION__: JSON.stringify(reported) },
  // Kept as "none" deliberately, and the banner below is what carries attribution. "eof" is a
  // no-op here: esbuild only preserves comments it recognizes as legal (`//!`, `/*!`, `@license`,
  // `@preserve`), and snapdom's dist files contain none. Switching to it would look like a fix and
  // ship identical bytes.
  legalComments: "none",
  // Needed to know WHAT was bundled, which is what has to be attributed. Reading package.json's
  // dependency list instead would attribute what we declared rather than what shipped.
  metafile: true,
});

// snapdom is MIT, and MIT requires its copyright and permission notice to travel with "all copies
// or substantial portions of the Software". The widget's files are what every relay serves into
// third-party pages, and they carry snapdom's code.
//
// Derived from the metafile rather than from package.json, so a transitive dependency that gets
// bundled is attributed too, and prepended to the file rather than passed as esbuild's `banner`
// because the banner would have to be known before the build that tells us what to attribute.
// Prepending here also means the hash and SRI below are computed over the final bytes, which is
// the only version that is ever served.
function bundledPackageRoots(metafile) {
  const roots = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const abs = resolve(process.cwd(), input);
    const i = abs.lastIndexOf("/node_modules/");
    if (i === -1) continue; // our own source
    const rest = abs.slice(i + "/node_modules/".length).split("/");
    const name = rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
    roots.set(name, join(abs.slice(0, i), "node_modules", name));
  }
  return roots;
}

export function noticesFor(metafile) {
  const notices = [];
  for (const [name, root] of [...bundledPackageRoots(metafile)].sort()) {
    const licenseFile = readdirSync(root).find((f) => /^licen[cs]e/i.test(f));
    const meta = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (!licenseFile) {
      // Not a warning to be skimmed past: shipping third-party code with no discoverable terms into
      // somebody else's page is the problem this exists to prevent.
      throw new Error(`${name} is bundled into widget.js but ships no LICENSE file; its terms cannot be reproduced. Vendor the notice by hand or drop the dependency.`);
    }
    notices.push(`${name} ${meta.version} (${meta.license ?? "see below"})\n\n${readFileSync(join(root, licenseFile), "utf8").trim()}`);
  }
  return notices.join("\n\n");
}

/**
 * Everything in the output directory this build has made obsolete.
 *
 * Previous PINNED builds: relay/public is gitignored, so a working tree accumulates one per
 * distinct output, and both the Docker image and the npm tarball copy the directory wholesale, so
 * a developer's machine would otherwise ship a different set of files than CI does. One pinned
 * build per deployment is also the honest shape: see the retention note in
 * docs/widget-reference.mdx.
 *
 * And ABANDONED TEMP FILES. writeAtomic cleans up after an error it can catch; it cannot clean up
 * after the process being killed, and a build interrupted between the write and the rename leaves
 * its temp behind, in relay/public -- which is to say, in what the next `docker build` would
 * package.
 *
 * A temp belonging to a LIVE process is left alone: that is a concurrent build's in-flight file,
 * and deleting it would make its rename fail. Telling the two apart is the entire reason the pid
 * is in the name.
 */
export function pruneStale(out, pinned, current = []) {
  for (const f of readdirSync(out)) {
    // `current` is the chunks this build just published. Without it this pattern
    // matches widget-chunk-*.js too and deletes the files widget.js imports, moments after writing
    // them: the same broken artifact splitOutputs prevents (an entry importing a chunk that isn't
    // there), reached from the other end.
    if (/^widget-[\w.-]+\.js$/.test(f) && f !== pinned && !current.includes(f)) {
      rmSync(new URL(f, out), { force: true });
      continue;
    }
    const tmp = /\.(\d+)\.\d+\.tmp$/.exec(f);
    if (tmp && !isRunning(Number(tmp[1]))) rmSync(new URL(f, out), { force: true });
  }
}

/** Signal 0 checks for a process without touching it: it throws ESRCH when there is none. */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means it exists and belongs to somebody else, which still counts as running.
    return e?.code === "EPERM";
  }
}

/**
 * The entry among a build's outputs, and the chunks beside it.
 *
 * With splitting there are three outputs and `outputFiles` has no documented order. Writing only
 * element zero would publish a widget.js that imports a chunk which was never written. It builds,
 * it prints success, and the widget 404s on its own code the first time anyone presses the camera
 * button.
 */
export function splitOutputs(outputFiles) {
  const entry = outputFiles.find((f) => f.path.endsWith("/widget.js"));
  if (!entry) throw new Error("no widget.js among the build outputs; entryNames changed?");
  return { entry, chunks: outputFiles.filter((f) => f !== entry) };
}

/** Stable across runs and across `outputFiles` ordering, which is not documented. */
export function digestOf(outputFiles, notices) {
  const h = createHash("sha256");
  for (const f of [...outputFiles].sort((a, b) => a.path.localeCompare(b.path))) {
    h.update(f.path.split("/").pop()).update(" ").update(f.text).update(" ");
  }
  return h.update(notices).digest("hex").slice(0, 8);
}

export async function buildWidget() {
  // Two passes, because the id is a digest of the build and the build has to carry the id. The
  // first produces the bytes to hash; the second is the same build with the answer stamped in.
  // The alternative -- substituting the value into the minified output of a single pass -- is
  // string surgery on generated code, whose failure mode is a corrupted artifact that still looks
  // like JavaScript. A second esbuild run costs about a hundred milliseconds and cannot do that.
  //
  // Both passes stay in memory (`write: false`). Letting esbuild write would put the first pass's
  // PLACEHOLDER at the published path for the length of the second build, where a parallel
  // package's test could read it -- a longer-lived version of the window writeAtomic closes.
  const first = await build({ ...bundleOptions(PLACEHOLDER), write: false });
  const notices = noticesFor(first.metafile);
  const id = digestOf(first.outputFiles, notices);
  const reported = reportedVersion(version, id);
  const second = await build({ ...bundleOptions(reported), write: false });

  const banner = `/*!\n * Burnside Steps feedback widget ${reported}\n *\n * Bundled third-party code, reproduced with the notices their licenses require:\n *\n${
    notices.split("\n").map((l) => ` * ${l}`.trimEnd()).join("\n")
  }\n */\n`;

  // The notice goes on EVERY output, not just the entry. MIT requires the copyright and
  // permission notice to travel with "all copies or substantial portions of the Software", and
  // with splitting snapdom's code is in the chunk rather than the entry -- so a banner on the
  // entry alone would attribute a file that does not contain what is being attributed, while the
  // file that does contain it ships bare.
  const { entry, chunks } = splitOutputs(second.outputFiles);
  const out = new URL("../relay/public/", import.meta.url);
  const named = [entry, ...chunks].map((f) => ({
    name: f.path.split("/").pop(),
    bytes: Buffer.from(banner + f.text, "utf8"),
  }));

  // Two artifacts, because they make opposite promises.
  //
  // widget.js is ROLLING: every existing embed points at it, its bytes change on every deploy, and
  // it is served short-cached with revalidation so a security fix reaches installed browsers.
  //
  // widget-<version>.<hash>.js is PINNED, and content-addressed rather than version-named on
  // purpose. A version-named file would be overwritten by any build that forgot to bump, which is
  // exactly the failure `immutable` cannot survive.
  //
  // The chunks need no pinned twin: esbuild already names them by a hash of their contents, so a
  // chunk name is immutable by construction and the pinned entry imports the same one the rolling
  // entry does.
  const entryBytes = named[0].bytes;
  const hash = createHash("sha256").update(entryBytes).digest("hex").slice(0, 8);
  const pinned = `widget-${version}.${hash}.js`;

  for (const { name, bytes } of named) writeAtomic(new URL(name, out), bytes);
  writeAtomic(new URL(pinned, out), entryBytes);

  // Pruned AFTER everything is published, not before: a parallel build writing the same bytes under
  // the same name would otherwise have its file deleted out from under a reader between the steps.
  pruneStale(out, pinned, named.map((n) => n.name));

  // The SRI hash is PUBLISHED, not applied. The default snippet loads cross-origin, so an integrity
  // attribute would also need crossorigin="anonymous" and an Access-Control-Allow-Origin on the
  // asset -- and adding integrity without both makes the script fail to load on every customer page.
  // Publishing it lets an operator opt in with the CORS requirement documented beside it.
  //
  // Only the entry has one. A module's sub-imports cannot carry integrity attributes at all, so
  // publishing a hash for a chunk would suggest a guarantee the platform cannot give.
  const integrity = `sha384-${createHash("sha384").update(entryBytes).digest("base64")}`;
  writeAtomic(
    new URL("widget-manifest.json", out),
    JSON.stringify({
      version, build: id, reported, rolling: "widget.js", pinned, integrity,
      // Listed so a deployment can tell which files belong to the current build, and so anything
      // mirroring the widget knows the entry is not self-contained.
      chunks: named.slice(1).map((n) => n.name),
    }, null, 2) + "\n",
  );

  console.log(`Built widget.js, ${pinned} and ${chunks.length} chunk(s) (reporting ${reported})`);
  return { version, build: id, reported, pinned, integrity, chunks: named.slice(1).map((n) => n.name) };
}

// Importable for its helpers without running a build. Same guard as relay/scripts/copy-assets.mjs.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildWidget();
}
