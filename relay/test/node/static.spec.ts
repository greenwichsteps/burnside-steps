import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serveStatic } from "../../src/node/static";

// The escape target has to EXIST for a traversal test to mean anything. In a bare mkdtemp
// directory, `/../secret` resolves to a path where nothing is, and the 404 comes from stat()
// failing rather than from the containment check in src/node/static.ts -- which makes the
// assertion unfalsifiable: replacing that check with `if (false)` would leave every test green
// while a direct probe returned 200 and the file's contents, pre-auth, on every self-hosted relay
// and inside the published image.
//
// So: a sandbox with the served root INSIDE it and real decoys beside it.
//
//   sandbox/
//     public/        <- the served root
//     secret         <- decoy, one level up
//     publicX/secret <- decoy in a sibling whose name starts with the served root's name
const DECOY = "TOP SECRET: if you can read this, containment failed";

let sandbox: string;
let pub: string;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "bs-"));
  pub = join(sandbox, "public");
  mkdirSync(pub);
  writeFileSync(join(sandbox, "secret"), DECOY);
  // A sibling sharing the served root's name as a PREFIX. This is what makes the `base + sep` in
  // the containment check load-bearing: a plain `startsWith(base)` would admit this path, and
  // nothing else in this file would notice.
  mkdirSync(join(sandbox, "publicX"));
  writeFileSync(join(sandbox, "publicX", "secret"), DECOY);

  writeFileSync(join(pub, "index.html"), "<h1>home</h1>");
  writeFileSync(join(pub, "widget.js"), "console.log(1)");
  writeFileSync(join(pub, "widget-2.0.0.abcd1234.js"), "console.log(1)");
  writeFileSync(join(pub, "tokens.css"), "body{}");
  mkdirSync(join(pub, "admin"));
  writeFileSync(join(pub, "admin", "index.html"), "<h1>admin</h1>");
  writeFileSync(join(pub, "admin", "app.js"), "console.log(2)");
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

describe("serveStatic", () => {
  it("serves / as index.html", async () => {
    const r = await serveStatic("/", pub);
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toContain("text/html");
    expect(await r.text()).toContain("home");
  });
  it("serves a directory path as its index.html", async () => {
    const r = await serveStatic("/admin", pub);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("admin");
  });
  it("sets a js content type for widget.js", async () => {
    const r = await serveStatic("/widget.js", pub);
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toContain("javascript");
  });

  // Asserting only that widget.js carries "max-age" is not enough: `immutable` satisfies it, so a
  // year-long immutable cache on a ROLLING url would pass as correct. `immutable` tells the
  // browser never to revalidate, so a security fix could not reach an already-installed browser
  // at all. The property is which url gets that promise, not whether a cache header exists.
  describe("cache policy", () => {
    it("never marks a rolling url immutable", async () => {
      for (const path of ["/widget.js", "/admin/app.js", "/tokens.css"]) {
        const r = await serveStatic(path, pub);
        const cc = r.headers.get("Cache-Control") ?? "";
        expect(cc, `${path} is immutable, so a fix cannot reach a returning visitor`).not.toContain("immutable");
        expect(cc, `${path} must still revalidate`).toContain("must-revalidate");
      }
    });

    // Publishing an SRI hash that cannot be used is not publishing it: integrity on a cross-origin
    // script requires crossorigin="anonymous", which requires this header.
    it("allows cross-origin fetches of the widget, so SRI is usable", async () => {
      for (const path of ["/widget.js", "/widget-2.0.0.abcd1234.js"]) {
        const r = await serveStatic(path, pub);
        expect(r.headers.get("Access-Control-Allow-Origin"), `${path} cannot be used with integrity`).toBe("*");
      }
    });

    // Scoped: the widget is the thing other origins load. The admin panel is not, and blanket CORS
    // on every asset would be a different decision made by accident.
    it("does not open every asset to other origins", async () => {
      for (const path of ["/admin/app.js", "/index.html", "/tokens.css"]) {
        const r = await serveStatic(path, pub);
        expect(r.headers.get("Access-Control-Allow-Origin"), `${path} was opened cross-origin`).toBeNull();
      }
    });

    // The other half: a content-addressed name is safe to cache forever precisely because its
    // bytes cannot change under it. Without this, "never immutable" would be satisfied by dropping
    // the policy entirely, and every visitor would re-download the widget on every page load.
    it("marks a content-addressed widget immutable", async () => {
      const r = await serveStatic("/widget-2.0.0.abcd1234.js", pub);
      expect(r.status).toBe(200);
      expect(r.headers.get("Cache-Control")).toContain("immutable");
      expect(r.headers.get("Cache-Control")).toContain("max-age=31536000");
    });
  });
  it("sets text/css for .css", async () => {
    const r = await serveStatic("/tokens.css", pub);
    expect(r.headers.get("Content-Type")).toContain("text/css");
  });
  it("sets framing + sniffing protection headers", async () => {
    const r = await serveStatic("/", pub);
    expect(r.headers.get("X-Frame-Options")).toBe("DENY");
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    // The Node self-host serves the admin panel too, so it needs the same
    // policy the Workers deployments get from _headers.
    const csp = r.headers.get("Content-Security-Policy")!;
    for (const directive of [
      "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp, `the served policy has no ${directive}`).toContain(directive);
    }
    expect(csp, "'unsafe-inline' in script-src would undo the whole policy").not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(r.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(r.headers.get("Permissions-Policy")).toContain("camera=()");
  });
  it("404s an unknown path", async () => {
    const r = await serveStatic("/nope.txt", pub);
    expect(r.status).toBe(404);
  });
  // Every one of these resolves to a decoy that EXISTS, so a 404 can only come from containment.
  // The percent-encoded forms matter because decodeURIComponent runs BEFORE the check, so `%2e%2e`
  // and `..%2f` arrive at it as an ordinary `..` and must not be treated as a novel case.
  describe("refuses to escape the served root", () => {
    const escapes: [name: string, path: string][] = [
      ["a plain parent reference", "/../secret"],
      ["percent-encoded dots", "/%2e%2e/secret"],
      ["a percent-encoded separator", "/..%2fsecret"],
      ["a descend-then-escape", "/admin/../../secret"],
      ["a sibling sharing the root's name prefix", "/../publicX/secret"],
    ];

    for (const [name, path] of escapes) {
      it(`404s ${name}, and serves none of the file`, async () => {
        const r = await serveStatic(path, pub);
        expect(r.status, `${path} escaped containment`).toBe(404);
        // The status alone is not the property under test: a 404 carrying the bytes would still be
        // a disclosure, and a future streaming change could produce exactly that.
        expect(await r.text()).not.toContain("TOP SECRET");
      });
    }

    // The other direction, so the rule above cannot be satisfied by refusing everything: `..` is
    // legal as long as it lands back inside the root, and a check that rejected it outright would
    // break ordinary relative paths while passing every assertion above.
    it("still serves a path that leaves and re-enters the root", async () => {
      const r = await serveStatic("/admin/../index.html", pub);
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("home");
    });
  });
  it("404s (not 500) a malformed percent-escape", async () => {
    const r = await serveStatic("/%", pub);
    expect(r.status).toBe(404);
  });
});
