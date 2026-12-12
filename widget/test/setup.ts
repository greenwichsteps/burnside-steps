// jsdom has no canvas 2d context and emits a "Not implemented: HTMLCanvasElement.prototype
// .getContext" warning to stderr whenever the Popover thumbnail path runs. The code already
// handles a null context; stub getContext to return null quietly so the suite output is pristine.
// Guarded because some specs opt out of jsdom via `// @vitest-environment node`, where
// HTMLCanvasElement is not defined and this setup file still runs.
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
}
