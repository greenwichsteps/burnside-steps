import { build } from "esbuild";

await build({
  entryPoints: ["src/node/main.ts"],
  outfile: "dist/server.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node20"],
  // node: builtins stay external automatically for platform:node; zero third-party deps to bundle.
  // package.json's "bin" points here, and after `npm install`, npm's bin-links runs this file
  // directly (via a symlink it chmods executable), not through `node`. Without a shebang the
  // shell tries to interpret the file's own first line as a command and fails immediately
  // (`burnside-relay: line 1: //: is a directory`).
  banner: { js: "#!/usr/bin/env node" },
});
console.log("Built Node self-host server -> relay/dist/server.js");
