import { pinPixel, type Pin } from "./geometry";
import { adoptStyles } from "./adopt-styles";
import { BRAND } from "./tokens";
import { pageFontExclusions } from "./font-embed";

const CAPTURE_TIMEOUT = 10000;
const MAX_BYTES = 5 * 1024 * 1024;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("capture timeout")), ms))]);
}

// SnapDOM leaves the page's default background transparent. We later encode to JPEG, which
// has no alpha channel — so transparent pixels would composite to solid black ("dark mode"
// screenshots). Fill with the page's real background (body → html), opaque white as fallback.
function pageBackground(): string {
  const isOpaque = (bg: string): boolean => {
    if (!bg || bg === "transparent") return false;
    const rgba = bg.match(/^rgba\([^)]*,\s*([\d.]+)\)$/);
    return !(rgba && parseFloat(rgba[1] ?? "1") === 0);
  };
  for (const el of [document.body, document.documentElement]) {
    if (!el) continue;
    const bg = getComputedStyle(el).backgroundColor;
    if (isOpaque(bg)) return bg;
  }
  return "#ffffff";
}

// SnapDOM renders UA-default (bare) buttons/text-inputs with a heavy, unnative border. For the
// capture ONLY, normalize bare controls to a clean look. :where() keeps specificity at 0 so any
// site that styles its own controls out-specifies this — we only touch truly-bare ones.
// Checkboxes / radios / selects are intentionally left alone (SnapDOM already renders those well).
const CONTROL_NORMALIZE_CSS = `
:where(button),:where(textarea),
:where(input:not([type])),:where(input[type=text]),:where(input[type=search]),
:where(input[type=email]),:where(input[type=url]),:where(input[type=tel]),
:where(input[type=password]),:where(input[type=number]) {
  -webkit-appearance: none; appearance: none;
  border: 1px solid #c7c7cf; border-radius: 6px; color: #18181b;
}
:where(button) { background: #f4f4f5; padding: 4px 12px; }
:where(textarea),
:where(input:not([type])),:where(input[type=text]),:where(input[type=search]),
:where(input[type=email]),:where(input[type=url]),:where(input[type=tel]),
:where(input[type=password]),:where(input[type=number]) { background: #ffffff; }
`;

/**
 * Every document the capture draws: the page, each open shadow root, and each same-origin iframe's
 * document, recursively. `document.querySelectorAll` stops at all three, so an element the
 * operator masked inside a web component or an embedded form would be captured anyway. A closed
 * shadow root or a cross-origin frame can't be read from here, and the docs say so.
 */
function maskRoots(): (Document | ShadowRoot)[] {
  const roots: (Document | ShadowRoot)[] = [];
  const visit = (root: Document | ShadowRoot) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) visit(el.shadowRoot);
      if (el instanceof HTMLIFrameElement) {
        let doc: Document | null = null;
        try { doc = el.contentDocument; } catch { /* cross-origin */ }
        if (doc) visit(doc);
      }
    }
  };
  visit(document);
  return roots;
}

/**
 * Marks the operator's sensitive elements so SnapDOM leaves them out of the capture entirely.
 *
 * Reuses `data-capture="exclude"`, which is the mechanism the widget already uses to keep its own
 * UI out of the screenshot, so masking travels the path that is already proven rather than a second
 * one. Excluded elements are OMITTED, not blurred: the screenshot has a hole where they were, which
 * is unambiguous in a way a blur is not.
 *
 * Elements that already carry the attribute are left alone and not restored, or a page that
 * excludes something permanently would have that undone by the first capture.
 *
 * @returns a function that puts the DOM back exactly as it was
 */
function applyMask(selector: string | undefined): () => void {
  if (!selector) return () => {};
  let marked: Element[] = [];
  try {
    marked = maskRoots().flatMap((root) => [...root.querySelectorAll(selector)]).filter((el) => !el.hasAttribute("data-capture"));
  } catch {
    // An invalid selector is the operator's typo, and a screenshot is not the place to discover it
    // by throwing: say so, and capture with nothing masked.
    console.error("[BurnsideSteps] data-mask is not a valid CSS selector; masking nothing:", selector);
    return () => {};
  }
  for (const el of marked) el.setAttribute("data-capture", "exclude");
  return () => {
    for (const el of marked) el.removeAttribute("data-capture");
  };
}

