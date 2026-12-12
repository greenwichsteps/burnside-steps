import { esc, apiFor, oneAtATime } from "./dom";
import { readableDate } from "./dates";
import { errorMessage } from "./messages";
import { fail, say } from "./status";
import { confirmThen } from "./confirm";
import { isStale, mountShell, navigate, pagehead, screenTicket } from "./shell";
import { addConnection, connectionLabel, loadConnections, withConnection, type Connection } from "./connections";
import type { PanelHost } from "./panel-host";
import { COPY as SIGN_IN, oauthFormHtml, startLinearSignIn, wireOAuthForm } from "./linear-oauth";

/**
 * The Integrations screen: one section per tracker, in one of two states.
 *
 * NOT CONNECTED shows how to get a key (numbered steps, what it needs to be allowed to do, a link
 * to where it is made) and one field with one button. Connect is a single step: the relay checks
 * the key with the tracker before it saves it, so there is no separate test-then-save.
 *
 * CONNECTED says whose key it is and offers Check again (see canCheck), Rename, Replace key and
 * Disconnect, with Add another under them. A key set by LINEAR_TOKEN in the relay's environment can
 * be renamed (the relay stores the name alone, never a copy of the key) and replaced: Replace key
 * saves a key here that is used ahead of LINEAR_TOKEN. It offers no Disconnect, which would only
 * clear its name. A saved key with LINEAR_TOKEN behind it does offer Disconnect: Linear then goes
 * back to the environment's key, and the question says so.
 *
 * SEVERAL KEYS. A tracker can hold more than one key ("connection"). With one, the section is the
 * connected layout above. With two or more, each key is a row: its name, last four, when it was
 * added and which projects file through it, with its own Check again, Rename, Replace key and
 * Disconnect. One key's controls carry the tracker's ids (`linear-check`); a row's carry the
 * connection's too (`linear-<id>-check`).
 * Replace key on a key projects use asks first, naming the projects that will file with the new
 * key; on a key nothing uses it saves at once.
 *
 * Focus. A successful Connect re-renders the screen, and the success IS the new state, so no
 * message is written into a region that is about to be replaced. Focus goes to the status line, a
 * stable named target, never <body> and never a live region.
 *
 * The connect form is exported separately (`connectFormHtml`, `wireConnect`) because the first-run
 * screen shows the same form. Its element ids carry a prefix so the two never collide on a page.
 */

export type TrackerKind = "linear" | "github" | "gitlab";

/**
 * `about` is the tracker's line under its choice in Connect a tracker; `hint` sits under the key
 * field; `settingsNote` follows the settings link.
 */
export const TRACKERS: Record<TrackerKind, { name: string; about: string; steps: string[]; permissions: string; settingsUrl: string; linkLabel: string; settingsNote?: string; label: string; placeholder: string; hint: string }> = {
  linear: {
    name: "Linear",
    about: "In a Linear team you choose.",
    steps: [
      "Choose New API key and name it Burnside Steps.",
      "Copy the API key and paste it below.",
    ],
    permissions: "Full access, or write and create-issue access on the teams that will receive feedback.",
    settingsUrl: "https://linear.app/settings/account/security",
    linkLabel: "Open Linear's API keys page",
    label: "API key",
    placeholder: "lin_…",
    hint: "Burnside Steps uses this API key to create issues in Linear. After you connect it, only its last four characters are shown.",
  },
  github: {
    name: "GitHub",
    about: "In a GitHub repository.",
    steps: [
      "Name it Burnside Steps and choose the repositories that will receive feedback.",
      "Generate it, copy it and paste it below.",
    ],
    permissions: "Recommended: a fine-grained token limited to the repositories you want feedback in, with Issues set to Read and write. A fine-grained token covers one account or organization, so add one for each. A classic token with the repo scope also works, but it can reach every repository you can.",
    settingsUrl: "https://github.com/settings/personal-access-tokens/new",
    linkLabel: "Create a GitHub token",
    label: "API key",
    placeholder: "ghp_… or github_pat_…",
    hint: "Burnside Steps uses this API key to create issues in your repository. After you connect it, only its last four characters are shown.",
  },
  gitlab: {
    name: "GitLab",
    about: "In a GitLab project on gitlab.com or your own GitLab server.",
    steps: [
      "Name it Burnside Steps and select the api scope.",
      "Create it, copy it and paste it below.",
    ],
    permissions: "A personal or project access token with the api scope.",
    settingsUrl: "https://gitlab.com/-/user_settings/personal_access_tokens",
    linkLabel: "Create a GitLab token",
    settingsNote: "If you use your own GitLab server, open your avatar there, then Preferences, then Access tokens.",
    label: "API key",
    placeholder: "glpat-…",
    hint: "Burnside Steps uses this API key to create issues in your GitLab project. After you connect it, only its last four characters are shown.",
  },
};

