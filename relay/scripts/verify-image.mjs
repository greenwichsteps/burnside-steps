// The image is an artifact like the npm package. Without this check the Dockerfile is built only
// by publish-image.yml on a v* tag, which IS the release, so a broken image is discovered
// mid-release, after the tag exists and after the version gate has passed.
//
// Everything here asserts against the BUILT IMAGE, never the Dockerfile. That is the same rule
// verify-pack.mjs follows, and it is why the bin's shebang is checked here: the image is the one
// channel where nothing else would catch it going missing.
//
// Scope: this builds and tests ONE platform, whatever `docker build` resolves for the host
// running it (linux/amd64 on the ubuntu-latest runner this actually runs on in CI).
// publish-image.yml builds and pushes BOTH linux/amd64 and linux/arm64, through buildx and QEMU,
// on the v* tag that IS the release.
//
// An arm64-only failure is therefore not caught here. It does not ship either: buildx writes the
// manifest list last, so a failed arm64 build aborts the whole push and no tag is ever published.
// Unreferenced amd64 blobs can reach the registry and nothing can pull them. The real cost is a v*
// tag existing for a version that has no image, fixed by correcting the build and re-tagging.
//
// Both platforms are not built here: QEMU-emulated arm64 would change the character of every CI
// run, and the relay bundles with esbuild and declares no runtime dependencies, so it carries no
// native code to break per-architecture.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createServer } from "node:net";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const TAG = "burnside-relay-verify:ci";
const PORT = 8792; // not 8791; verify-pack uses that and both may run on one machine
// A fixed name, not a captured `docker run -d` id. Cleanup below never depends on having
// successfully captured an id from a command that might itself have failed partway through, and
// every cleanup call is a `docker rm -f` by this same name, safe to call whether or not a
// container by that name currently exists.
const CONTAINER_NAME = "burnside-relay-verify-run";

// Generous: binding a loopback port is sub-millisecond when it works at all.
const PORT_PROBE_TIMEOUT_MS = 5_000;
// Covers the whole async phase (port probe, container start, the 30s readiness poll), which in a
// healthy run finishes in seconds. Deliberately below ci.yml's `timeout-minutes: 20` on this job,
// so the watchdog reports and cleans up rather than the runner killing the job silently.
const ASYNC_PHASE_BUDGET_MS = 3 * 60_000;
// Module scope so the top-level finally can clear it on every exit path.
let watchdog;

class VerifyImageFailure extends Error {}
const fail = (msg) => { throw new VerifyImageFailure(msg); };

const inImage = (args) =>
  execFileSync("docker", ["run", "--rm", "--entrypoint", "sh", TAG, "-c", args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

// Reused from verify-pack.mjs's own assertPortFree: a foreign process already on PORT would make
// the fetch checks below succeed against someone else's server, never touching the image under
// test. Even an image whose CMD exits at once would pass, if that server answers with the real
// widget bytes.
function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    // Every settle path below is a callback. If none of them fires, this promise never settles,
    // and because it is reached from a top-level `await`, a drained event loop makes Node exit
    // 13 with NO output while skipping the top-level finally, so the container and image leak
    // too. What would leave the probe unsettled is not known, so this bounds the failure rather
    // than claiming to have removed its cause.
    const timer = setTimeout(() => {
      probe.close();
      reject(new VerifyImageFailure(
        `the port ${port} probe did not settle within ${PORT_PROBE_TIMEOUT_MS}ms: neither ` +
          `"listening", "error", nor the close callback fired. Reported rather than left to exit ` +
          `silently`,
      ));
    }, PORT_PROBE_TIMEOUT_MS);
    const settle = (fn) => (arg) => { clearTimeout(timer); fn(arg); };
    const ok = settle(resolve);
    const no = settle(reject);
    probe.once("error", (err) => {
      if (err.code === "EADDRINUSE") {
        no(new VerifyImageFailure(
          `port ${port} is already in use; verify-image cannot tell a pass earned by the ` +
            `container under test from a pass earned by whatever else is listening on it`,
        ));
      } else {
        no(err);
      }
    });
    probe.once("listening", () => probe.close(() => ok()));
    probe.listen(port, "127.0.0.1");
  });
}

// Combined stdout+stderr, the same two streams `docker logs` interleaves to a terminal. Captured
// as diagnostics, not assertions: a container that crashed on boot is the likeliest real failure,
// and without them reports nothing but "never served" once the deadline expires.
function containerLogs(name) {
  const res = spawnSync("docker", ["logs", name], { encoding: "utf8" });
  const combined = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
  return combined || "(no output)";
}

function containerState(name) {
  try {
    const out = execFileSync(
      "docker",
      ["inspect", "-f", "{{.State.Running}} {{.State.ExitCode}}", name],
      { encoding: "utf8" },
    ).trim();
    const [running, exitCode] = out.split(" ");
    return { running: running === "true", exitCode };
  } catch {
    // Cannot inspect it (removed out from under us, or never existed); treat as not running
    // rather than assume a state this script has no evidence for.
    return { running: false, exitCode: "unknown" };
  }
}