/**
 * Keep the capture off the network.
 *
 * snapdom embeds the page's fonts by default. Its bundled code carries a hard-coded map of
 * Material Icons files on fonts.gstatic.com, and an allowlist of font hosts it will resolve
 * through -- fonts.googleapis.com, fonts.gstatic.com, use.typekit.net, p.typekit.net,
 * kit.fontawesome.com, use.fontawesome.com, cdn.jsdelivr.net. Left alone, on any page using
 * webfonts, pressing the feedback launcher would make the visitor's browser fetch from a third
 * party, which is not a thing anyone agreed to by pressing a feedback button, and nothing would say
 * it happened.
 *
 * WHAT IS LOST BY REFUSING. It is easy to assume nothing is, since "the screenshot is a raster of
 * what the browser has already drawn". That is measurably false: SnapDOM does not raster what the
 * browser drew. It serializes the DOM into an SVG foreignObject and has the browser lay it out
 * AGAIN, in a context with no access to the document's font faces. Without the font embedded, that
 * second layout falls back to different metrics and the text re-wraps.
 *
 * Measured in Chrome, a 460px paragraph at 20px/30px in a condensed face:
 *
 *   live DOM                                     3 lines
 *   capture, embedFonts:false                    4 lines,  0 third-party requests
 *   capture, embedFonts:true + domain exclusion  3 lines,  1 request (the stylesheet the page
 *                                                          already loads itself), and only for a
 *                                                          SELF-HOSTED face; a Google-hosted one
 *                                                          still re-wraps
 *   capture, embedFonts:true                     3 lines,  2 requests (stylesheet + font file)
 *
 * So refusing every font has a real cost: on a product whose deliverable is a faithful record, a
 * report about spacing, wrapping or typography would be actively misleading.
 *
 * Hence compose and disclose: `embedFonts: true`, keeping domain exclusions, plus a line in the
 * issue body naming the hosts whose faces were skipped. A site self-hosting its fonts gets a
 * faithful capture and still contacts nobody new; a skipped face re-wraps and the issue SAYS SO
 * rather than being silently wrong.
 *
 * What that costs, stated plainly: embedding a self-hosted face means fetching it, so a capture can
 * make same-origin requests for the page's own font files.
 *
 * A fixed exclusion list is not enough. With a Google-hosted face, snapdom fetches
 * fonts.googleapis.com's stylesheet anyway, finds the face in it, refuses the font file and embeds
 * nothing: one third-party request that buys no fidelity. The same request is made even with
 * embedding off.
 *
 * So the rule is "no new parties": a capture never contacts a host the page has not already loaded
 * from, apart from the relay. font-embed.ts works out, per page, which listed font hosts that
 * leaves refused, and a page already on Google Fonts embeds Google's faces.
 * test/browser/no-new-parties.browser.ts holds it in Chromium on a Google Fonts page, a self-hosted
 * page and a page with no webfonts: every host contacted during the capture is one the page had
 * already used.
 *
 * The disclosure is composed in widget.ts at submit time rather than here, and only when a
 * screenshot is actually attached: with no image there is no wrapping to caveat. font-embed.ts
 * works out which hosts to name.
 *
 * `await document.fonts.ready` below is separate and unconditional: it does NOT address the
 * re-wrap above (the measurements were taken with fonts already loaded), but it stops a capture
 * that fires while a face is still swapping from freezing a layout the visitor never saw.
 *
 * WHAT THIS DOES NOT COVER, stated because the library says so outright: "Recognized icon fonts
 * are rendered as images; `embedFonts` controls text fonts." `iconFonts` only ADDS matchers, so
 * there is no option that turns that off.
 *
 * With these options:
 *   Material Icons / Symbols from Google   shown, no request (drawn as images, exclusions or not)
 *   Font Awesome from cdnjs                MISSING, and its stylesheet is fetched again
 *   Font Awesome self-hosted               shown, no request
 * The cdnjs row is the library's, not ours: it is the same with no options at all, with an
 * `iconFonts` matcher for it and with `fontStylesheetDomains: ["cdnjs.cloudflare.com"]`. Documented
 * in docs/troubleshooting.mdx rather than left to be discovered, and part of why snapdom is pinned
 * exactly rather than by range.
 *
 * The refused hosts are not a fixed list: they are the listed font hosts THIS page
 * has not already loaded from (font-embed.ts `excludedFontDomains`). The caller reads them once and
 * passes the same list to the disclosure, so the two cannot describe different captures.
 */