const KINDS = Object.keys(TRACKERS) as TrackerKind[];

/** What a tracker choice says it does. On a gitlabComOnly host, GitLab is gitlab.com alone. */
export const trackerAbout = (kind: TrackerKind, host?: PanelHost): string =>
  kind === "gitlab" && host?.gitlabComOnly ? "In a GitLab project on gitlab.com." : TRACKERS[kind].about;

/**
 * Where a GitLab token is made, on the server a project names. Anything that is not a
 * plain host name (with an optional port) falls back to gitlab.com, so a typed value can never
 * become a link to another scheme or path.
 */
export function gitlabTokenUrl(serverHost: string): string {
  const h = serverHost.trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(h) ? `https://${h}/-/user_settings/personal_access_tokens` : TRACKERS.gitlab.settingsUrl;
}

/** The ids a connect form carries, so the form, its wiring and its error map agree. */
const ids = (kind: TrackerKind, prefix: string) => ({ token: `${prefix}${kind}-token`, connect: `${prefix}${kind}-connect`, msg: `${prefix}${kind}-msg` });

/** The error tokens the relay returns for a key, mapped to the field that holds it. */
const tokenFields = (id: string) => ({ "token required": id, "auth failed": id, "no token configured": id });

/**
 * The not-connected body: how to get a key, what it needs, the field, Connect and a message region.
 * With `oauth` (Linear, on a relay with a Linear app configured) Connect Linear comes
 * first, and all of that waits behind Paste a key instead. `connectLabel` names the button:
 * Connect, or Replace API key on the form that replaces one.
 */
export function connectFormHtml(kind: TrackerKind, idPrefix: string, oauth = false, host?: PanelHost, cancelId?: string, connectLabel = "Connect"): string {
  // A form opened from a connected tracker (Add another, Replace key) can be closed
  // again: Cancel sits beside Connect, or, with a sign-in offered, under both ways in.
  if (kind === "linear" && oauth) return `${oauthFormHtml(idPrefix, keyFormHtml(kind, idPrefix, host))}${cancelId ? `<div>${cancelButton(cancelId)}</div>` : ""}`;
  return keyFormHtml(kind, idPrefix, host, cancelId, connectLabel);
}

/** A Cancel that closes the form it sits in; `openForm` wires it. */
const cancelButton = (id: string): string => `<button type="button" class="ds-btn ds-btn--secondary" id="${id}">Cancel</button>`;

/**
 * Shows `html` in `container` and focuses nothing (the caller does). Its Cancel,
 * `<container id>-cancel`, empties and hides the form and puts focus back on the button that opened
 * it, looked up by id at the press: a Disconnect question's "Keep it" puts back a new node. Wired
 * on the container, so a question that replaces Connect and Cancel together and is kept leaves
 * Cancel live.
 */
function openForm(container: HTMLElement, openerId: string, html: string): void {
  container.innerHTML = html;
  container.hidden = false;
  container.onclick = (e) => {
    if (!(e.target as Element).closest(`#${container.id}-cancel`)) return;
    container.hidden = true;
    container.innerHTML = "";
    document.getElementById(openerId)?.focus();
  };
}

function keyFormHtml(kind: TrackerKind, idPrefix: string, host?: PanelHost, cancelId?: string, connectLabel = "Connect"): string {
  const t = TRACKERS[kind];
  const i = ids(kind, idPrefix);
  // A gitlabComOnly host reaches only gitlab.com, so a note about a GitLab server of your own is
  // wrong there.
  const note = kind === "gitlab" && host?.gitlabComOnly ? undefined : t.settingsNote;
  // Step 1 IS the link, rather than a pointer to one in a paragraph after the steps.
  const link = `<a class="ds-link" id="${i.token}-settings" href="${esc(t.settingsUrl)}" target="_blank" rel="noopener">${esc(t.linkLabel)} (opens in a new tab)</a>${note ? `. ${esc(note)}` : ""}`;
  // The how-to is one block under its own subheading, so it reads as instructions for the field
  // below rather than as the loudest thing in the section.
  return `<div class="ds-stack ds-stack--tight"><h3 class="app-subhead" id="${i.token}-how">Get an API key from ${esc(t.name)}</h3>
    <ol class="ds-stack ds-stack--tight app-numbered" role="list"><li>${link}</li>${t.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    <p>${esc(t.permissions)}</p></div>
    <div class="ds-field"><label class="ds-label" for="${i.token}">${esc(t.label)}</label><input class="ds-input" id="${i.token}" type="password" placeholder="${esc(t.placeholder)}" autocomplete="off" aria-describedby="${i.token}-hint"><p class="ds-help" data-field-hint id="${i.token}-hint">${esc(t.hint)}</p></div>
    <div id="${i.msg}" role="status"></div>
    <div class="ds-stack ds-stack--tight"><div${cancelId ? ` class="app-actions"` : ""}><button type="button" class="ds-btn ds-btn--accent" id="${i.connect}" aria-describedby="${i.connect}-help">${esc(connectLabel)}</button>${cancelId ? cancelButton(cancelId) : ""}</div><p class="ds-note" id="${i.connect}-help">Burnside Steps checks the API key with the tracker before saving it.</p></div>`;
}

