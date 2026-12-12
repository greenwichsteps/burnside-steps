// The `_headers` rules for the widget's files, for every Workers Assets deployment that serves
// them: a self-hosted relay writes them through copy-assets.mjs, and a host can import this too.
//
// `immutable` is a promise about a URL. widget.js is rolling, so it revalidates within a minute;
// the pinned build and the chunks are content-addressed, so they can be kept for a year.
//
// The long rule names each shipped file exactly, never `/widget-*.js`. Workers Assets applies a
// matching rule to every response on the path, 404s included, so a wildcard also promises a year
// on the 404 for a name that was not deployed. Cloudflare and the browser both keep that 404, and a
// widget whose chunk was briefly missing stays broken for those visitors after the fix.
//
// All three are readable cross-origin: every customer's page loads them as module scripts, and
// Subresource Integrity needs it.

/**
 * @param {{ pinned?: string; chunks?: string[] } | null} manifest the widget build's manifest; null
 *   when there is none, which writes no long-lived rule at all.
 * @returns {string} `_headers` blocks, each ending in a blank line.
 */
export function widgetHeaderRules(manifest) {
  const cors = "  Access-Control-Allow-Origin: *";
  const immutable = [manifest?.pinned, ...(manifest?.chunks ?? [])].filter((f) => typeof f === "string" && f !== "");
  for (const f of immutable) {
    // A name the build did not produce would put the year back on a path that may not exist.
    if (!/^widget-[\w.-]+\.js$/.test(f) || f === "widget.js") throw new Error(`widget-headers: not a content-addressed widget file: ${f}`);
  }
  return [
    "/widget.js",
    "  Cache-Control: public, max-age=60, must-revalidate",
    cors,
    "",
    ...immutable.flatMap((f) => [`/${f}`, "  Cache-Control: public, max-age=31536000, immutable", cors, ""]),
    "/widget-manifest.json",
    cors,
    "",
  ].join("\n");
}