function fontOptions(excludedFonts: string[]) {
  return { embedFonts: true, excludeFonts: { domains: excludedFonts } };
}

/**
 * The mask as snapdom's own `exclude`, checked as each node is cloned. The attribute above is
 * stamped when the capture starts, and the capture then waits on fonts and the snapdom download:
 * on a first press that is seconds, and a node the page re-renders in that window is a fresh,
 * unmarked element. Both run, so a selector snapdom can't apply still has the attribute behind it.
 * Only a selector that parses is passed: applyMask has already warned about one that doesn't.
 */
function maskOption(selector: string | undefined): { exclude?: string } {
  if (!selector) return {};
  try { document.createDocumentFragment().querySelector(selector); } catch { return {}; }
  return { exclude: selector };
}

/**
 * Starts loading the screenshot code without capturing anything, so a press soon after
 * does not wait on the download. Called on intent: the camera button hovered or focused, or a
 * selection that shows Comment. The same dynamic import as the capture, so it is one chunk, fetched
 * once; a failure here is ignored and the capture's own import tries again.
 */
export function warmCapture(): void {
  void import("@zumer/snapdom").catch(() => {});
}

/**
 * Why a capture produced no screenshot, so the visitor can be told one wasn't taken and
 * the issue can say why: "csp" is the page's Content-Security-Policy refusing the rendered image
 * (it needs `img-src data:`), "timeout" is the capture taking longer than CAPTURE_TIMEOUT, and
 * "error" is anything else.
 */
export type CaptureFailure = "csp" | "timeout" | "error";

/**
 * `fonts`, when given, receives the font hosts this capture refused, so the caller can hand the
 * same list to the disclosure. Read AFTER `document.fonts.ready`: a face still loading has not yet
 * been recorded as fetched, so reading earlier refuses a host the page is in the middle of using.
 */