/**
 * Wires the Connect button `connectFormHtml` rendered. It adds a new connection (POST), or with
 * `opts.replace` puts the new key on that connection (PUT). On success the callback owns
 * everything after the save, the re-render and where focus goes; this writes no success message,
 * because the region it would write into is about to be replaced. `verified` is false when the
 * relay saved the key without being able to reach the tracker to check it. `opts.host` is read at
 * the press, for a new GitLab key: the project page passes its GitLab host field. `opts.oauth` is
 * the screen a Linear sign-in started from this form returns to; pass it whenever the form was
 * rendered with `oauth`. `opts.draft` reads a new project's form, kept across the trip to Linear
 * instead of asking to leave it.
 */
export function wireConnect(
  host: PanelHost,
  kind: TrackerKind,
  idPrefix: string,
  onConnected: (result: { verified: boolean; connection: Connection }) => Promise<void>,
  opts: { replace?: string; host?: () => string | undefined; oauth?: string; draft?: () => unknown } = {},
): void {
  const api = apiFor(host.apiBase);
  const i = ids(kind, idPrefix);
  if (kind === "linear" && opts.oauth) wireOAuthForm(host, idPrefix, opts.oauth, opts.draft);
  const button = document.getElementById(i.connect) as HTMLButtonElement | null;
  if (!button) return;
  button.onclick = async () => {
    // One request at a time: a second press would add the same key as a second connection.
    if (button.disabled) return;
    const token = (document.getElementById(i.token) as HTMLInputElement).value.trim();
    const where = { fields: tokenFields(i.token), control: button };
    // A gitlabComOnly host reaches gitlab.com alone, so its GitLab keys can be checked there. On a
    // relay you run, a key with no host may be for your own server, and the relay won't guess.
    const gitlabHost = kind === "gitlab" && host.gitlabComOnly ? "gitlab.com" : undefined;
    button.disabled = true;
    const r = opts.replace === undefined
      ? await addConnection(host.apiBase, kind, token, undefined, opts.host?.() || gitlabHost)
      : await (async () => {
        const { status, body } = await putKey(api, kind, opts.replace!, token, gitlabHost);
        return status === 200 && body.connection
          ? { ok: true as const, connection: body.connection as Connection, verified: body.verified !== false }
          : { ok: false as const, error: body.error, status };
      })();
    // The page this form was on may be gone (another screen, another project): its answer
    // belongs to it, not to whatever is showing now.
    if (!button.isConnected) return;
    button.disabled = false;
    if (r.ok) return onConnected({ verified: r.verified, connection: r.connection });
    fail(document.getElementById(i.msg)!, errorMessage(r.error, r.status), { ...where, token: r.error });
  };
}

