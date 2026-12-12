import { TOKENS } from "./tokens";

export const STYLES = `
:host { all: initial; }
* { box-sizing: border-box; }
:host {
  ${TOKENS}
  /* \`all: initial\` doesn't reset direction, so on an RTL page the widget would inherit it
     and the thumbnail would sit on the title's first words. The chrome is laid out left to right;
     the text fields carry dir="auto" (popover.ts), so what a visitor types still runs the way it's
     written. */
  direction: ltr;
}

/* Rail */
.bs-rail {
  position: fixed; top: 50%; right: 0; transform: translateY(-50%);
  z-index: 2147483000; display: flex; flex-direction: column; gap: 2px;
  background: var(--bs-surface); border: 1px solid var(--bs-hairline); border-right: none;
  border-radius: var(--bs-radius-lg) 0 0 var(--bs-radius-lg); box-shadow: var(--bs-shadow-pop);
  padding: 6px; font-family: var(--bs-font-sans);
}
.bs-rail[hidden] { display: none; }
.bs-rail button {
  position: relative;
  width: 40px; height: 40px; border: none; background: transparent; border-radius: var(--bs-radius-md);
  cursor: pointer; color: var(--bs-ink); display: grid; place-items: center;
}
.bs-rail button:hover { background: var(--bs-hover); }
.bs-rail button.bs-primary:hover { background: var(--bs-magenta); color: var(--bs-on-magenta); }
.bs-rail svg { width: 20px; height: 20px; }
/* On a touch screen there is no hover, so the tooltip never shows and a visitor would see only a
   camera glyph. A small caption under it says what it's for. */
.bs-rail-label { display: none; }
@media (hover: none) {
  .bs-rail button.bs-primary { width: 52px; height: auto; padding: 6px 0 4px; gap: 2px; grid-auto-flow: row; }
  .bs-rail-label { display: block; font-size: 10px; font-weight: 600; line-height: 1.1; letter-spacing: .01em; }
}
/* 24px tall, so the short axis meets 2.5.8's 24. This target needs it most: dragging needs a
   sustained accurate press, not a tap. The height collides with nothing -- the rail is a
   vertical stack. */
.bs-drag-handle {
  display: grid; place-items: center; height: 24px; margin-bottom: 2px;
  /* The grip's six small dots are ink: in the muted gray they are barely there, and ink reads
     as a handle. */
  color: var(--bs-ink); cursor: grab; touch-action: none; user-select: none;
}
.bs-drag-handle:active { cursor: grabbing; }
.bs-drag-handle svg { width: 18px; height: 14px; }

/* The "Comment" button beside a page selection. Fixed to the viewport, because the
   selection rect it is placed from is in viewport coordinates. 32px tall clears 2.5.8's 24. */
.bs-quote {
  position: fixed; z-index: 2147483000; min-height: 32px; padding: 6px 12px;
  background: var(--bs-ink); color: var(--bs-on-ink); border: none; border-radius: var(--bs-radius-md);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, .45), var(--bs-shadow-pop); font-family: var(--bs-font-sans); font-size: 13px; font-weight: 700;
  cursor: pointer;
}
.bs-quote[hidden] { display: none; }
.bs-quote:focus-visible { outline: 2px solid var(--bs-magenta); outline-offset: 2px; }

/* Hover/focus tooltips on the rail buttons */
.bs-tooltip {
  position: absolute; right: calc(100% + 10px); top: 50%; transform: translateY(-50%);
  background: var(--bs-ink); color: var(--bs-on-ink); padding: 6px 10px; border-radius: var(--bs-radius-sm);
  font-size: 13px; line-height: 1; white-space: nowrap; pointer-events: none;
  opacity: 0; visibility: hidden; transition: opacity var(--bs-dur) var(--bs-ease); box-shadow: var(--bs-shadow-pop);
}
.bs-rail button:hover .bs-tooltip,
.bs-rail button:focus-visible .bs-tooltip { opacity: 1; visibility: visible; }

/* Annotator */
.bs-annotator {
  position: fixed; inset: 0; z-index: 2147483001; cursor: crosshair;
  font-family: var(--bs-font-sans);
}
.bs-annotator canvas.bs-frozen { position: absolute; inset: 0; width: 100%; height: 100%; }
.bs-annotator .bs-frame { position: absolute; inset: 0; border: 3px solid var(--bs-magenta); pointer-events: none; }
/* The prompt, the ✕, the busy note and Comment are ink on the page, so on a dark site they
   would be near-black on near-black (1.02:1). A light hairline ring outlines them on any
   background and is barely there on a light one. */
.bs-annotator .bs-chip {
  position: absolute; top: 16px; left: 50%; transform: translateX(-50%);
  background: var(--bs-ink); color: var(--bs-on-ink); padding: 8px 14px; border-radius: var(--bs-radius-pill);
  font-size: 13px; pointer-events: none; box-shadow: 0 0 0 1px rgba(255, 255, 255, .45); max-width: calc(100vw - 32px); text-align: center; text-wrap: balance;
  /* The ✕ sits inside the pill, after the prompt. max-content: a box centered with left:50%
     only gets half the window as its natural width, so the prompt would wrap on a phone with
     room to spare. */
  width: max-content;
  display: flex; align-items: center; gap: 6px; padding: 4px 4px 4px 14px;
}
/* Shown while a slow screenshot is taken, where the annotator's own chip will appear. */
.bs-busy {
  position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
  background: var(--bs-ink); color: var(--bs-on-ink); padding: 8px 14px; border-radius: var(--bs-radius-pill);
  font-size: 13px; pointer-events: none; box-shadow: 0 0 0 1px rgba(255, 255, 255, .45);
  /* Appended to the shadow root, outside the annotator that sets the widget's face, so without
     this it renders in the browser's default serif. */
  font-family: var(--bs-font-sans);
}
.bs-annotator .bs-cancel {
  flex: none; width: 28px; height: 28px; border: none; padding: 0; display: grid; place-items: center;
  border-radius: var(--bs-radius-pill); background: var(--bs-ink); color: var(--bs-on-ink); cursor: pointer; font-size: 14px;
  pointer-events: auto;
}
.bs-annotator .bs-cancel:hover { background: #2a2b31; }
.bs-annotator .bs-cancel:focus-visible { outline: 2px solid var(--bs-magenta); outline-offset: 1px; }

/* Pin marker */
/* The pin's position is announced here as the arrow keys move it. Visually
   hidden rather than display:none, which would take it out of the accessibility tree and make it
   announce nothing -- the standard clip-rect idiom, so it stays measurable to a screen reader
   while occupying no space on the overlay. */
.bs-pin-live {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0;
}
.bs-pin {
  position: absolute; width: 22px; height: 22px; border-radius: var(--bs-radius-pill);
  background: var(--bs-magenta); border: 3px solid #fff; box-shadow: var(--bs-shadow-sm);
  transform: translate(-50%, -50%); pointer-events: none;
}

/* Popover: a minimal comment card */
.bs-popover {
  position: absolute; z-index: 2147483002; width: 340px; max-width: calc(100vw - 32px);
  background: var(--bs-surface); color: var(--bs-ink); border: 1px solid var(--bs-hairline);
  border-radius: var(--bs-radius-lg); box-shadow: var(--bs-shadow-pop); padding: 14px;
  font-family: var(--bs-font-sans);
  /* Never taller than the window: past that the form scrolls inside itself, so Send can
     always be reached on a short phone screen. */
  max-height: calc(100vh - 16px); overflow-x: hidden; overflow-y: auto;
  /* The popover is a child of .bs-annotator, whose crosshair is for aiming the pin, and
     cursor inherits. Reset here, then say what each kind of control is. */
  cursor: default;
}
.bs-popover input, .bs-popover textarea { cursor: text; }
.bs-popover button, .bs-popover a[href] { cursor: pointer; }
.bs-popover button:disabled { cursor: default; }
/* 24x24, WCAG 2.5.8's minimum.
   A 44x44 box anchored here would span down to y+44, and the title field starts 33px below its
   top, so at z-index 3 it would cover the first ~36px of the field's top edge. Measured: a 44 box
   overlaps the title's rect, and this 24 box, grown UP and LEFT into the popover's own 14px
   padding, ends 9px above it.
   24 rather than 44 deliberately: 24x24 is 2.5.8's normative AA requirement, and 44 is 2.5.5 at
   AAA. Reaching 44 here means giving the card a real header row to sit in, which reshapes the
   primary surface. */
.bs-pop-close {
  position: absolute; top: 5px; left: 6px; z-index: 3; border: none; background: transparent;
  color: var(--bs-muted); cursor: pointer; font-size: 13px; line-height: 1; padding: 0;
  width: 24px; height: 24px; display: grid; place-items: center;
}
/* 64x45, anchored top-right. It is a <button>, so the UA's padding, font and background are
   cleared, leaving the hairline border. */
.bs-pop-thumb {
  position: absolute; top: 12px; right: 12px; width: 64px; height: 45px; border-radius: 7px;
  overflow: hidden; border: 1px solid var(--bs-hairline); background: #eef0f3; padding: 0; font: inherit;
}
.bs-pop-thumb:focus-visible { outline: 2px solid var(--bs-magenta); outline-offset: 2px; }
.bs-pop-thumb canvas { width: 100%; height: 100%; display: block; }
.bs-pop-thumb-pin {
  position: absolute; width: 10px; height: 10px; border-radius: 999px; background: var(--bs-magenta);
  border: 2px solid #fff; transform: translate(-50%, -50%); pointer-events: none;
}
/* The large view. Fixed to the viewport, with a 32px margin all round; the frame takes the capture's
   own aspect ratio and the largest width that fits both axes, so the picture is never distorted. */
.bs-viewer {
  position: fixed; inset: 0; z-index: 2147483004; display: grid; place-items: center;
  background: rgba(0, 0, 0, .78); cursor: default; outline: none;
  /* The top 56px is the close button's row (8px + 40px + 8px), so it never lies on the image. */
  padding: 56px 32px 32px;
}
.bs-viewer-frame {
  position: relative; aspect-ratio: var(--viewer-ratio, 1.6);
  width: min(calc(100vw - 64px), calc((100vh - 88px) * var(--viewer-ratio, 1.6)));
  border: 1px solid var(--bs-hairline); background: #eef0f3; box-shadow: var(--bs-shadow-pop);
}
.bs-viewer-frame canvas { width: 100%; height: 100%; display: block; }
.bs-viewer-pin {
  position: absolute; width: 22px; height: 22px; border-radius: var(--bs-radius-pill);
  background: var(--bs-magenta); border: 3px solid #fff; box-shadow: var(--bs-shadow-sm);
  transform: translate(-50%, -50%); pointer-events: none;
}
.bs-viewer-close {
  position: absolute; top: 8px; right: 8px; width: 40px; height: 40px; border: none;
  border-radius: var(--bs-radius-pill); background: var(--bs-ink); color: var(--bs-on-ink);
  font-size: 16px; line-height: 1; display: grid; place-items: center; padding: 0;
}
.bs-viewer-close:focus-visible { outline: 2px solid var(--bs-magenta); outline-offset: 2px; }
/* The close button hangs 5px down into the card's padding and is 24 tall, so it ends 29px
   below the card's top. 24 here puts the title at 38, measured 9px clear. The thumbnail is
   positioned on the card and does not move. */
.bs-pop-body { padding-top: 24px; }
.bs-popover .bs-title {
  width: 100%; border: none; background: none; padding: 2px 0; color: var(--bs-ink);
  font-family: var(--bs-font-display); font-weight: 500; font-size: 22px; letter-spacing: -.01em;
  /* A textarea that grows to three lines (popover.ts), then scrolls. */
  display: block; resize: none; overflow-y: auto; line-height: 1.25; max-height: calc(3 * 1.25em + 4px);
}
/* Says the screenshot couldn't be taken, above the fields it does not change. */
.bs-popover .bs-shot-failed { margin: 0 0 8px; font-size: 12.5px; color: var(--bs-muted); line-height: 1.4; }
/* The popover renders no visible <label> for either field (their accessible names come from
   aria-label), so for a sighted reporter the placeholder IS the label, and it needs real
   contrast. --bs-muted is 5.25:1 on the white card, and already the popover's other secondary
   text (close, name, credit). */
.bs-popover .bs-title::placeholder { color: var(--bs-muted); }
.bs-popover .bs-title.bs-invalid, .bs-popover .bs-title.bs-invalid::placeholder { color: var(--bs-error); }
/* The preview is 64px wide at right:12px, so it covers the rightmost 76px of the card, and a
   full-width title would run underneath it. Scoped with :has() so a popover with no screenshot
   keeps its full width. The box is narrowed rather than padded on the right: padding moves the
   TEXT clear but leaves the input's box under the preview, so a click on the field's right end
   lands on the preview's canvas. Hit-tested in test/browser/popover-layout.browser.ts, since
   nothing in jsdom has a layout to hit. */
.bs-popover:has(.bs-pop-thumb) .bs-title { width: calc(100% - 80px); }
/* The counter takes the title's width (keep the two numbers equal), so its right-aligned
   text ends where the title's box ends instead of under the preview at the card's edge. */
.bs-popover:has(.bs-pop-thumb) .bs-title-count { width: calc(100% - 80px); }
/* Sits under the title, right-aligned to where the count matters. Empty until the
   limit is close, and :empty collapses it so the card does not reserve a line for nothing. */
.bs-popover .bs-title-count {
  font-size: 11.5px; color: var(--bs-muted); text-align: right; margin-top: 2px; line-height: 1.4;
}
.bs-popover .bs-title-count:empty { display: none; }
.bs-popover .bs-desc {
  width: 100%; border: none; background: none; padding: 2px 0; margin-top: 2px; resize: none;
  min-height: 40px; font: inherit; font-size: 14px; color: #3a3a40;
  /* The box auto-grows to a cap in popover.ts; past that this makes the tail
     reachable instead of clipped. */
  overflow-y: auto;
}
.bs-popover .bs-desc::placeholder { color: var(--bs-muted); }
/* Past its height cap the description scrolls with no scrollbar to say so, and its edge
   line is cut through. A soft fade at whichever edge has more text (popover.ts sets the classes). */
.bs-popover .bs-desc.bs-more-below { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 16px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 16px), transparent); }
.bs-popover .bs-desc.bs-more-above { -webkit-mask-image: linear-gradient(to top, #000 calc(100% - 16px), transparent); mask-image: linear-gradient(to top, #000 calc(100% - 16px), transparent); }
.bs-popover .bs-desc.bs-more-above.bs-more-below { -webkit-mask-image: linear-gradient(to bottom, transparent, #000 16px, #000 calc(100% - 16px), transparent); mask-image: linear-gradient(to bottom, transparent, #000 16px, #000 calc(100% - 16px), transparent); }
/* The selected text, quoted and fixed: a bar on the left like the quote in the issue, a
   remove button on the right. A long selection scrolls inside it rather than pushing Send away. */
.bs-quoted { display: flex; align-items: flex-start; gap: 6px; margin-top: 10px; }
.bs-quoted-text {
  flex: 1; margin: 0; padding: 2px 0 2px 10px; border-left: 3px solid var(--bs-hairline);
  font-size: 13.5px; color: var(--bs-muted); white-space: pre-wrap; overflow-wrap: anywhere;
  max-height: 6.5em; overflow-y: auto;
}
.bs-quoted-text:focus-visible { outline: 2px solid var(--bs-magenta); outline-offset: 2px; }
.bs-quoted-remove {
  flex: none; width: 24px; height: 24px; border: none; background: transparent; border-radius: 6px;
  color: var(--bs-muted); cursor: pointer; font-size: 12px; line-height: 1; padding: 0;
}
.bs-quoted-remove:hover { color: var(--bs-ink); background: var(--bs-hairline); }
.bs-rewrite {
  font: inherit; font-size: 12px; font-weight: 600; color: var(--bs-muted); background: transparent;
  border: none; padding: 4px 0; min-height: 24px; cursor: pointer; text-decoration: underline;
  text-underline-offset: 2px;
}
.bs-rewrite:hover { color: var(--bs-ink); }
/* The fields are borderless, so focus would otherwise show nothing at all. A 2px accent line
   under the focused field, inside the card's own spacing. */
.bs-popover .bs-title:focus, .bs-popover .bs-desc:focus { outline: none; box-shadow: 0 2px 0 0 var(--bs-magenta); }
.bs-popover .bs-status { font-size: 12.5px; color: var(--bs-error); margin-top: 10px; }
.bs-popover .bs-status:empty { display: none; }
/* The left group wraps inside itself, beside Send, and nothing in it wraps its own text
   (popover-tags.browser.ts). As one row that could not wrap, three expanded tags would squeeze
   their own names onto two lines and push "＋ Your name" under Send. */
.bs-pop-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin-top: 16px; border-top: 1px solid #f0eee8; padding-top: 11px;
}
/* "Discard this report?" above the footer, when a form with typed text is closed. */
.bs-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; padding: 8px 10px; border-radius: var(--bs-radius-md); background: var(--bs-hover); font-size: 12.5px; color: var(--bs-ink); }
/* The question takes its own line: beside two buttons it would leave "Discard" wrapped alone
   underneath. */
.bs-confirm-q { flex: 1 1 100%; font-weight: 600; }
.bs-confirm button { font: inherit; font-weight: 600; min-height: 24px; padding: 3px 10px; border-radius: var(--bs-radius-pill); cursor: pointer; }
.bs-confirm-keep { border: 1px solid #8a877f; background: var(--bs-surface); color: var(--bs-ink); }
.bs-confirm-discard { border: 1px solid transparent; background: transparent; color: var(--bs-error); }
.bs-pop-left { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; min-width: 0; flex: 1 1 0; }
.bs-tag { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
/* A project with no tags renders an empty group; collapsed, so "＋ Your name" sits on the
   column's edge instead of 10px in. */
.bs-tag:empty { display: none; }
/* One focus ring for every control in the form, as the rail and Comment already have. */
.bs-popover button:focus-visible { outline: 2px solid var(--bs-magenta); outline-offset: 2px; }
.bs-tag-add {
  border: 1px dashed #8a877f; background: transparent; font: inherit; font-weight: 600; font-size: 11.5px;
  color: var(--bs-muted); padding: 4px 11px; border-radius: 999px; cursor: pointer; min-height: 24px;
}
.bs-tag-add:hover { color: var(--bs-ink); border-color: var(--bs-muted); }
.bs-tag-chip {
  /* The design system's control edge (--ds-control-line, 3:1 on white), the contrast WCAG 1.4.11
     asks of a control's boundary. */
  border: 1px solid #8a877f; background: transparent; font: inherit; font-weight: 600; font-size: 11px;
  color: var(--bs-muted); padding: 3px 10px; border-radius: 999px; cursor: pointer;
  display: inline-flex; align-items: center; white-space: nowrap; min-height: 24px;
}
.bs-tag-chip.on { background: var(--bs-magenta); color: var(--bs-on-magenta); border-color: var(--bs-magenta); }
.bs-tag-swatch { display: inline-block; width: 7px; height: 7px; border-radius: 999px; margin-right: 5px; flex: none; }
/* On a selected chip the dot sits on the accent fill and could vanish into it without this ring. */
.bs-tag-chip.on .bs-tag-swatch { box-shadow: 0 0 0 1.5px #fff; }
/* Inline text doing a button's job still has to be pressable, so it is at least 24px tall;
   min-height rather than height so nothing taller gets clipped. */
/* It wears the "＋ Tag" pill beside it, so the footer's two optional extras look alike and
   pressable: as bare muted text, "＋ Your name" would read as a caption, not a control. */
.bs-pop-name { font: inherit; font-size: 11.5px; font-weight: 600; color: var(--bs-muted); background: transparent;
  border: 1px dashed #8a877f; border-radius: 999px; padding: 4px 11px; cursor: pointer; white-space: nowrap;
  min-height: 24px; display: inline-flex; align-items: center;
  /* inline-flex makes the "as " text and the <b> separate flex items, and the space that
     ends the text is collapsed away, so it would read "asJane Doe". The gap puts the space back. */
  gap: .3em; }
.bs-pop-name:hover { color: var(--bs-ink); border-color: var(--bs-muted); }
.bs-pop-name b { color: var(--bs-ink); font-weight: 600; }
.bs-pop-namewrap .bs-name { font: inherit; font-size: 12px; border: 1px solid var(--bs-hairline); border-radius: 6px; padding: 2px 6px; width: 108px; min-height: 24px; }
/* iOS Safari zooms the page into any field under 16px when it is focused. On a touch
   screen the small fields go to 16px; the title is already larger. */
@media (pointer: coarse) {
  .bs-popover .bs-desc, .bs-pop-namewrap .bs-name { font-size: 16px; }
}
.bs-popover .bs-send {
  background: var(--bs-magenta); color: var(--bs-on-magenta); border: none; border-radius: var(--bs-radius-md);
  padding: 8px 16px; font: inherit; font-weight: 700; font-size: 14px; cursor: pointer; flex: none;
  display: inline-flex; align-items: center; gap: 7px;
  /* Wide enough for its longest label ("Submitting…", "Submit again") in the common system fonts,
     so a failure or a send doesn't change its width and re-wrap the tags beside it. A wider font
     gets more: popover.ts measures the labels as rendered and raises this. */
  min-width: 9em; justify-content: center;
}
/* The faded Submitting… and Submitted state, drawn from the site's accent so a green site's
   button does not turn pink as it sends. Faded is fine: an inactive control is exempt from the
   4.5:1 rule. Sending is aria-disabled rather than disabled, so focus stays on it; the two look
   the same. */
.bs-popover .bs-send:disabled { background: var(--bs-magenta-tint); color: var(--bs-magenta-press); cursor: default; }
.bs-popover .bs-send[aria-disabled="true"] { background: var(--bs-magenta-tint); color: var(--bs-magenta-press); cursor: default; }
.bs-popover.bs-sending .bs-title, .bs-popover.bs-sending .bs-desc { opacity: .5; pointer-events: none; }
.bs-send-spin { width: 11px; height: 11px; border: 2px solid currentColor; border-top-color: transparent; border-radius: 999px; animation: bs-spin .7s linear infinite; }
@keyframes bs-spin { to { transform: rotate(360deg); } }

.bs-pop-credit { text-align: center; font-size: 10.5px; color: var(--bs-muted); margin-top: 10px; letter-spacing: .02em; }

/* Success: the notice under the fields, and its visually hidden form (the standard clip-rect idiom,
   so a screen reader still announces it) */
.bs-popover .bs-notice { font-size: 12.5px; color: var(--bs-muted); margin-top: 10px; }
/* Never display:none while empty: a live region that enters the tree together with its text is
   often not announced. Collapse it instead. */
.bs-popover .bs-notice:empty { margin: 0; min-height: 0; }
.bs-popover .bs-notice.bs-vh {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0;
}
.bs-popover:focus { outline: none; }
/* When the screenshot fails the form is the whole overlay, and the page behind is inert.
   A dimmed backdrop says so; without one the page would look usable and ignore every click. */
.bs-popover.bs-pop-alone { box-shadow: 0 0 0 100vmax rgba(0, 0, 0, .35), var(--bs-shadow-pop); }
`;