export async function captureViewport(mask?: string, fonts?: { excluded?: string[]; failed?: CaptureFailure }): Promise<HTMLCanvasElement | null> {
  const unmask = applyMask(mask);
  // Same reason as the shadow root's sheet: an inline <style> here is blocked by any host serving
  // `style-src 'self'`, so the controls would never be normalized on exactly the sites most likely
  // to have a policy at all. Adopted on entry rather than declared here, so the
  // undo below removes whichever of the two mechanisms was actually used.
  let dropNormalize = () => {};
  try {
    const bg = pageBackground();
    // Inside the timeout below, deliberately: with `font-display: block` and a font request that
    // never settles this can stay pending, and a capture that hangs is worse than one that is a
    // little early. `fonts.ready` resolves on failure as well as success, so the normal slow-network
    // case resolves on its own.
    await withTimeout(document.fonts?.ready ?? Promise.resolve(), CAPTURE_TIMEOUT).catch(() => {});
    const excludedFonts = fonts?.excluded ?? pageFontExclusions();
    if (fonts) fonts.excluded = excludedFonts;
    dropNormalize = adoptStyles(document, CONTROL_NORMALIZE_CSS, "data-bs-normalize");
    void document.body.offsetHeight; // force the normalized styles to apply before SnapDOM reads them
    // Capture at the device pixel ratio (capped at 2) so the frozen image is crisp on retina
    // displays instead of an upscaled 1x blur. The widget root is excluded via
    // data-capture="exclude"; backgroundColor makes it opaque so the JPEG never falls back to black.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const full = await withTimeout(
      // Loaded on first capture rather than on every page load. snapdom is most of the widget's
      // bytes and is only ever reached after somebody presses the camera button. Dynamic so esbuild
      // can split it into its own chunk; a static import ships it to every visitor of every customer
      // page whether or not they ever report anything.
      //
      // `invalidate: true` because snapdom memoizes captures and, by its own documentation,
      // cannot see CSSOM edits -- insertRule, which is how CSS-in-JS styles a live page, and the
      // adopted sheet we add just above. A bug report built from an earlier capture would be a
      // faithful record of the wrong moment. One capture per button press, so the reuse it gives up
      // would never save anything here. (There is no `compress`: snapdom always optimizes.)
      //
      // `clip: "viewport"`. Without it snapdom renders the WHOLE page for this to crop afterwards:
      // 98 MB of canvas at dpr 2 on a 5,078px page, plus a decoded image of the same size, and past
      // Safari's 16.7-million-pixel canvas cap on any long page. Clipped, it renders the visible
      // area only, and prunes everything off screen before styling it.
      //
      // `cache: "disabled"`. snapdom's default "soft" cache keeps a fresh copy of the page's
      // embedded @font-face CSS for every capture and never drops the old ones, so on a page with
      // web fonts the heap rises with every report, without limit. Disabled, it empties those caches
      // each capture; measured at about 11 ms more per capture. Held by capture-memory.browser.ts.
      //
      // The import is inside the timed promise: as an argument it would be awaited BEFORE the timer
      // existed, so a first press on a stalled connection would show "Taking a screenshot…" for as
      // long as the browser held the request open, past the documented give-up.
      import("@zumer/snapdom").then((m) => m.snapdom.toCanvas(document.body, { dpr, invalidate: true, backgroundColor: bg, clip: "viewport", cache: "disabled", ...fontOptions(excludedFonts), ...maskOption(mask) })),
      CAPTURE_TIMEOUT,
    );
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // With `clip: "viewport"` snapdom returns the visible window itself, already aligned to it:
    // the centring offset of a max-width body and the scroll are inside the image, so it is drawn
    // at the origin. Composited onto an opaque viewport-sized canvas so the JPEG never falls back
    // to black, and it maps 1:1 onto the full-screen annotator: pins land where clicked.
    // test/browser/capture-geometry.browser.ts holds both the alignment and the size.
    const out = document.createElement("canvas");
    out.width = Math.round(vw * dpr);
    out.height = Math.round(vh * dpr);
    const ctx = out.getContext("2d");
    if (!ctx) { if (fonts) fonts.failed = "error"; return null; }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(full, 0, 0);
    return out;
  } catch (e) {
    // Measured: on a host serving `default-src 'self'` with no `img-src data:`, SnapDOM throws
    // `EncodingError: The source image cannot be decoded` -- it renders the page into an SVG data:
    // URI and loads that as an image, which the policy refuses. Capture then fails completely
    // rather than degrading, and without this message nothing connects that to a header the
    // operator wrote months earlier.
    //
    // Matched narrowly rather than printed on every failure: a timeout is not a policy problem,
    // and saying it might be sends someone to edit a header that was never the cause.
    const csp = /EncodingError|cannot be decoded/i.test(String(e));
    if (fonts) fonts.failed = csp ? "csp" : /capture timeout/.test(String(e)) ? "timeout" : "error";
    if (csp) {
      console.error(
        "[BurnsideSteps] capture failed: the browser refused to decode the rendered page. "
        + "If this site sends a Content-Security-Policy, taking a screenshot needs `img-src data:`.",
        e,
      );
    } else {
      console.error("[BurnsideSteps] capture failed", e);
    }
    return null;
  } finally {
    dropNormalize();
    // In the finally, not after the capture: a capture that throws or times out must not leave the
    // operator's page permanently marked, and the timeout path is the likely one on a slow page.
    unmask();
  }
}

/** `viewportW` is the window's width when the screenshot was taken: read at send time instead, a
 *  phone rotated in between would draw the marker about twice the size. */
export function burnPin(canvas: HTMLCanvasElement, pin: Pin, viewportW = window.innerWidth, color?: string): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext("2d");
  if (!ctx) return canvas;
  ctx.drawImage(canvas, 0, 0);
  const { x, y } = pinPixel(pin, canvas.width, canvas.height);
  // The canvas is captured at dpr scale; keep the marker a consistent ~11 CSS px.
  const scale = viewportW ? canvas.width / viewportW : 1;
  ctx.beginPath();
  ctx.arc(x, y, 11 * scale, 0, Math.PI * 2);
  ctx.fillStyle = BRAND.magenta;
  // The site's accent, as the pin on screen has it. A value the canvas can't parse is
  // ignored by the assignment, which leaves the default above.
  if (color) ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 3 * scale;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  return out;
}

export function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.85): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob && blob.size <= MAX_BYTES ? blob : null), "image/jpeg", quality);
  });
}