/** Puts a new key on an existing connection. The relay checks the id before it builds a storage key. */
const putKey = (api: ReturnType<typeof apiFor>, kind: TrackerKind, id: string, token: string, host?: string) =>
  api(`/integrations/${kind}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ token, ...(host ? { host } : {}) }) });

const ENV_VAR: Partial<Record<TrackerKind, string>> = { linear: "LINEAR_TOKEN" };

// The aside is the tracker's name and, once connected, the Connected badge on its line. No sentence
// under it: one would repeat the page's lede.
const sectionHtml = (kind: TrackerKind, body: string, connected: boolean): string => {
  const t = TRACKERS[kind];
  const badge = connected ? `<span class="ds-badge ds-badge--success">Connected</span>` : "";
  return `<section class="ds-settings__section" aria-labelledby="sec-${kind}-title"><div class="ds-settings__aside"><div class="row--start"><h2 class="ds-card__title" id="sec-${kind}-title">${esc(t.name)}</h2>${badge}</div></div><div class="ds-settings__body ds-stack">${body}</div></section>`;
};

const since = (ms?: number) => (typeof ms === "number" ? ` since ${readableDate(ms)}` : "");

/** A name the relay made up from the last four (`Linear ····abcd`) says nothing the line does not. */
// A sign-in carries no last four, so there is no made-up name to compare with.
const ownName = (kind: TrackerKind, c: Connection): string | undefined =>
  c.name && !(c.last4 && c.name === `${TRACKERS[kind].name} ····${c.last4}`) ? c.name : undefined;

/**
 * The one-key status line's text, unescaped (the caller escapes it into HTML or sets it as text).
 */
const statusText = (kind: TrackerKind, c: Connection): string => {
  const name = ownName(kind, c);
  // A sign-in has no key: the workspace here, the person on the line under it.
  if (c.kind === "oauth") return `Connected to ${name || TRACKERS[kind].name}${since(c.addedAt)}`;
  // `last4` is optional: a key without one never reads "the key ending" and nothing.
  const base = kind === "linear" && c.viewer ? `Connected to ${name || TRACKERS[kind].name} as ${c.viewer}`
    : !c.last4 ? `Connected to ${name || TRACKERS[kind].name}`
    : name ? `Connected as ${name}, with the API key ending ${c.last4}` : `Connected with the API key ending ${c.last4}`;
  return `${base}${since(c.addedAt)}`;
};

/** The notes a key set in, or backed by, the relay's environment carries. */
function envNote(kind: TrackerKind, c: Connection): string {
  const env = ENV_VAR[kind];
  if (c.fromEnv) return `<p class="ds-note">This API key comes from ${env ?? "a setting"} in this relay's configuration. Replace API key saves a different one here, which is used instead.</p>`;
  // A key saved here with the environment's behind it: removing it hands the job back to LINEAR_TOKEN.
  // A sign-in has no Replace key to point at.
  if (c.envFallback && c.kind === "oauth") return `<p class="ds-note">This relay's environment also sets ${env ?? "an API key"}. The sign-in saved here is used first.</p>`;
  if (c.envFallback) return `<p class="ds-note">This relay's environment also sets ${env ?? "an API key"}. The API key saved here is used first. Replace API key changes it.</p>`;
  return "";
}

/** Who a sign-in is. */
const signInWho = (c: Connection): string =>
  c.kind === "oauth" && c.viewer ? `<p class="ds-note">${esc(SIGN_IN.signedIn(c.viewer))}</p>` : "";

/**
 * Whether Linear has since taken a sign-in's access away. Said after the connection's details,
 * right above the buttons, so it doesn't split who it is from where it's used, and it sits next to
 * Reconnect, the button that mends it.
 */
const revokedNote = (c: Connection): string =>
  c.kind === "oauth" && c.needsReconnect ? `<p class="ds-message ds-message--danger">${esc(SIGN_IN.needsReconnect)}</p>` : "";

/** The last button's word, which is also its id's suffix: one word for taking a connection off,
 *  a key's row included. */
const REMOVE_VERB = "Disconnect";

/**
 * One key's buttons. `p` is the id prefix: the tracker alone for a one-key section, the tracker and
 * the connection in a row. Every action is a secondary button, so the loudest thing on a connected
 * tracker is not the way to break it; the red is kept for the confirmation. The environment's own
 * key offers no Disconnect: it would only clear the key's name. Each button is described by its
 * key's status line or label, so a screen reader hears which of several identical "Disconnect"
 * buttons it is on. A sign-in has no key to check or replace: it offers Rename, Reconnect and
 * Disconnect, in a row too.
 */
function actionsHtml(kind: TrackerKind, c: Connection, p: string, host: PanelHost): string {
  // Check again and Replace key each carry a visible line saying what they do, under the row of
  // buttons. Inside #<p>-actions, so a Disconnect question that replaces the buttons takes their
  // notes with them (a note under a red button it didn't describe), and Keep it brings both back.
  const helps: [suffix: string, text: string][] = c.kind === "oauth" ? []
    : [...(canCheck(kind, host) ? [["check", ACTION_HELP.check(kind)] as [string, string]] : []), ["replace", ACTION_HELP.replace]];
  const helpOf = (suffix: string) => (helps.some(([s]) => s === suffix) ? ` ${p}-${suffix}-help` : "");
  const btn = (suffix: string, label: string) => `<button type="button" class="ds-btn ds-btn--secondary" id="${p}-${suffix}" aria-describedby="${p}-status${helpOf(suffix)}">${label}</button>`;
  const verb = REMOVE_VERB;
  const remove = c.fromEnv ? "" : btn(verb.toLowerCase(), verb);
  // On a revoked sign-in, Reconnect is the fix, so it comes first and is the accent.
  const reconnect = c.needsReconnect ? btn("reconnect", SIGN_IN.reconnect).replace("ds-btn--secondary", "ds-btn--accent") : btn("reconnect", SIGN_IN.reconnect);
  const middle = c.kind === "oauth" ? (c.needsReconnect ? `${reconnect}${btn("rename", "Rename")}` : `${btn("rename", "Rename")}${reconnect}`)
    : `${canCheck(kind, host) ? btn("check", "Check again") : ""}${btn("rename", "Rename")}${btn("replace", "Replace API key")}`;
  // Each line opens with its button's name: under a row of four buttons, a note names nothing by
  // position alone.
  const help = helps.map(([suffix, text]) => `<p class="ds-note" id="${p}-${suffix}-help"><strong>${esc(ACTION_NAME[suffix as keyof typeof ACTION_NAME])}</strong> ${esc(text)}</p>`).join("");
  return `<div id="${p}-actions" class="ds-stack ds-stack--tight"><div class="app-actions">${middle}${remove}</div>${help}</div>
    <div id="${p}-replace-form" class="ds-stack" hidden></div>
    <div id="${p}-rename-form" class="ds-stack" hidden></div>`;
}

