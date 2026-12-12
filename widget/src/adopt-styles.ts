/**
 * Getting the widget's CSS onto the page without asking the host to weaken its CSP.
 *
 * The widget needs styles in two places: its shadow root, always, and the host's `<head>` for the
 * duration of a capture. A shadow root is not a CSP scope -- the style element belongs to the host
 * document -- so on any site serving `style-src 'self'` an inline `<style>` is blocked in both, and
 * the widget renders as an unstyled stack of buttons mid-page.
 *
 * Measured in Chrome against a page served with that header, with `'unsafe-inline'` as the
 * control:
 *
 *   inline <style> in a shadow root        blocked   ->  applied with 'unsafe-inline'
 *   inline <style> in the host's head      blocked   ->  applied
 *   style="..." attribute from markup      blocked   ->  applied
 *   el.style.setProperty (CSSOM)           applied   ->  applied
 *   constructed sheet + adoptedStyleSheets applied   ->  applied
 *
 * The last row is the approach, and it is a better one than a `data-style-nonce` attribute. A
 * constructed stylesheet is not an inline style under CSP, so it needs nothing
 * from the host at all -- no new embed attribute, no documentation the operator has to read and
 * act on, and nothing that a statically hosted site is unable to provide. A nonce has to be minted
 * per response and threaded into the embed tag, which rules out exactly the sites most likely to
 * paste a script tag into a template and never touch it again.
 *
 * The fourth row is why the widget's theming and its show/hide need no change: CSP governs styles
 * it PARSES, and CSSOM writes are not parsed.
 */

/** Whether this browser can take the constructed path for `root`. */
export function supportsConstructedSheets(root: ShadowRoot | Document): boolean {
  return typeof CSSStyleSheet === "function"
    && "replaceSync" in CSSStyleSheet.prototype
    && "adoptedStyleSheets" in root;
}

/**
 * Applies `css` to `root`, preferring a constructed stylesheet and falling back to an inline
 * `<style>` element.
 *
 * The fallback is not a formality. On a browser without constructed sheets the widget would
 * otherwise render unstyled everywhere, not just under a strict CSP, which trades a bug affecting
 * some hosts for one affecting some visitors. Under a strict CSP on such a browser it stays
 * unstyled, as any inline style would: no worse, and no host is asked for anything.
 *
 * `marker` names the fallback element (`<style data-bs-normalize>`) so an operator inspecting
 * their own page mid-capture sees a labeled element rather than an anonymous one. The constructed
 * path has no element to label, which is the point of it.
 *
 * @returns a function that removes exactly what was added, and nothing else
 */
export function adoptStyles(root: ShadowRoot | Document, css: string, marker?: string): () => void {
  if (supportsConstructedSheets(root)) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      // Appended rather than assigned: the host document may already adopt sheets of its own, and
      // `adoptedStyleSheets = [sheet]` would silently drop them. Undo filters this one out by
      // identity for the same reason -- the page may have adopted more since.
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      return () => { root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet); };
    } catch {
      // A browser can carry the API and still refuse the sheet. Rendering unstyled beats not
      // rendering, so fall through rather than propagate.
    }
  }
  const style = document.createElement("style");
  if (marker) style.setAttribute(marker, "");
  style.textContent = css;
  (root instanceof Document ? root.head : root).appendChild(style);
  return () => { style.remove(); };
}
