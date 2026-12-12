import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assetsFor, prunedFor, headersFor } from "../scripts/copy-assets.mjs";

type Asset = { src: string | URL; dest: string };
const find = (list: Asset[], name: string) => list.find((a) => a.dest.endsWith(name));
const srcOf = (a: Asset | undefined) => (typeof a?.src === "string" ? a.src : a?.src?.href ?? "");

const DEFAULT = assetsFor(false) as Asset[];
const DEMO = assetsFor(true) as Asset[];

describe("asset selection", () => {
  // The failure this guards: every deployed relay serving widget/demo/index.html at
  // its operator's domain root, third-party image and thrown error included.
  it("serves the committed status page at the root by default", () => {
    expect(srcOf(find(DEFAULT, "index.html"))).toContain("static/index.html");
    expect(srcOf(find(DEFAULT, "index.html"))).not.toContain("widget/demo");
  });

  it("serves the demo at the root only in demo mode", () => {
    expect(srcOf(find(DEMO, "index.html"))).toContain("widget/demo/index.html");
  });

  it("copies the served design-system assets into public/ in both modes", () => {
    for (const list of [DEFAULT, DEMO]) {
      for (const name of ["tokens.css", "ui.css", "burnside.css", "dark.css"]) {
        const a = find(list, name);
        expect(a, `missing asset ${name}`).toBeTruthy();
        expect(a!.dest).toContain("/public/");
      }
    }
  });

  // The admin page links the kit's stylesheets by path, and this script is what puts them
  // in relay/public; a link it does not copy is a 404 on every relay, which for dark.css means the
  // admin silently stays light. /admin/* is the admin's own build, not this script's.
  it("copies every kit stylesheet the admin page links", () => {
    const html = readFileSync(fileURLToPath(new URL("../../admin/index.html", import.meta.url)), "utf8");
    const linked = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map((m) => m[1]!).filter((h) => !h.startsWith("admin/"));
    expect(linked, "control: read no stylesheet links from the admin page").toContain("themes/dark.css");
    for (const list of [DEFAULT, DEMO]) {
      expect(linked.filter((h) => !list.some((a) => a.dest === `../public/${h}`)), "linked by the admin, never copied").toEqual([]);
    }
  });

  // The relay's own pages use the design system's fallback stacks (Georgia / system-ui) rather than
  // its web fonts. relay/package.json lists "public" in files and the Dockerfile copies relay/public
  // wholesale, so a font file copied here would ship in the package and the image with nothing
  // loading it.
  it("copies no font asset in either mode", () => {
    for (const list of [DEFAULT, DEMO]) {
      const fonts = list.filter((a) => /fonts?\.css$|\.(woff2?|ttf|otf)$/i.test(String(a.dest)));
      expect(fonts.map((a) => a.dest), "a font asset is being copied into relay/public").toEqual([]);
    }
  });

  // Not copying is not the same as not shipping: relay/public is gitignored and never cleared, so a
  // font file already there stays, and the package takes the directory as it stands. Every copy
  // must actively remove them, which is why this asserts prunedFor rather than the copy list --
  // the copy list being clean is what the case above already covers.
  it("prunes a stale fonts directory and fonts.css", () => {
    const pruned = prunedFor();
    expect(pruned, "leaves fonts.css behind").toContain("../public/fonts.css");
    expect(pruned, "leaves the fonts directory behind").toContain("../public/fonts/");
  });
});