/** What an unchecked key's note says. */
export const uncheckedNote = (kind: TrackerKind): string =>
  `Burnside Steps couldn't check this API key with ${TRACKERS[kind].name}, so it's saved without being checked.`;

/**
 * Which keys offer Check again: Linear's and GitHub's, and GitLab's where the server is
 * known (a host whose relay allows gitlab.com alone). On a relay you run, a GitLab key's server is
 * set per project, so the relay has none to ask and won't guess gitlab.com. A sign-in has no key to
 * check.
 */
export const canCheck = (kind: TrackerKind, host?: PanelHost): boolean => kind !== "gitlab" || !!host?.gitlabComOnly;

/** The server a GitLab check goes to, when there is one to name. */
const checkHost = (kind: TrackerKind, host?: PanelHost): string | undefined => (kind === "gitlab" && host?.gitlabComOnly ? "gitlab.com" : undefined);

/** What a connected key's buttons do, said under them. */
const ACTION_HELP = {
  check: (kind: TrackerKind) => `tests the saved API key with ${TRACKERS[kind].name} again.`,
  replace: "swaps in a new API key. Projects using this connection keep working and file with the new one.",
  add: "Add another account or workspace for this tracker. Each project then chooses which one to use.",
};

/** The button each line under the row describes, as its label reads. */
const ACTION_NAME = { check: "Check again", replace: "Replace API key" } as const;

const addHtml = (kind: TrackerKind): string =>
  `<div class="ds-stack ds-stack--tight"><div><button type="button" class="ds-btn ds-btn--secondary" id="${kind}-add" aria-describedby="${kind}-add-help">Add another</button></div><p class="ds-note" id="${kind}-add-help">${esc(ACTION_HELP.add)}</p></div>
    <div id="${kind}-add-form" class="ds-stack" hidden></div>`;

/**
 * A row's label: a name the relay made from the last four reads as the tracker's, beside the last
 * four line.
 */
const rowLabel = (kind: TrackerKind, c: Connection): string =>
  // A sign-in's row says who signed in on a line of its own, so its label is the workspace alone.
  c.kind === "oauth" ? ownName(kind, c) || TRACKERS[kind].name : connectionLabel(kind, { ...c, name: ownName(kind, c) });

/** One key: the connected layout, plus Rename and Add another. */
function singleHtml(kind: TrackerKind, c: Connection, host: PanelHost): string {
  return `<p id="${kind}-status" tabindex="-1">${esc(statusText(kind, c))}</p>${signInWho(c)}<div id="${kind}-result" role="status"></div>${envNote(kind, c)}${revokedNote(c)}
    ${actionsHtml(kind, c, kind, host)}
    ${addHtml(kind)}`;
}

/** "Used by: Web, Docs", by each project's name, or its id when the project list did not load. */
const usedBy = (c: Connection, names: Map<string, string> | null): string[] => c.projects.map((id) => names?.get(id) ?? id);

function rowHtml(kind: TrackerKind, c: Connection, names: Map<string, string> | null, host: PanelHost): string {
  // Escaped as it goes into the markup; lookups use the raw id, which is what the browser
  // decodes the attribute to. The relay only lists ids of [a-z0-9], so this is consistency.
  const p = `${kind}-${esc(c.id)}`;
  const used = usedBy(c, names);
  const added = typeof c.addedAt === "number" ? ` · added ${readableDate(c.addedAt)}` : "";
  const addedLine = typeof c.addedAt === "number" ? `<p class="ds-note">Added ${esc(readableDate(c.addedAt))}</p>` : "";
  // Only a key with a last four shows one; a sign-in, or a key the relay sent none for, shows when
  // it was added.
  return `<li class="ds-list__row"><div class="ds-list__main ds-stack ds-stack--tight">
    <p id="${p}-status" tabindex="-1"><strong>${esc(rowLabel(kind, c))}</strong></p>
    ${c.kind === "oauth" ? `${signInWho(c)}${addedLine}` : c.last4 ? `<p class="ds-note">API key ····${esc(c.last4)}${esc(added)}</p>` : addedLine}
    <p class="ds-note">${used.length ? `Used by: ${esc(used.join(", "))}` : "Not used by any project"}</p>
    ${envNote(kind, c)}<div id="${p}-result" role="status"></div>${revokedNote(c)}
    ${actionsHtml(kind, c, p, host)}
  </div></li>`;
}

