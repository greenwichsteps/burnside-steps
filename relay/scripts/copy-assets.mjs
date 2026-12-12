import { copyFileSync, mkdirSync, existsSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { widgetHeaderRules } from "./widget-headers.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { dirname } from "node:path";

// Framing + sniffing protection for the Cloudflare Workers Assets deployment (self-host node uses
// serveStatic's headers instead). The widget's cache split is written by widget-headers.mjs.
//
// The split is the same one relay/src/node/static.ts makes for the self-host, and for the same
// reason: `immutable` is a promise about a URL. widget.js is rolling -- its bytes change under a
// stable name on every deploy -- so promising a year of no revalidation there means a security fix
// never reaches an already-installed browser. Only the content-addressed name can keep that promise.
export const HEADERS = [
  "/*",
  "  X-Frame-Options: DENY",
  "  X-Content-Type-Options: nosniff",
  // Everything is same-origin: no page the relay serves loads a script, stylesheet, font or image
  // from another host, so 'self' costs nothing and an injected string cannot execute. The admin
  // panel builds every screen by concatenating into innerHTML, on pages holding a session cookie,
  // and this is the only control that does not depend on every one of those sinks remembering
  // something.
  //
  // 'unsafe-inline' for STYLE only, and knowingly: inline style attributes are used throughout and
  // cannot be hashed. An inline style cannot execute; an inline script can, and none are allowed.
  //
  // Referrer-Policy and Permissions-Policy ride along, as in relay/src/node/static.ts and the
  // Worker's own responses (relay/src/index.ts).
  "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "  Referrer-Policy: strict-origin-when-cross-origin",
  "  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "",
  "",
].join("\n");

/**
 * The whole `_headers` file: the security headers above, then the widget's cache and CORS rules for
 * the files `manifest` names (widget-headers.mjs: by exact name, so a 404 is never kept
 * for a year). Null when the widget has not been built writes no long-lived rule.
 */
export function headersFor(manifest) {
  return HEADERS + widgetHeaderRules(manifest);
}

// Design-system assets come from the published @greenwichsteps/design-system package
// (its committed dist/).
const require = createRequire(import.meta.url);
const dsDist = pathToFileURL(dirname(require.resolve("@greenwichsteps/design-system/tokens.css")) + "/");

// A self-hoster's own tab icon. The status page and the admin link /favicon.svg rather than our
// identity path, so one file decides it: ours by default, or relay/branding/favicon.svg when the
// operator adds one -- the route for a Cloudflare Workers fork, which owns its repo and has no
// DATA_DIR. (Node deployments can also swap it at runtime; see the Node server.) `exists` is a
// parameter so the choice is testable without touching the disk.
export const FAVICON_OVERRIDE = new URL("../branding/favicon.svg", import.meta.url);
export function faviconSource(exists = (u) => existsSync(fileURLToPath(u))) {
  return exists(FAVICON_OVERRIDE) ? FAVICON_OVERRIDE : new URL("identity/burnside/icon.svg", dsDist);
}

// Static assets copied into relay/public/ (gitignored) at build time.
//
// Deployed relays serve relay/public/ at their operator's own domain, so the
// default must not be the demo page: it pulls a third-party image, throws a
// console error on purpose, and points at a project id that does not exist on
// their relay. The demo is still what you want locally, hence --demo, which
// only the root `dev` scripts pass.
export function assetsFor(demo, exists) {
  const root = demo
    ? [{ src: "../../widget/demo/index.html", dest: "../public/index.html" }]
    : [{ src: "../static/index.html", dest: "../public/index.html" }];

  return [
    ...root,
    { src: new URL("tokens.css", dsDist), dest: "../public/tokens.css" },
    // fonts.css and fonts/ are deliberately NOT copied. See prunedFor below.
    { src: new URL("ui.css", dsDist), dest: "../public/ui.css" },
    { src: new URL("themes/burnside.css", dsDist), dest: "../public/themes/burnside.css" },
    // The admin follows the OS's dark setting, and the kit's dark theme is this file.
    { src: new URL("themes/dark.css", dsDist), dest: "../public/themes/dark.css" },
    { src: faviconSource(exists), dest: "../public/favicon.svg" },
  ];
}

// Removed after every copy, in both modes. relay/public/ is gitignored and never cleared, and the
// Docker build and the npm package ("public" in relay/package.json's files) both take it as it
// stands, so a file nothing builds would ship if it were left there.
//
// fonts.css and fonts/: the relay's own pages use the design system's fallback stacks from
// tokens.css (Georgia / system-ui) rather than its web fonts, so nothing on a relay loads a font
// file, and none belongs in the image or the package. .dockerignore excludes both paths too.
export function prunedFor() {
  return ["../public/fonts.css", "../public/fonts/"];
}

export function copyAll(demo = false) {
  const assets = assetsFor(demo);
  for (const { src, dest } of assets) {
    const from = src instanceof URL ? src : new URL(src, import.meta.url);
    const to = new URL(dest, import.meta.url);
    mkdirSync(dirname(fileURLToPath(to)), { recursive: true });
    copyFileSync(from, to);
  }
  for (const dest of prunedFor()) {
    rmSync(new URL(dest, import.meta.url), { force: true, recursive: true });
  }
  // identity/ is copied file-by-file rather than recursed, and only for what a
  // relay page actually links: admin/index.html needs icon.svg for its favicon.
  // Every deployed relay serves relay/public/ at the operator's own domain and
  // ships it in the Docker image, so recursing the whole identity/ tree (the
  // og:image, github-social.png, placeholders) would push marketing
  // material nothing on this relay references onto every operator's domain.
  // Extend this list only when a relay page adds a new identity reference
  // (relay/test/identity-copied.spec.ts enforces it).
  copyFileIfPresent(dsDist, "identity/burnside/icon.svg", "../public/identity/burnside/icon.svg");
  // The first-run wizard's header mark, as the PINNED pair rather than the self-inverting master:
  // the master follows the OS, not the page's data-theme, so it cannot be trusted to match the
  // theme the admin is actually in. -light is dark ink for the light theme, -dark is light ink for
  // the dark one; admin/styles.css shows one.
  copyFileIfPresent(dsDist, "identity/burnside/wordmark-short-light.svg", "../public/identity/burnside/wordmark-short-light.svg");
  copyFileIfPresent(dsDist, "identity/burnside/wordmark-short-dark.svg", "../public/identity/burnside/wordmark-short-dark.svg");
  const manifestFile = new URL("../public/widget-manifest.json", import.meta.url);
  const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : null;
  writeFileSync(new URL("../public/_headers", import.meta.url), headersFor(manifest));
  console.log(`Copied ${assets.length} assets → relay/public/ (gitignored)${demo ? " [demo]" : ""}`);
}

function copyFileIfPresent(srcBase, srcRel, destRel) {
  const src = new URL(srcRel, srcBase);
  if (!existsSync(src)) return;
  const dest = new URL(destRel, import.meta.url);
  mkdirSync(dirname(fileURLToPath(dest)), { recursive: true });
  copyFileSync(src, dest);
}

/**
 * `pnpm dev:review` puts the widget on the admin dashboard itself, so its wording can be
 * reviewed where it sits: pin a line, say what it should say, and it files like any other report.
 * Local only: --review is passed by that one root script, the admin build rewrites index.html on
 * every build, and nothing that deploys passes it. The project is seeded by seed-dev-kv.mjs.
 */
export const REVIEW_PROJECT = "copy-review";
export function withReviewWidget(html) {
  if (html.split("</body>").length !== 2) throw new Error("copy-assets --review: expected exactly one </body> in admin/index.html");
  const tag = `<script src="/widget.js" type="module" data-project="${REVIEW_PROJECT}" data-mode="on"></script>`;
  return html.replace("</body>", `${tag}</body>`);
}

// Only copy when run directly (`node copy-assets.mjs`), not when imported by tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  copyAll(process.argv.includes("--demo"));
  if (process.argv.includes("--review")) {
    const page = new URL("../public/admin/index.html", import.meta.url);
    writeFileSync(page, withReviewWidget(readFileSync(page, "utf8")));
    console.log("Review mode: the widget is on the admin dashboard, filing to project copy-review");
  }
}
