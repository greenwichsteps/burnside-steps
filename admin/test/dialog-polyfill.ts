/**
 * jsdom has <dialog> as an element but not showModal()/close(). Just enough of them for the tests
 * that open one: showModal sets `open`, close() clears it, records returnValue and fires `close`.
 * Escape in a browser fires `cancel` and then `close`; a test does the same by hand (see escape()).
 * Test setup only: the code under test uses the real methods.
 */
export function installDialogPolyfill(): void {
  const proto = (globalThis.HTMLDialogElement?.prototype ?? HTMLElement.prototype) as HTMLDialogElement;
  if (typeof proto.showModal === "function") return;
  proto.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  proto.close = function (this: HTMLDialogElement, value?: string) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    if (value !== undefined) this.returnValue = value;
    this.dispatchEvent(new Event("close"));
  };
}

/** What the browser does on Escape in a modal dialog. */
export function escape(dialog: HTMLDialogElement): void {
  if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
}