function listHtml(kind: TrackerKind, list: Connection[], names: Map<string, string> | null, host: PanelHost): string {
  const name = TRACKERS[kind].name;
  // "Connections", as the project page calls them: a list can hold sign-ins, which are not keys.
  return `<p class="ds-note">Each project files through one of these connections, chosen on its project page.</p>
    <ul class="ds-list" aria-label="${esc(name)} connections">${list.map((c) => rowHtml(kind, c, names, host)).join("")}</ul>
    ${addHtml(kind)}`;
}

/**
 * A fallback name (`Linear ····abcd`) is not one to edit, so the field starts empty on it. The
 * hint says "connection", since a sign-in is renamed here too.
 */
const renameFormHtml = (kind: TrackerKind, p: string, c: Connection): string =>
  `<div class="ds-field"><label class="ds-label" for="${p}-name">Name</label><input class="ds-input" id="${p}-name" type="text" maxlength="100" autocomplete="off" value="${esc(ownName(kind, c) ?? "")}" aria-describedby="${p}-name-hint"><p class="ds-help" data-field-hint id="${p}-name-hint">Shown on this screen and wherever a project chooses which connection it files through.</p></div>
    <div id="${p}-name-msg" role="status"></div>
    <div class="app-actions"><button type="button" class="ds-btn ds-btn--accent" id="${p}-name-save">Save</button>${cancelButton(`${p}-rename-form-cancel`)}</div>`;

/** A list of names for a sentence: "Web", "Web and Docs", "Web, Docs and Blog". */
const andList = (xs: string[]): string => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** What Disconnect on a row says will happen, as HTML. */
function removeConsequence(kind: TrackerKind, c: Connection, used: string[]): string {
  const label = esc(rowLabel(kind, c));
  if (c.envFallback) return envBack(kind);
  // A sign-in is connected again by signing in, not by pasting this key.
  if (used.length === 0) return `No project files through ${label}. You can connect ${c.kind === "oauth" ? esc(TRACKERS[kind].name) : "this API key"} again at any time.`;
  const one = used.length === 1;
  return `${esc(andList(used))} ${one ? "files" : "file"} through ${label}. ${one ? "It stops filing until it's" : "They stop filing until each is"} given another connection on ${one ? "its" : "its own"} project page.`;
}

/** What Replace key says before it puts a new key on a connection projects use, as HTML. */
const replaceConsequence = (used: string[]): string => `${esc(andList(used))} will file with the new API key.`;

/**
 * Removing a saved key with the environment's key behind it: filing carries on, through
 * LINEAR_TOKEN.
 */
const envBack = (kind: TrackerKind): string => `${esc(TRACKERS[kind].name)} will go back to the API key set in ${esc(ENV_VAR[kind] ?? "this relay's environment")}.`;

/** What Disconnect on a one-key section says, as HTML, naming the projects. */
function disconnectConsequence(kind: TrackerKind, c: Connection, used: string[]): string {
  if (c.envFallback) return envBack(kind);
  const name = esc(TRACKERS[kind].name);
  // A sign-in's question says sign-in.
  const signIn = c.kind === "oauth";
  if (used.length === 0) return signIn ? `No project relies on this ${name} sign-in. You can connect ${name} again at any time.`
    : `No project relies on this ${name} API key. You can connect an API key again at any time.`;
  const one = used.length === 1;
  return `${used.length} ${one ? "project sends" : "projects send"} feedback to ${name}: ${esc(andList(used))}. ${one ? "It stops" : "They stop"} filing until ${signIn ? `${name} is` : "an API key is"} connected again.`;
}

/** The id prefix a connection's controls carry once the screen has re-rendered. */
const prefixFor = (kind: TrackerKind, id: string): string => (document.getElementById(`${kind}-${id}-status`) ? `${kind}-${id}` : kind);

/** Focus a connection's status line after a re-render, or the page title when it is not listed yet. */
const focusConnection = (kind: TrackerKind, id: string): void => {
  (document.getElementById(`${prefixFor(kind, id)}-status`) ?? document.getElementById("page-title"))?.focus();
};

