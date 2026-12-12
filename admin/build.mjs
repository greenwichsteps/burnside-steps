import { build } from "esbuild";
import { copyFileSync } from "node:fs";
await build({ entryPoints: ["app.ts"], outfile: "../relay/public/admin/app.js", bundle: true, format: "iife", minify: true, target: ["es2020"] });
copyFileSync(new URL("./index.html", import.meta.url), new URL("../relay/public/admin/index.html", import.meta.url));
copyFileSync(new URL("./styles.css", import.meta.url), new URL("../relay/public/admin/styles.css", import.meta.url));
console.log("Built admin → relay/public/admin/");
