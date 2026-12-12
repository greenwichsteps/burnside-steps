import { esc } from "./dom";

/**
 * Every status the admin panels write goes through here, so where focus lands after a
 * failure is one rule rather than a decision at every call site.
 *
 * THE RULE, in three outcomes (a message is a `.ds-message`; a field error sits on its field):
 *
 *   - A failure that names a field ("each origin must be a valid ...", "invalid setup token")
 *     moves focus to THAT field, so the next keystroke fixes it. Which field is looked up from the
 *     server's error token per screen (FIELDS below), not guessed from which button was pressed:
 *     the project editor's Save can fail on the id, the origins, the accent or the destination.
 *     If focus landed and the field sits in a `.ds-field`, the sentence is written on the field
 *     (markInvalid: red border, the hint becomes the error, aria-invalid, aria-describedby) and
 *     the message region is emptied (unless the field was ALREADY focused: focus() then moves
 *     nothing and announces nothing, so the sentence goes to the region as visually hidden text);
 *     the next keystroke gives the hint back and empties it. If focus landed but
 *     the field has no `.ds-field`, the sentence goes to the message.
 *   - A failure that names no usable field (a dropped connection, a 500, a mapped field that is
 *     hidden or disabled so focus() did nothing) says the sentence in the message and leaves focus
 *     on the control the operator pressed, putting it back there if the request took it away. Focus
 *     does NOT go to the message.
 *   - A success never moves focus. The operator was not interrupted and may be moving on.
 *
 * A form with exactly one field and Enter-to-submit on it (sign-in) passes `field`
 * and sends focus there on ANY failure, including a dropped connection: that field is both what to
 * fix and where pressing Enter retries.
 *
 * WHY NOT THE MESSAGE for the no-field case. Every status container is a `role="status"` live
 * region (guarded by status-announced.spec.ts). Focusing the container announces it as the focused
 * element AND as a live update, so a screen reader can say it twice; focusing a wrapper or the
 * badge inside it does the same, because the live region still fires. (A field error written on the
 * field is announced through the field's own aria-describedby, and the emptied message region
 * announces nothing.) The pressed control is where a retry happens, and the live region announces
 * the reason exactly once. Same construction the field case uses, and the widget's empty-title
 * handling.
 */

export function say(msg: HTMLElement, tone: "danger" | "success", text: string): void {
  msg.innerHTML = `<p class="ds-message ds-message--${tone}">${esc(text)}</p>`;
}

/** The one-shot `input` handler per marked field, and the live region holding its hidden copy. */
const clearers = new WeakMap<HTMLElement, () => void>();
const hiddenIn = new WeakMap<HTMLElement, HTMLElement>();

const tokens = (v: string | null) => (v ?? "").split(/\s+/).filter(Boolean);

/**
 * Shows `text` on the field itself. Returns false, touching nothing, when the field is not in a
 * `.ds-field`. The wrapper's `[data-field-hint]` becomes the error (its original text is kept in
 * `data-original`), or one is created; the next `input` on the wrapper undoes all of it.
 */
export function markInvalid(field: HTMLElement, text: string): boolean {
  const wrap = field.closest<HTMLElement>(".ds-field");
  if (!wrap) return false;
  let hint = wrap.querySelector<HTMLElement>("[data-field-hint]");
  if (!hint) {
    hint = document.createElement("p");
    hint.className = "ds-help";
    hint.setAttribute("data-field-hint", "");
    hint.setAttribute("data-created", "");
    hint.id = `${field.id}-hint`;
    wrap.append(hint);
  } else if (!hint.hasAttribute("data-original")) {
    hint.setAttribute("data-original", hint.textContent ?? "");
    // A hint kept on the page empty and hidden (the repository field's) shows the error.
    if (hint.hidden) { hint.setAttribute("data-was-hidden", ""); hint.hidden = false; }
  }
  if (!hint.id) hint.id = `${field.id}-hint`;
  hint.textContent = text;
  if (!field.hasAttribute("data-prev-describedby")) {
    field.setAttribute("data-prev-describedby", field.getAttribute("aria-describedby") ?? "\0");
  }
  const ids = tokens(field.getAttribute("aria-describedby"));
  if (!ids.includes(hint.id)) field.setAttribute("aria-describedby", [...ids, hint.id].join(" "));
  field.setAttribute("aria-invalid", "true");
  wrap.setAttribute("data-invalid", "");
  // Registered once per mark: a second mark must not stack a second listener, and clearInvalid
  // removes it, so a manual clear followed by a new mark does not either.
  if (!clearers.has(field)) {
    const onInput = () => clearInvalid(field);
    clearers.set(field, onInput);
    wrap.addEventListener("input", onInput, { once: true });
  }
  return true;
}