// Idempotent by construction: `docker rm`/`rmi -f` on a name/tag that does not exist just fails,
// caught and ignored. Called from every exit path below, including the signal handlers, so a
// build interrupted mid-run or a Ctrl-C during the readiness wait cannot leave a container
// holding PORT, or the image, behind.
function removeContainer() {
  try { execFileSync("docker", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" }); } catch {}
}
function removeImage() {
  try { execFileSync("docker", ["rmi", "-f", TAG], { stdio: "ignore" }); } catch {}
}

// The build (several minutes) and the readiness wait (up to 30s) both take long enough that a
// Ctrl-C during either is a realistic action, not a hypothetical one. Node's default SIGINT
// disposition terminates the process immediately and skips every `finally` below; registering a
// handler here means the readiness wait's async loop (which yields on every fetch and every
// retry sleep, so a queued signal is handled promptly) always gets to run this cleanup before
// exiting, rather than leaving a running container and the built image behind it.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    removeContainer();
    removeImage();
    process.exit(1);
  });
}

async function main() {
  execFileSync("docker", ["build", "-t", TAG, "."], { cwd: repo, stdio: "inherit" });

  // Armed here, after the build, for two reasons. Everything above is execFileSync, which blocks
  // the thread and therefore cannot drain the event loop into the silent exit 13 this guards
  // against; and the build's duration is far too variable to put inside a fixed budget.
  //
  // The timer is the guard, not just the reporter: a pending timeout keeps a handle referenced,
  // so an unsettled await below can no longer empty the loop. Node stays alive to run this
  // handler, which names the failure and cleans up, instead of vanishing with exit 13 and no
  // output. That holds for any future await added below, not only the ones here today, which
  // matters because the trigger of that silent exit is unknown.
  watchdog = setTimeout(() => {
    console.error(
      `verify-image: the async phase exceeded ${ASYNC_PHASE_BUDGET_MS / 60_000} minutes with no ` +
        `result. Something after the build never settled.`,
    );
    removeContainer();
    removeImage();
    process.exit(1);
  }, ASYNC_PHASE_BUDGET_MS);

  // 1. The bin's shebang. Without one, dist/server.js breaks the documented global install with
  //    "line 1: //: is a directory". The image's CMD runs it through node, which hides exactly
  //    that, so read line 1 rather than trusting the CMD to work.
  const firstLine = inImage("head -1 dist/server.js").trim();
  if (firstLine !== "#!/usr/bin/env node") {
    fail(`dist/server.js line 1 is ${JSON.stringify(firstLine)}, not the shebang`);
  }

  // 2. The assets a self-hoster actually receives.
  for (const f of ["public/widget.js", "public/admin/index.html"]) {
    const size = Number(inImage(`stat -c %s ${f} 2>/dev/null || echo 0`).trim());
    if (!size) fail(`${f} is missing or empty in the image`);
  }

  // 2b. index.html being non-empty proves almost nothing: it is inert without the bundle and
  //     stylesheets it references, and unlike widget.js nothing downstream rescues it. The size
  //     check above is exactly the threshold class this script exists to delete.
  //
  //     For example, esbuild's outfile pointed at app.bundle.js while index.html still asks for
  //     /admin/app.js produces an image with a dead admin panel (a blank page, no script at
  //     all), and the size check alone passes.
  //
  //     Asset paths in the page are root-absolute and the server's root is public/, so
  //     "/admin/app.js" lives at "public/admin/app.js" in the image. Checked in one container
  //     rather than one per reference, because each inImage() call starts a fresh one.
  const adminHtml = inImage("cat public/admin/index.html");
  const refs = [...adminHtml.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((u) => u.startsWith("/") && !u.startsWith("//"));

  // A one-byte or placeholder index.html has no references at all, which the loop below would
  // read as "nothing missing". Fail on it here instead, so the empty case cannot pass vacuously.
  if (!refs.length) {
    fail("public/admin/index.html references no local assets, so it is not the built admin page");
  }

  // These come from our own build, so anything outside a plain path is unexpected. Refuse rather
  // than interpolate it into a shell command.
  const unsafe = refs.filter((u) => !/^[A-Za-z0-9._/-]+$/.test(u));
  if (unsafe.length) {
    fail(`public/admin/index.html references paths this check cannot verify safely: ${unsafe.join(", ")}`);
  }

  const missing = inImage(
    `for f in ${refs.map((u) => `public${u}`).join(" ")}; do [ -s "$f" ] || echo "$f"; done`,
  ).trim();
  if (missing) {
    fail(
      `public/admin/index.html references ${missing.split("\n").length} asset(s) missing or empty ` +
        `in the image, so the admin panel cannot render: ${missing.split("\n").join(", ")}`,
    );
  }

  // 3. The license, byte-identical to the repo's. An AGPL binary distribution carries its terms.
  const imageLicense = inImage("cat LICENSE");
  const repoLicense = readFileSync(join(repo, "LICENSE"), "utf8");
  if (imageLicense !== repoLicense) {
    fail(`LICENSE in the image (${imageLicense.length} bytes) differs from the repo's (${repoLicense.length})`);
  }

  // The relay's own pages use the design system's fallback stacks rather than its web fonts, so
  // no font file belongs in the image, and the run stage copies relay/public wholesale. The build
  // does not copy fonts, copy-assets.mjs prunes them, and .dockerignore excludes their paths; this
  // is the one check that inspects the ARTIFACT rather than an input to it.
  const fonts = inImage("find /app/public -type f \\( -name '*.woff2' -o -name '*.woff' -o -name '*.ttf' -o -name '*.otf' \\)").trim();
  if (fonts) {
    fail(`the image contains font files nothing loads: ${fonts.split("\n").join(", ")}`);
  }

  // 4. It serves the real widget, not just something. Same reasoning as verify-pack: a container
  //    that starts and answers one request can still be unusable. Three guards beyond that
  //    baseline:
  //      - the port must be free before anything binds it, or a stray process already on PORT
  //        can satisfy every check below without the container under test ever being contacted;
  //      - the container's own running state is checked before every attempt, so a crash-on-boot
  //        fails fast with `docker logs` attached, instead of a bare "never served" after the
  //        full 30s;
  //      - the served body is checked against BOTH the image's own copy (identity) AND known
  //        content markers, because identity alone is tautological for a bad build (below).

  // Clean up a container left behind by an earlier interrupted run of this same script (a crash,
  // or a signal that raced the handler above) before checking the port: otherwise our own
  // leftover would make assertPortFree see a conflict that isn't a stranger's.
  removeContainer();
  await assertPortFree(PORT);

  // encoding: "utf8", not stdio: "ignore". A failed start (bad ENTRYPOINT, port conflict Docker
  // itself catches, daemon rejecting the request) throws an Error whose .message is only
  // "Command failed: docker run -d ..." under "ignore" — the actual reason, docker's stderr
  // (e.g. `OCI runtime create failed: ... exec: "/nope": stat ...: no such file or directory`),
  // is discarded and never reaches the top-level handler that prints err.message.
  execFileSync("docker", [
    "run", "-d", "--name", CONTAINER_NAME, "-p", `${PORT}:8787`,
    "-e", `PUBLIC_BASE_URL=http://127.0.0.1:${PORT}`,
    TAG,
  ], { encoding: "utf8" });

  try {
    const deadline = Date.now() + 30_000;
    let lastError;
    while (Date.now() < deadline) {
      const state = containerState(CONTAINER_NAME);
      if (!state.running) {
        fail(`container exited (code ${state.exitCode}) before serving; logs:\n${containerLogs(CONTAINER_NAME)}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/widget.js`, { signal: AbortSignal.timeout(2000) });
        if (res.status !== 200) fail(`GET /widget.js returned ${res.status}, not 200`);
        const served = await res.text();

        // Identity: the served body must equal the image's own public/widget.js, read directly
        // from the image via `inImage`. This catches a wrong publicDir or a server serving from
        // somewhere else. It CANNOT catch a bad build: src/node/main.ts resolves publicDir as
        // "../public" relative to dist/server.js, i.e. the same /app/public this reads, so for a
        // build defect both sides are the same bytes on disk and the comparison is tautological.
        // With widget/build.mjs's entryPoints pointed at the wrong module, the image ships an
        // inert bundle and this check alone passes.
        const packed = inImage("cat public/widget.js");
        if (served !== packed) {
          fail(`served /widget.js is ${served.length} bytes, image's public/widget.js is ${packed.length}`);
        }

        // Content markers: the assertion that actually catches a bad build. Same three markers
        // verify-pack.mjs checks, same reasoning: a bundle without its own public contract (the
        // attributes and tag a self-hoster puts on their page) is inert wherever it came from.
        for (const marker of ["data-project", "data-relay", "burnside-steps"]) {
          if (!served.includes(marker)) {
            fail(`served /widget.js (${served.length} bytes) does not contain ${marker}, so it is not the real widget bundle however it got there`);
          }
        }

        console.log("verify-image: OK, image complete and the container serves the real widget bundle");
        return;
      } catch (err) {
        if (err instanceof VerifyImageFailure) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    fail(`container never served within 30s (last attempt: ${lastError?.message ?? "unknown"}); logs:\n${containerLogs(CONTAINER_NAME)}`);
  } finally {
    removeContainer();
  }
}

try {
  await main();
} catch (err) {
  // Matches verify-pack.mjs: a VerifyImageFailure is an artifact finding, printed as a plain
  // one-line `verify-image: <reason>`. Anything else is a bug in this script or an unexpected
  // docker/fetch failure, printed with its full stack so the two are never confused with each
  // other. process.exitCode, not process.exit(), so the finally below still runs: process.exit()
  // terminates immediately and would skip the container/image cleanup.
  if (err instanceof VerifyImageFailure) {
    console.error(`verify-image: ${err.message}`);
  } else {
    console.error("verify-image: unexpected failure");
    console.error(err);
  }
  process.exitCode = 1;
} finally {
  // Before the cleanup, and unconditional: a live timer would hold the process open for the rest
  // of its budget after an otherwise successful run.
  clearTimeout(watchdog);
  removeContainer();
  removeImage();
}
