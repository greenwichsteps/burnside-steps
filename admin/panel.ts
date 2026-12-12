import { renderPanel } from "./projects-list";

// The panel's entry points in one module, which app.ts, the shell and any other host import. The
// shell lives in shell.ts and the Projects list in projects-list.ts.
export { shell, wireShell, mountShell, navigate, renderStart } from "./shell";
export { renderPanel };
export { renderIntegrations } from "./integrations";
// The project page's helpers too, so one part of the page can be rendered on its own.
export { renderProjectPage, tagRowsHtml, readTags, DEFAULT_TAGS, originRowsHtml, readOrigins } from "./project-page";
export { renderScreenshots } from "./screenshots";
