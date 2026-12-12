/**
 * Turn each half of constructed-stylesheet support on or off for the length of one call,
 * whatever this jsdom ships, and put back exactly what was there.
 *
 * jsdom implements more of it as it goes: `CSSStyleSheet.prototype.replaceSync`, and
 * `adoptedStyleSheets` as a real accessor on `ShadowRoot.prototype` and `Document.prototype`, each
 * came with a major version. A test that relies on what the environment lacks breaks on the next
 * bump, so every case that depends on support states it through this helper.
 *
 * Three easy ways to get a stub wrong, and how this avoids them:
 *
 * - **Assigning on the prototype.** jsdom's `adoptedStyleSheets` setter checks `this` is a real
 *   ShadowRoot, so `ShadowRoot.prototype.adoptedStyleSheets = []` throws.
 * - **Restoring by `delete`.** That removes jsdom's own implementation for every later test in the
 *   file. Descriptors are saved first and put back with `defineProperty`.
 * - **A shared array as the stub.** `document.adoptedStyleSheets = [...]` then makes an own property
 *   on `document` that outlives the test. The stub keeps each root's sheets in a WeakMap instead.
 */
export type SheetSupport = { replaceSync: boolean; adoptedStyleSheets: boolean };

const ROOTS = () => [ShadowRoot.prototype, Document.prototype] as const;

export function withSheetSupport<T>(want: SheetSupport, fn: () => T): T {
  const sheetProto = CSSStyleSheet.prototype;
  const hadReplaceSync = Object.getOwnPropertyDescriptor(sheetProto, "replaceSync");
  const savedRoots = ROOTS().map((p) =>
    [p, "adoptedStyleSheets", Object.getOwnPropertyDescriptor(p, "adoptedStyleSheets")] as
      [object, string, PropertyDescriptor | undefined]);
  const saved: [object, string, PropertyDescriptor | undefined][] =
    [[sheetProto, "replaceSync", hadReplaceSync], ...savedRoots];
  try {
    if (want.replaceSync && !hadReplaceSync) {
      Object.defineProperty(sheetProto, "replaceSync", {
        configurable: true, writable: true,
        value(this: { _css?: string }, css: string) { this._css = css; },
      });
    }
    if (!want.replaceSync) delete (sheetProto as unknown as Record<string, unknown>).replaceSync;

    for (const [proto, key, had] of savedRoots) {
      if (want.adoptedStyleSheets && !had) {
        const sheets = new WeakMap<object, CSSStyleSheet[]>();
        Object.defineProperty(proto, key, {
          configurable: true,
          get(this: object) { return sheets.get(this) ?? []; },
          set(this: object, v: CSSStyleSheet[]) { sheets.set(this, [...v]); },
        });
      }
      if (!want.adoptedStyleSheets) delete (proto as Record<string, unknown>)[key];
    }

    // Asserted, not assumed: a helper that silently failed to change anything would let the case
    // using it pass for a reason unrelated to its name.
    const has = {
      replaceSync: "replaceSync" in sheetProto,
      adoptedStyleSheets: ROOTS().every((p) => "adoptedStyleSheets" in p),
      anyAdopted: ROOTS().some((p) => "adoptedStyleSheets" in p),
    };
    if (has.replaceSync !== want.replaceSync
      || (want.adoptedStyleSheets ? !has.adoptedStyleSheets : has.anyAdopted)) {
      throw new Error(`withSheetSupport could not set up ${JSON.stringify(want)}`);
    }
    return fn();
  } finally {
    for (const [proto, key, had] of saved) {
      if (had) Object.defineProperty(proto, key, had);
      else delete (proto as Record<string, unknown>)[key];
    }
  }
}

export const withConstructedSheets = <T>(fn: () => T): T =>
  withSheetSupport({ replaceSync: true, adoptedStyleSheets: true }, fn);

export const withoutConstructedSheets = <T>(fn: () => T): T =>
  withSheetSupport({ replaceSync: false, adoptedStyleSheets: false }, fn);