describe("the status page", () => {
  const html = readFileSync(
    fileURLToPath(new URL("../static/index.html", import.meta.url)),
    "utf8",
  );

  // This is the property that makes it a trustworthy deploy check: it cannot
  // fail to render because something else failed to copy, and it makes no
  // request from the operator's domain.
  it("loads nothing external", () => {
    expect(html).not.toMatch(/https?:\/\//);
  });

  // The project's copy style: user-facing text uses no em dashes.
  it("has no em dash", () => {
    expect(html).not.toContain("—");
  });

  // This page is what anyone who opens a relay's root sees, and a clickable
  // button to /admin would invite every one of them to the operator's sign-in.
  // The panel is still named, so an operator knows where to go; it is just not
  // a link.
  it("names the admin panel without linking to it", () => {
    expect(html).toMatch(/admin panel/i);
    expect(html, "the status page should contain no links").not.toMatch(/<a\b/);
  });
});

// The Workers deployments get their cache policy from _headers rather than from
// src/node/static.ts, so the same split has to be stated twice and can drift. `immutable` on a
// rolling url is the defect: it tells the browser never to revalidate, so a security fix cannot
// reach an already-installed copy for a year.
describe("the _headers cache policy", () => {
  // Shaped like the widget build's manifest: one pinned build and the chunks both builds import.
  const MANIFEST = { pinned: "widget-2.0.0.cfa8fc8a.js", chunks: ["widget-chunk-JSMYSAMW.js", "widget-chunk-FXSQ6S4S.js"] };
  const HEADERS = headersFor(MANIFEST);
  // Every rule whose pattern matches contributes, as Workers Assets applies them.
  const ruleFor = (path: string) => {
    const blocks = HEADERS.split("\n\n").map((b: string) => b.split("\n").filter(Boolean)).filter((b: string[]) => b.length);
    const matches = (pattern: string) => new RegExp("^" + pattern.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$").test(path);
    return blocks.filter((b: string[]) => matches(b[0]!.trim())).flatMap((b: string[]) => b.slice(1)).join(" ");
  };

  it("never promises immutable for the rolling url", () => {
    expect(ruleFor("/widget.js")).not.toContain("immutable");
    expect(ruleFor("/widget.js"), "a rolling url must be revalidated").toContain("must-revalidate");
  });

  it("promises immutable on each content-addressed file the build shipped", () => {
    for (const f of [MANIFEST.pinned, ...MANIFEST.chunks]) {
      expect(ruleFor(`/${f}`), f).toContain("immutable");
      expect(ruleFor(`/${f}`), f).toContain("max-age=31536000");
    }
  });

  // Workers Assets applies a matching rule to a 404 too, and a year-long 404 keeps a widget broken
  // for every visitor who meets a missing chunk. A name the build did not ship gets nothing.
  it("promises nothing on a widget file the build did not ship", () => {
    for (const p of ["/widget-chunk-NOTSHIPPED.js", "/widget-9.9.9.deadbeef.js", "/widget-anything.js"]) {
      expect(ruleFor(p), p).not.toContain("immutable");
    }
  });

  it("writes no long-lived rule at all when the widget has not been built", () => {
    expect(headersFor(null)).not.toContain("immutable");
  });

  it("opens the widget cross-origin so the published SRI hash can be used", () => {
    for (const path of ["/widget.js", `/${MANIFEST.pinned}`, ...MANIFEST.chunks.map((c) => `/${c}`), "/widget-manifest.json"]) {
      expect(ruleFor(path), `${path} cannot be used with integrity`).toContain("Access-Control-Allow-Origin: *");
    }
  });

  it("keeps the security headers on everything", () => {
    expect(ruleFor("/*")).toContain("X-Frame-Options: DENY");
    expect(ruleFor("/*")).toContain("nosniff");
    // The whole policy, not just one directive.
    // Everything the relay serves is same-origin, so 'self' costs nothing and an injected string
    // in one of the admin panel's innerHTML sinks cannot execute.
    for (const directive of [
      "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(ruleFor("/*"), `the served policy has no ${directive}`).toContain(directive);
    }
    expect(ruleFor("/*"), "'unsafe-inline' in script-src would undo the whole policy")
      .not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(ruleFor("/*")).toContain("Referrer-Policy");
    expect(ruleFor("/*")).toContain("Permissions-Policy");
  });
});

// A self-hoster's own tab icon, at build time: the path a Cloudflare Workers fork (which owns its
// repo and has no DATA_DIR) uses to replace ours. Node deployments can also swap it at runtime.
describe("the relay's tab icon", () => {
  const fav = (list: Asset[]) => srcOf(find(list, "favicon.svg"));
  it("is our icon by default", () => {
    expect(fav(assetsFor(false, () => false) as Asset[])).toMatch(/identity\/burnside\/icon\.svg$/);
  });
  it("is the operator's relay/branding/favicon.svg when they have added one", () => {
    expect(fav(assetsFor(false, () => true) as Asset[])).toMatch(/relay\/branding\/favicon\.svg$/);
  });
  it("is served at /favicon.svg in demo mode too", () => {
    expect(fav(assetsFor(true, () => false) as Asset[])).toMatch(/icon\.svg$/);
  });
  // One swap has to cover the whole relay: a page still linking our identity path directly would
  // keep our icon on the operator's domain after they replaced it.
  it("is what every relay page links, so one swap covers them all", () => {
    for (const rel of ["../static/index.html", "../../admin/index.html"]) {
      const html = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/<!--[\s\S]*?-->/g, "");
      const icons = [...html.matchAll(/<link[^>]*rel="icon"[^>]*>/g)].map((m) => m[0]);
      expect(icons, rel).toEqual(['<link rel="icon" href="/favicon.svg">']);
    }
  });
});

/**
 * `pnpm dev:review` runs the relay locally with the widget on the admin panel itself, so the
 * widget's wording can be checked in place. That must stay a local dev mode: the dashboard as built
 * and deployed carries no widget.
 */
describe("review mode", () => {
  const adminSource = readFileSync(fileURLToPath(new URL("../../admin/index.html", import.meta.url)), "utf8");

  it("adds the widget, filing to the review project, once", async () => {
    const { withReviewWidget, REVIEW_PROJECT } = await import("../scripts/copy-assets.mjs");
    const out = withReviewWidget(adminSource);
    expect(out.match(/<script[^>]*\/widget\.js[^>]*>/g), "one widget tag").toHaveLength(1);
    expect(out).toContain(`data-project="${REVIEW_PROJECT}"`);
    expect(out.indexOf("/widget.js")).toBeLessThan(out.indexOf("</body>"));
  });

  it("leaves the dashboard as built without a widget", () => {
    expect(adminSource, "the deployed dashboard would carry the review widget").not.toContain("widget.js");
  });

  it("is passed only by the dev:review script", () => {
    const scripts = (JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as { scripts: Record<string, string> }).scripts;
    const users = Object.entries(scripts).filter(([, cmd]) => cmd.includes("--review")).map(([name]) => name);
    expect(users).toEqual(["dev:review"]);
  });
});