/** `opts.returned` is the Linear connection a sign-in that returned here just made. */
export async function renderIntegrations(host: PanelHost, opts: { returned?: Connection } = {}): Promise<void> {
  const ticket = screenTicket();
  const api = apiFor(host.apiBase);
  const [read, projects] = await Promise.all([loadConnections(host.apiBase), api("/projects")]);
  if (isStale(ticket)) return;
  if (!read.ok) {
    // A failed read says nothing about the keys, so claim neither state: no "not connected", no forms.
    mountShell(host, "integrations", `${pagehead("Integrations", "Connect the trackers your projects send feedback to.")}
      <p class="ds-message">Couldn't read which trackers are connected. Reload the page to try again.</p>`);
    return;
  }
  const all = read.connections;
  if (opts.returned) all.linear = withConnection(all.linear, opts.returned);
  const oauth = read.linearOAuth;
  const list: Array<{ id: string; name?: string }> | null = projects.status === 200 && Array.isArray(projects.body.projects) ? projects.body.projects : null;
  const names = list ? new Map(list.map((p) => [p.id, p.name || p.id])) : null;

  /**
   * The screen again, then focus on the key's named status line; an unchecked key adds a neutral
   * note under it.
   */
  const reconnected = (kind: TrackerKind) => async (r: { verified: boolean; connection: Connection }) => {
    await renderIntegrations(host);
    focusConnection(kind, r.connection.id);
    if (!r.verified) {
      // A tick after the re-render, as the project page does: the region is on the page,
      // empty, before its text arrives, so a screen reader announces the text as a change.
      await new Promise((done) => setTimeout(done, 0));
      const region = document.getElementById(`${prefixFor(kind, r.connection.id)}-result`);
      // Where there's a Check again, it's the next step; otherwise replacing the key.
      const next = canCheck(kind, host) ? "Press Check again to test it." : "If reports don't arrive, replace the API key.";
      // Not "couldn't reach": a GitLab key with no server address is never sent anywhere.
      if (region) region.innerHTML = `<p class="ds-message">${esc(uncheckedNote(kind))} ${next}</p>`;
    }
  };

  const body = (kind: TrackerKind): string => {
    const cs = all[kind];
    // A tracker with nothing connected says so before the form.
    // The status is the answer to "is this connected?", so it's body text at medium weight, not
    // small print beside larger numbered steps.
    const notConnected = `<p class="app-status">Not connected. Connect ${esc(TRACKERS[kind].name)} so your projects can file issues there.</p>`;
    // The form in a box of its own, as on the project page: its numbered steps carry no top margin.
    const inner = cs.length === 0 ? `${notConnected}<div class="ds-stack">${connectFormHtml(kind, "", oauth, host)}</div>` : cs.length === 1 ? singleHtml(kind, cs[0]!, host) : listHtml(kind, cs, names, host);
    // Where the outcome of a sign-in that returned to this screen is said: last, so the body still
    // opens with its status line.
    return kind === "linear" ? `${inner}<div id="linear-signin-msg" role="status"></div>` : inner;
  };
  const signIn = (kind: TrackerKind) => (kind === "linear" && oauth ? { oauth: "integrations" } : {});
  // A section whose every connection Linear has revoked is not shown as Connected.
  const sections = KINDS.map((kind) => sectionHtml(kind, body(kind), all[kind].some((c) => !c.needsReconnect))).join("");
  mountShell(host, "integrations", `${pagehead("Integrations", "Connect the trackers your projects send feedback to.")}
    <div class="ds-settings">${sections}</div>`);

  for (const kind of KINDS) {
    const cs = all[kind];
    if (cs.length === 0) { wireConnect(host, kind, "", reconnected(kind), signIn(kind)); continue; }
    const add = document.getElementById(`${kind}-add`);
    if (add) add.onclick = () => {
      const form = document.getElementById(`${kind}-add-form`)!;
      openForm(form, `${kind}-add`, connectFormHtml(kind, "add-", kind === "linear" && oauth, host, `${form.id}-cancel`));
      wireConnect(host, kind, "add-", reconnected(kind), signIn(kind));
      // The first control: Connect Linear when it is offered, else the key field.
      (document.getElementById(`add-${kind}-oauth`) ?? document.getElementById(`add-${kind}-token`))!.focus();
    };
    const single = cs.length === 1;
    for (const c of cs) wireKey(kind, c, single ? kind : `${kind}-${c.id}`, single);
  }

  function wireKey(kind: TrackerKind, c: Connection, p: string, single: boolean): void {
    const name = TRACKERS[kind].name;
    const path = `/integrations/${kind}/${encodeURIComponent(c.id)}`;
    const result = () => document.getElementById(`${p}-result`)!;

    const check = oneAtATime(async (button: HTMLElement) => {
      const at = checkHost(kind, host);
      const { status, body: b } = await api(`${path}/test`, { method: "POST", ...(at ? { body: JSON.stringify({ host: at }) } : {}) });
      if (b.ok) {
        // The message and the status line must name the same account.
        if (b.viewer) {
          c.viewer = b.viewer;
          const line = document.getElementById(`${p}-status`);
          if (line) { if (single) line.textContent = statusText(kind, c); else line.querySelector("strong")!.textContent = rowLabel(kind, c); }
        }
        return say(result(), "success", b.viewer ? `Connected to ${name} as ${b.viewer}.` : `${name} accepted the API key.`);
      }
      fail(result(), errorMessage(b.error, status), { control: button });
    });

    const rename = () => {
      const form = document.getElementById(`${p}-rename-form`)!;
      openForm(form, `${p}-rename`, renameFormHtml(kind, p, c));
      const input = document.getElementById(`${p}-name`) as HTMLInputElement;
      const save = document.getElementById(`${p}-name-save`) as HTMLButtonElement;
      save.onclick = oneAtATime(async () => {
        const { status, body: b } = await api(path, { method: "PUT", body: JSON.stringify({ name: input.value.trim() }) });
        if (status === 200) { await renderIntegrations(host); return focusConnection(kind, c.id); }
        const fields = { "name must be text of at most 100 characters": input.id, "token or name required": input.id };
        fail(document.getElementById(`${p}-name-msg`)!, errorMessage(b.error, status), { token: b.error, fields, control: save });
      });
      input.focus();
    };

    const prefix = single ? "" : `${p}-`;
    const used = usedBy(c, names);
    const replace = () => {
      const form = document.getElementById(`${p}-replace-form`)!;
      openForm(form, `${p}-replace`, connectFormHtml(kind, prefix, false, host, `${form.id}-cancel`, "Replace API key"));
      if (used.length === 0) wireConnect(host, kind, prefix, reconnected(kind), { replace: c.id });
      else confirmReplace();
      document.getElementById(`${prefix}${kind}-token`)!.focus();
    };

    // A key projects file through is replaced only after the question names them.
    // The question takes the place of the Connect button alone, so the key typed above it stays.
    const confirmReplace = () => {
      let last: { status: number; body: any } = { status: 0, body: {} };
      confirmThen(`${prefix}${kind}-connect`, {
        consequence: replaceConsequence(used),
        confirmLabel: "Use the new API key",
        keepLabel: "Keep the old API key",
        failure: () => errorMessage(last.body.error, last.status),
        run: async () => {
          // The host, as the unused-connection path passes it: without it the relay has no GitLab
          // to ask, saves the key unchecked, and a wrong key stops every project using it.
          last = await putKey(api, kind, c.id, (document.getElementById(`${prefix}${kind}-token`) as HTMLInputElement).value.trim(), checkHost(kind, host));
          return last.status === 200 && !last.body.connection ? 0 : last.status;
        },
        done: () => void reconnected(kind)({ verified: last.body.verified !== false, connection: last.body.connection as Connection }),
      });
    };

    // On the row, not on each button: the Disconnect question replaces the row's buttons and
    // "Keep it" puts back their markup, not their handlers, which would leave Check again and
    // Replace key dead.
    const actions = document.getElementById(`${p}-actions`)!;
    actions.addEventListener("click", (e) => {
      const button = (e.target as Element).closest("button");
      if (!button) return;
      if (button.id === `${p}-check`) void check(button);
      else if (button.id === `${p}-rename`) rename();
      else if (button.id === `${p}-replace`) replace();
      // Names this sign-in, so the relay renews it rather than adding another.
      else if (button.id === `${p}-reconnect`) void startLinearSignIn(host, "integrations", result(), button, { reconnect: c.id });
    });

    // The environment's own key: removing it would only clear its name.
    if (c.fromEnv) return;
    const label = single ? name : rowLabel(kind, c);
    // A sign-in is disconnected, in a row too, as a key is.
    const verb = REMOVE_VERB;
    const what = c.kind === "oauth" ? "sign-in" : "API key";
    confirmThen(`${p}-${verb.toLowerCase()}`, {
      consequence: single ? disconnectConsequence(kind, c, used) : removeConsequence(kind, c, used),
      confirmLabel: `${verb} ${esc(label)}`,
      failure: `Couldn't ${verb.toLowerCase()} ${label}. The ${what} is still connected.`,
      run: async () => (await api(path, { method: "DELETE" })).status,
      done: () => void navigate(() => renderIntegrations(host)),
      within: actions,
    });
  }
}
