// Proves the PACKED TARBALL is correct, which the working tree cannot: `npm pack --dry-run` on a
// developer machine looks healthy purely because a build has been run there. So this refuses to
// run where dist/ or public/ already hold output, rather than reporting a pass it did not earn.
//
// CI is the natural home: actions/checkout gives a tree with committed files only.
import { existsSync, readdirSync, mkdtempSync, rmSync, chmodSync, readFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const relay = fileURLToPath(new URL("../", import.meta.url));

// A distinct type for "the check found a real problem", so the top-level handler below can print
// a plain `verify-pack: <reason>` line for those and the raw error for anything unexpected. Also
// what lets `fail()` be called safely from deep inside a `try`: throwing unwinds normally through
// any enclosing `finally`, where calling `process.exit()` directly would skip it and leak the
// temp directory on every failure.
class VerifyPackFailure extends Error {}
const fail = (msg) => { throw new VerifyPackFailure(msg); };

async function main() {
  // Refuse rather than mislead. public/ legitimately holds the tracked .gitkeep sentinel, so
  // "clean" means nothing else.
  if (existsSync(join(relay, "dist"))) fail("relay/dist exists; run this on a clean checkout or in CI");
  const pub = join(relay, "public");
  if (existsSync(pub)) {
    const stray = readdirSync(pub).filter((f) => f !== ".gitkeep");
    if (stray.length) fail(`relay/public holds build output (${stray.join(", ")}); run this on a clean checkout or in CI`);
  }

  const out = mkdtempSync(join(tmpdir(), "verify-pack-"));
  try {
    // `npm pack` runs prepack first. That is the whole point: it exercises the hook.
    const packOut = execFileSync("npm", ["pack", "--pack-destination", out], { cwd: relay, encoding: "utf8" }).trim();
    // The created filename is the LAST line of stdout: prepack's own build steps (widget/admin
    // builds, copy-assets, build-node) log their progress to stdout ahead of it, so `.trim()` alone
    // leaves that build noise in the value. npm documents no stdout format for `pack` to rely on
    // instead; `--json` is the documented machine-readable path, but prepack's own console output
    // still precedes that JSON too, so it would not sidestep this. "Last line" is instead a
    // property of npm's pack.js rather than a documented format, worth re-checking if a future
    // npm major changes how it writes to stdout.
    const tgz = packOut.split("\n").pop();
    execFileSync("tar", ["xzf", join(out, tgz), "-C", out]);

    const pkgDir = join(out, "package");
    const required = [
      "dist/server.js",          // the bin target
      "public/widget.js",        // the widget a self-hoster installs
      "public/admin/index.html", // the admin panel that claims the relay
      "src/index.ts",            // AGPL source, and what the exports map resolves against
      "LICENSE",
      "README.md",
    ];
    const missing = required.filter((f) => !existsSync(join(pkgDir, f)));
    if (missing.length) fail(`tarball is missing: ${missing.join(", ")}`);

    // The relay's own pages use the design system's fallback stacks rather than its web fonts, so
    // no font file belongs in the package, and package.json lists "public" in files: anything left
    // in relay/public is published. copy-assets.mjs prunes fonts, but relay/public is gitignored --
    // so the only thing that can prove they are absent from the ARTIFACT is a check on the artifact.
    const fontFiles = execFileSync("find", [pkgDir, "-name", "*.woff2", "-o", "-name", "*.woff", "-o", "-name", "*.ttf", "-o", "-name", "*.otf"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map((f) => f.slice(pkgDir.length + 1));
    if (fontFiles.length) fail(`tarball contains font files nothing loads: ${fontFiles.join(", ")}`);

    await verifyBinServes(pkgDir, out);

    console.log("verify-pack: OK, tarball complete and the bin serves");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// Covers this script's whole async phase. main() above is execFileSync throughout (npm pack, tar),
// which blocks the thread and cannot drain the event loop, so the budget only needs to cover what
// happens from here: the port probe, the spawned bin, and the 15s readiness poll.
const ASYNC_PHASE_BUDGET_MS = 3 * 60_000;
// Module scope so the top-level handler can clear it on every exit path.
let watchdog;

// Existence is not startability, and running it via `node dist/server.js` would not prove
// startability either: that bypasses the shebang entirely, which is exactly how a missing
// shebang goes unnoticed. After `npm install`, npm's bin-links makes dist/server.js directly
// executable and the shell resolves the interpreter from its own first line, so this chmods the
// extracted file and runs it as a program, the same way an installer would, not through `node`.
async function verifyBinServes(pkgDir, out) {
  // A pending timer keeps a handle referenced, so an unsettled await below cannot empty the loop
  // and trigger Node's silent exit 13. The process survives to run this handler and name the
  // failure. Applies to any await added here later, not just today's.
  watchdog = setTimeout(() => {
    console.error(`verify-pack: the async phase exceeded ${ASYNC_PHASE_BUDGET_MS / 60_000} minutes with no result. Something after the pack never settled.`);
    process.exit(1);
  }, ASYNC_PHASE_BUDGET_MS);

  const port = 8791;
  const binPath = join(pkgDir, "dist/server.js");
  chmodSync(binPath, 0o755);

  // A foreign process already on this port would make the fetch below succeed against someone
  // else's server, and this check would report a pass it did not earn. Refuse before spawning
  // rather than trust a response that might not be the packed server's.
  await assertPortFree(port);

  // A missing shebang doesn't always surface as an async "error" event: on Darwin spawn() throws
  // ENOEXEC synchronously instead, before there is a child to attach listeners to.
  // Catch both shapes so a broken bin always reads as a `verify-pack:` line, never a raw stack.
  let child;
  try {
    child = spawn(binPath, [], {
      env: { ...process.env, PORT: String(port), DATA_DIR: join(out, "data") },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    fail(`bin failed to start: ${err.message}`);
  }
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { stderr += d; });
  let spawnError = null;
  child.once("error", (err) => { spawnError = err; });
  const diagnostics = () => `stdout: ${stdout.trim() || "(empty)"}; stderr: ${stderr.trim() || "(empty)"}`;

  try {
    // Bounded in real wall-clock time, not just attempt count. A server that accepts the TCP
    // connection and never responds leaves a bare `fetch` pending for undici's ~300s headers
    // timeout, so a retry loop bounded only by attempt count can run for roughly 100 minutes.
    // The per-attempt signal and this deadline bound both a hung connection and a hung retry loop.
    const deadline = Date.now() + 15_000;
    let lastError;
    while (Date.now() < deadline) {
      if (spawnError) fail(`bin failed to start: ${spawnError.message}`);
      if (child.exitCode !== null) fail(`bin exited early (code ${child.exitCode}); ${diagnostics()}`);
      try {
        // Any HTTP response proves the process serves, not what it serves. A 405 for an unknown
        // project is the correct answer (/api/gate requires POST) and still proves it.
        await fetch(`http://127.0.0.1:${port}/api/gate?project=nope`, { signal: AbortSignal.timeout(2000) });
        // Best effort, not airtight: catches the packed server crashing right after answering
        // the one request this check watched for, which the earlier port check cannot see.
        if (child.exitCode !== null) fail(`bin exited immediately after responding; ${diagnostics()}`);

        // The API answering is one step short of the documented path: a self-hoster's browser
        // requests /widget.js, not /api/gate, and a packed bin can start and answer a request
        // while still being unusable.
        //
        // TWO checks, because either alone is defeated by a defect the other catches.
        //
        // (a) Serving path. The body must be the packed file. This catches a wrong publicDir or
        //     a server serving from somewhere else. It CANNOT catch a bad build, and saying so
        //     matters: src/node/main.ts resolves publicDir as "../public" relative to
        //     dist/server.js, which is pkgDir/public, the very file read below. For a build
        //     defect the two sides are the same bytes on disk and the comparison is tautological:
        //     on its own it passes while serving a wrong-entrypoint bundle.
        //
        // (b) Content. The packed file must be the real widget. A size threshold proves little: a
        //     widget rebuilt from the wrong entry point is still a non-empty file, and contains
        //     none of these markers.
        //     These three are the widget's own public contract, the attributes and tag a
        //     self-hoster puts on their page, so a bundle without them is inert wherever it came
        //     from. This is the assertion that actually catches a bad build.
        const widget = await fetch(`http://127.0.0.1:${port}/widget.js`, { signal: AbortSignal.timeout(2000) });
        if (widget.status !== 200) fail(`GET /widget.js returned ${widget.status}, not 200; ${diagnostics()}`);
        const body = await widget.text();

        const packed = readFileSync(join(pkgDir, "public/widget.js"), "utf8");
        if (body !== packed) {
          fail(
            `GET /widget.js served ${body.length} bytes, but the tarball's public/widget.js is ` +
              `${packed.length} bytes; the running server is not serving the packed asset; ${diagnostics()}`,
          );
        }

        for (const marker of ["data-project", "data-relay", "burnside-steps"]) {
          if (!body.includes(marker)) {
            fail(
              `the served widget (${body.length} bytes) does not contain ${marker}, so it is not ` +
                `the real widget bundle however it got there; ${diagnostics()}`,
            );
          }
        }

        return;
      } catch (err) {
        // Matches verify-image.mjs's retry loop. Without this, a VerifyPackFailure thrown by any
        // fail() above (identity, markers) is caught here like a transient fetch error and retried
        // for the full 15s, then reported as "bin never served within 15s (last attempt: <the real
        // reason>)" -- the deadline message names the wrong failure and burns the deadline, even
        // though the bin served on the very first attempt. Rethrow immediately so a real finding
        // fails fast with its own message instead.
        if (err instanceof VerifyPackFailure) throw err;
        lastError = err;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    fail(`bin never served within 15s (last attempt: ${lastError?.message ?? "unknown"}); ${diagnostics()}`);
  } finally {
    child.kill();
  }
}

// Generous: binding a loopback port is sub-millisecond when it works at all.
const PORT_PROBE_TIMEOUT_MS = 5_000;

function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    // Same guard, same reason, as verify-image.mjs. Every settle path below is a callback, so if
    // none fires this promise never settles, and from a top-level await a drained event loop makes
    // Node exit 13 with NO output. The trigger is unknown, so this bounds the failure rather than
    // claiming to have removed its cause.
    const timer = setTimeout(() => {
      probe.close();
      reject(new VerifyPackFailure(`the port ${port} probe did not settle within ${PORT_PROBE_TIMEOUT_MS}ms: neither "listening", "error", nor the close callback fired. Reported rather than left to exit silently`));
    }, PORT_PROBE_TIMEOUT_MS);
    const settle = (fn) => (arg) => { clearTimeout(timer); fn(arg); };
    const ok = settle(resolve);
    const no = settle(reject);
    probe.once("error", (err) => {
      if (err.code === "EADDRINUSE") {
        no(new VerifyPackFailure(`port ${port} is already in use; verify-pack cannot tell a pass earned by the packed server from a pass earned by whatever else is listening on it`));
      } else {
        no(err);
      }
    });
    probe.once("listening", () => probe.close(() => ok()));
    probe.listen(port, "127.0.0.1");
  });
}

try {
  await main();
} catch (err) {
  if (err instanceof VerifyPackFailure) {
    console.error(`verify-pack: ${err.message}`);
  } else {
    console.error("verify-pack: unexpected failure");
    console.error(err);
  }
  process.exit(1);
} finally {
  // Unconditional: a live timer would hold the process open for the rest of its budget after an
  // otherwise successful run. (The catch above exits first on the failure path; that is fine, and
  // a deliberate divergence from verify-image, whose cleanup needs the finally.)
  clearTimeout(watchdog);
}