/** The exact inverse of markInvalid. Harmless on a field that is not marked. */
export function clearInvalid(field: HTMLElement): void {
  const wrap = field.closest<HTMLElement>(".ds-field");
  if (!wrap) return;
  const hint = wrap.querySelector<HTMLElement>("[data-field-hint]");
  if (hint) {
    if (hint.hasAttribute("data-created")) hint.remove();
    else if (hint.hasAttribute("data-original")) {
      hint.textContent = hint.getAttribute("data-original");
      hint.removeAttribute("data-original");
      if (hint.hasAttribute("data-was-hidden")) { hint.hidden = true; hint.removeAttribute("data-was-hidden"); }
    }
  }
  const prev = field.getAttribute("data-prev-describedby");
  if (prev !== null) {
    if (prev === "\0") field.removeAttribute("aria-describedby");
    else field.setAttribute("aria-describedby", prev);
    field.removeAttribute("data-prev-describedby");
  }
  field.removeAttribute("aria-invalid");
  wrap.removeAttribute("data-invalid");
  const onInput = clearers.get(field);
  if (onInput) wrap.removeEventListener("input", onInput);
  clearers.delete(field);
  const live = hiddenIn.get(field);
  if (live) live.replaceChildren();
  hiddenIn.delete(field);
}

/** Announces a failure and moves focus by the rule above. `token` is the server's `error`. */
export function fail(
  msg: HTMLElement,
  text: string,
  where: { field?: HTMLElement | null; token?: unknown; fields?: Record<string, string>; control?: HTMLElement | null },
): void {
  const id = typeof where.token === "string" ? where.fields?.[where.token] : undefined;
  const field = where.field ?? (id ? document.getElementById(id) : null);
  // A mapped field that cannot take focus -- disabled, or inside a destination card hidden for a
  // kind not selected, where focus() silently does nothing -- falls through to the control rather
  // than leaving focus wherever the request left it. Checked by where focus LANDED, not predicted.
  const wasFocused = !!field && document.activeElement === field;
  field?.focus();
  if (field && document.activeElement === field) {
    if (!markInvalid(field, text)) say(msg, "danger", text);
    else if (wasFocused) {
      // focus() was a no-op, so no focus event will read the field's description. The live region
      // is the one announcement: the sentence as visually hidden text, so a sighted operator sees
      // it once (on the field) and assistive tech hears it once. clearInvalid empties it again.
      msg.innerHTML = `<p class="app-sr-only">${esc(text)}</p>`;
      hiddenIn.set(field, msg);
    } else msg.replaceChildren();
    return;
  }
  say(msg, "danger", text);
  where.control?.focus();
}

/**
 * Error tokens that name a field, per screen. Keys are the wire tokens in messages.ts; a test
 * asserts every key here is one, so a renamed token fails loudly instead of silently falling back
 * to the control.
 */
export const FIELDS = {
  // The project page. Site addresses are rows, so an origins error lands on the first;
  // the mode and tracker are radio groups, so their errors land on the first radio of each.
  editor: {
    "id must be [a-z0-9-]{1,40}": "id",
    "project id taken": "id",
    "origins must be a string[]": "origin-0",
    "at most 50 origins": "origin-0",
    "each origin must be a valid scheme://host[:port]": "origin-0",
    "teamId required": "teamId",
    "linear teamId required": "teamId",
    "invalid mode": "mode-on",
    "access key must be at least 16 characters": "accessKey",
    "access key required": "accessKey",
    "access key must be at most 256 characters": "accessKey",
    "name must be text of at most 100 characters": "name",
    "invalid key param": "keyParam",
    "theme.accent must be a six-digit hex color, e.g. #0a2540": "accent",
    "unknown destination kind": "destKind-linear",
    "github owner and repo required": "ghRepo",
    "github owner and repo must be plain names": "ghRepo",
    "gitlab projectId required": "glProject",
    "gitlab host is not allow-listed; add it to GITLAB_ALLOWED_HOSTS (gitlab.com needs no configuration)": "glHost",
  },
  claim: {
    "invalid setup token": "setupToken",
    "password must be ≥8 chars": "pw",
  },
} satisfies Record<string, Record<string, string>>;
