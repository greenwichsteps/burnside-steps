import { esc, wireCopyButtons, apiFor } from "./dom";
import { errorMessage, projectLimitMessage } from "./messages";
import { FIELDS, clearInvalid, fail, markInvalid, say } from "./status";
import { originProblem, projectIdProblem } from "./validate";
import { confirmThen } from "./confirm";
import { isStale, mountShell, navigate, pagehead, renderLoadFailed, screenTicket } from "./shell";
import { setLeaveGuard } from "./leave-guard";
import { feedbackBadge } from "./last-feedback";
import { renderPanel } from "./projects-list";
import { canCheck, connectFormHtml, gitlabTokenUrl, uncheckedNote, wireConnect, TRACKERS, type TrackerKind } from "./integrations";
import { connectionLabel, withConnection, type Connection } from "./connections";
import { loadLinearTeams, type LinearTeam } from "./linear-teams";
import { loadRepos, matchesAny, type Repo } from "./repo-lists";
import { effectiveMode, snippetAttr } from "./wizard-state";
import type { PanelHost } from "./panel-host";
import { COPY as SIGN_IN, startLinearSignIn } from "./linear-oauth";

/**
 * The project page: one settings page in sections, the explanation on the left and the controls on
 * the right. Create and edit share it.
 *
 * On create there is no Install section: the snippet carries the project's id, and a new project has
 * none the relay has accepted yet. The first save lands on the same page for the new project with
 * Install moved FIRST, directly under a message (its own status region) that points at it, because
 * pasting the snippet is the one thing left to do. At the end of the page it would sit about
 * 1,200px below that message.
 *
 * Each of these is commented where it happens: the save is a full replace (every field the payload
 * omits is deleted), the theme rules, the key drop, tag id preservation, write-only tokens and the
 * consent attribute in the snippet.
 *
 * Keys. A project files through one of its tracker's connections, chosen in the Connection select
 * at the top of each tracker's block, or connected in place from the select's last option. The
 * page has no token field of its own: a key typed here goes through the connect form, is saved as
 * a connection, and only its id is ever sent with the project.
 */

// Three colors, so the defaults don't read as three identical gray (disabled) blocks.
export const DEFAULT_TAGS = [
  { id: "bug", name: "Bug", color: "#d14343" },
  { id: "idea", name: "Idea", color: "#2f6fdb" },
  { id: "other", name: "Other", color: "#8a877f" },
] as const;

// Slug rules mirror the server's parseTags so client and server agree. A new project's id follows
// its name by the same rule until the id is typed into.
const slug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/**
 * The labels over the tag rows, as site addresses and the color field have theirs.
 * Hidden from assistive tech: each input already carries its own name ("Tag 1 name"). Its Remove is
 * a hidden copy, so "Color" sits over the swatch whatever width the button is. Shown only while
 * there is a row under it (CSS).
 */
const TAG_HEAD = `<div class="tag-head ds-field--inline" aria-hidden="true"><span class="ds-label tag-head__name">Tag</span><span class="ds-label tag-head__color">Color</span><span class="ds-btn ds-btn--secondary ds-btn--sm tag-head__spacer">Remove</span></div>`;

/**
 * Each row's labels say which tag they belong to. With the same "Tag name" and "Tag color" on
 * every row, a screen-reader user moving through five tags would hear the same pair five times
 * with nothing saying which tag they were editing. A delete button named only "✕" is announced as
 * "multiplication x" or as nothing, and it is the destructive control in the row.
 *
 * The two inputs are numbered rather than named after the tag, deliberately: the name is what the
 * person is editing, so a label derived from it changes under them as they type, and the field's
 * own value is announced anyway. The delete button is named after the tag when there is one,
 * because it has no value to announce and "remove" without a subject is the announcement that
 * matters most to get right. A row with no name yet falls back to its position, which is the row
 * someone is most likely to be standing on.
 */
export function tagRowsHtml(tags: readonly { id?: string; name: string; color?: string }[]): string {
  return tags.map((t, i) => {
    const which = t.name.trim() ? `tag ${t.name.trim()}` : `tag ${i + 1}`;
    return `<div class="tag-row ds-field--inline" data-id="${esc(t.id || "")}">
    <input class="ds-input tag-name" aria-label="Tag ${i + 1} name" placeholder="Tag name" value="${esc(t.name)}">
    <input class="ds-color tag-color" type="color" aria-label="Tag ${i + 1} color" value="${esc(t.color || "#888888")}">
    <button type="button" class="ds-btn ds-btn--secondary ds-btn--sm tag-del" aria-label="Remove ${esc(which)}">Remove</button></div>`;
  }).join("");
}

// Preserve an existing row's id (carried in data-id) so renaming a tag does not change
// its id; only new rows (blank data-id) derive an id from the name.
export function readTags(root: ParentNode): { id: string; name: string; color?: string }[] {
  const out: { id: string; name: string; color?: string }[] = [];
  const seen = new Set<string>();
  for (const row of root.querySelectorAll<HTMLElement>(".tag-row")) {
    const name = (row.querySelector(".tag-name") as HTMLInputElement).value.trim();
    if (!name) continue;
    const existing = row.dataset.id;
    const id = existing || slug(name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const color = (row.querySelector(".tag-color") as HTMLInputElement).value;
    out.push({ id, name, ...(color ? { color } : {}) });
  }
  return out;
}

/**
 * The relay's cap (admin-api.ts "at most 50 origins"); Add stops there rather than letting Save
 * fail.
 */
const MAX_ORIGINS = 50;

const originRow = (value: string, i: number): string =>
  `<div class="ds-field ds-field--inline"><input class="ds-input origin" id="origin-${i}" aria-label="Site address ${i + 1}" placeholder="https://example.com" value="${esc(value)}"><button type="button" class="ds-btn ds-btn--secondary ds-btn--sm origin-del" aria-label="Remove site address ${i + 1}">Remove</button></div>`;

/**
 * One row per site address. Rows carry no hint until one is invalid: markInvalid creates it, as
 * `${id}-hint`, which is why renumbering below renames a hint along with its row.
 */
export function originRowsHtml(origins: readonly string[]): string {
  return origins.map(originRow).join("");
}

/** Every row's address, trimmed, with empty rows dropped. */
export function readOrigins(root: ParentNode): string[] {
  return [...root.querySelectorAll<HTMLInputElement>("input.origin")].map((i) => i.value.trim()).filter(Boolean);
}

/** Ids and names follow position, so a removal leaves "Site address 1, 2, ..." with no gap. */
function renumberOrigins(box: HTMLElement): void {
  box.querySelectorAll<HTMLElement>(":scope > .ds-field").forEach((row, i) => {
    const input = row.querySelector<HTMLInputElement>("input.origin")!;
    const oldHint = `${input.id}-hint`;
    input.id = `origin-${i}`;
    input.setAttribute("aria-label", `Site address ${i + 1}`);
    row.querySelector(".origin-del")!.setAttribute("aria-label", `Remove site address ${i + 1}`);
    const hint = row.querySelector<HTMLElement>("[data-field-hint]");
    if (hint && hint.id === oldHint) {
      hint.id = `${input.id}-hint`;
      const by = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((t) => (t === oldHint ? hint.id : t));
      if (by.length) input.setAttribute("aria-describedby", by.join(" "));
    }
  });
}

// The widget's own fallback when no theme is stored (widget/src/tokens.ts BRAND.magenta).
// The picker defaults to it too, so "still at the default" and "operator never touched
// this" are indistinguishable, and the save handler treats them the same: no theme sent.
const DEFAULT_ACCENT = "#FF4D9D";

const MODES: [mode: string, label: string, help: string][] = [
  ["on", "Everyone", "The feedback widget shows on every page that has the code."],
  ["query", "People with the feedback link", "The feedback widget shows once someone opens a page with ?feedback=on added to the address, and stays for that browser session."],
  ["manual", "Only when your code shows it", "The feedback widget stays hidden until your site shows it, for example from a Feedback link in your own menu. Your developer does this with one line of code: window.BurnsideSteps.show()."],
  ["key", "People with an access key", "The feedback widget only appears for people who open your site through a link that carries this project's access key. Use it to collect feedback from testers or clients before a public launch. Burnside Steps checks the key, so it never appears in your page's code."],
];

const KINDS: [kind: string, label: string][] = [["linear", "Linear"], ["github", "GitHub"], ["gitlab", "GitLab"]];

const section = (key: string, title: string, help: string, body: string): string =>
  `<section class="ds-settings__section" aria-labelledby="sec-${key}-title"><div class="ds-settings__aside ds-stack ds-stack--tight"><h2 class="ds-card__title" id="sec-${key}-title">${title}</h2><p class="ds-note">${help}</p></div><div class="ds-settings__body ds-stack">${body}</div></section>`;

/**
 * A labeled text field in its `.ds-field`. `attrs` and `after` are raw HTML; every value in them is
 * escaped by the caller. An empty `hint` still renders the hint, hidden, so text written into it
 * later is already linked by `aria-describedby`.
 */
const field = (id: string, label: string, attrs = "", hint?: string, after = ""): string =>
  `<div class="ds-field"><label class="ds-label" for="${id}">${label}</label><input class="ds-input" id="${id}"${hint !== undefined ? ` aria-describedby="${id}-hint"` : ""}${attrs}>${hint !== undefined ? `<p class="ds-help" data-field-hint id="${id}-hint"${hint ? "" : " hidden"}>${hint}</p>` : ""}${after}</div>`;

/**
 * A repository field's suggestions: a datalist the page fills, and a hint it writes.
 * `about`, a fixed line saying what goes in the field, sits above that hint and is linked
 * too. It is not the field hint, which errors and the list's state write over.
 */
const repoField = (id: string, label: string, attrs: string, about: string): string =>
  field(id, label, ` list="${id}-list"${attrs}`, "", `<datalist id="${id}-list"></datalist>`)
    .replace(` aria-describedby="${id}-hint"`, ` aria-describedby="${id}-about ${id}-hint"`)
    .replace(`<p class="ds-help" data-field-hint id="${id}-hint"`, `<p class="ds-help" id="${id}-about">${about}</p><p class="ds-help" data-field-hint id="${id}-hint"`);

const optionsHtml = (options: [value: string, label: string][], selected: string): string =>
  options.map(([v, l]) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(l)}</option>`).join("");

/** The project select's options for one team: "No project" first, then that team's projects. */
const linearProjectOptions = (team: LinearTeam | undefined, projectId: string): string =>
  optionsHtml([["", "No project"], ...(team?.projects ?? []).map((x): [string, string] => [x.id, x.name])], projectId);

/** The Linear fields' help. Trusted constants, interpolated as HTML. */
const LINEAR_HELP = {
  team: "Issues are created in this team. The list shows the teams your Linear account can reach.",
  project: "Issues are also added to this Linear project, for example a triage project. Leave it at No project to file them in the team only.",
  manual: "Use this only if your team or project is missing from the list.",
  ids: "An id is a long code like 3aeb2926-84f0-41f5-9b74-00b201f74120. In Linear, open the team or project, press Ctrl K (⌘K on a Mac) and choose Copy model UUID.",
};

/**
 * The Linear team and project fields, rendered into #dest-linear. `teams` is the connected
 * key's list, or null when the lookup failed (`problem` is then the sentence saying why).
 *
 * Dropdowns only when the key can see everything stored: a stored team (or project) missing from
 * the list stays typed, exactly as stored, because a select cannot hold a value it has no option
 * for and would otherwise show, and save, some other team in its place.
 */
function linearFieldsHtml(state: { teams: LinearTeam[] | null; teamId: string; projectId: string; manual: boolean; problem?: string; truncated?: boolean }): string {
  const { teams, teamId, projectId } = state;
  const team = teams?.find((t) => t.id === teamId);
  // Why the stored ids cannot be a dropdown, so the note says the truth: a list cut at its cap
  // proves nothing about what the key can see.
  const why: "team-hidden" | "project-missing" | "truncated" | null = !teams ? null
    : teamId && !team ? (state.truncated ? "truncated" : "team-hidden")
    : projectId && (!team || !team.projects.some((x) => x.id === projectId)) ? (state.truncated ? "truncated" : "project-missing")
    : null;
  const hidden = why !== null;
  const TRUNCATED = "Linear has more teams or projects than this list shows. Enter ids by hand if yours is missing.";
  if (teams && !state.manual && !hidden) {
    const teamOptions = teams.map((t): [string, string] => [t.id, `${t.name} (${t.key})`]);
    return `<div class="ds-field"><label class="ds-label" for="teamId">Linear team</label><select class="ds-select" id="teamId" aria-describedby="teamId-hint">${optionsHtml(teamId ? teamOptions : [["", "Choose a team"], ...teamOptions], teamId)}</select><p class="ds-help" data-field-hint id="teamId-hint">${LINEAR_HELP.team}</p></div>
      <div class="ds-field"><label class="ds-label" for="linearProjectId">Linear project (optional)</label><select class="ds-select" id="linearProjectId" aria-describedby="linearProjectId-hint">${linearProjectOptions(team, projectId)}</select><p class="ds-help" data-field-hint id="linearProjectId-hint">${LINEAR_HELP.project}</p></div>
      ${state.truncated ? `<p class="ds-note">${TRUNCATED}</p>` : ""}
      <div class="ds-stack ds-stack--tight"><div><button type="button" class="ds-link" id="linear-manual" aria-describedby="linear-manual-help">Enter ids by hand</button></div><p class="ds-note" id="linear-manual-help">${LINEAR_HELP.manual}</p></div>`;
  }
  // "Connection": the one chosen may be a sign-in.
  const sentence = why === "team-hidden" ? "This connection can't see the team saved for this project. Choose another connection, or keep the ids below."
    : why === "project-missing" ? "This project isn't in the chosen team's list, so its id is shown as it's stored."
    : why === "truncated" ? TRUNCATED : "";
  // The note belongs to the field it is about: the team when the team is the problem, else the project.
  const noteFor = why === "team-hidden" || (why === "truncated" && teamId && !team) ? "teamId" : "linearProjectId";
  const note = sentence && !state.problem ? `<p class="ds-note" id="linear-note">${sentence}</p>` : "";
  // One line on where an id comes from, above both fields and describing each.
  const by = (id: string) => ` aria-describedby="${note && noteFor === id ? "linear-note " : ""}linear-ids-help"`;
  const lead = state.problem ? `<p class="ds-message ds-message--danger">${state.problem}</p>` : note;
  return `${lead}<p class="ds-note" id="linear-ids-help">${LINEAR_HELP.ids}</p>${field("teamId", "Linear team id", `${by("teamId")} value="${esc(teamId)}"`)}
      ${field("linearProjectId", "Linear project id (optional)", `${by("linearProjectId")} value="${esc(projectId)}"`)}
      ${teams && !hidden ? `<div><button type="button" class="ds-link" id="linear-pick">Choose from Linear</button></div>` : ""}`;
}

type Destination = { kind?: string; owner?: string; repo?: string; projectId?: string; host?: string; labels?: string[]; assignees?: string[]; teamId?: string; connection?: string; hasToken?: boolean; tokenLast4?: string };

/** The last option of each tracker's Connection select. */
const CONNECT_ANOTHER: Record<TrackerKind, string> = {
  linear: "Connect another Linear account…",
  github: "Connect another GitHub account…",
  gitlab: "Connect another GitLab account…",
};

/** The Connection select's hint, and what it says while "Connect another ..." is chosen. */
// Sign-in exists only for Linear, on a relay with a Linear app; elsewhere a connection is a key.
const connectionHint = (own: boolean, signIn = false): string =>
  `A connection is ${signIn ? "a tracker account you've signed in to or added an API key for" : "a tracker account you've added an API key for"}. Choose which one this project files issues through. You can rename or disconnect connections on Integrations.${own ? " This project's own API key becomes a connection when you save, so other projects can choose it too." : ""}`;
const connectAnotherHint = (name: string, signIn = false): string =>
  `${signIn ? "Sign in to, or add an API key for," : "Add an API key for"} a different ${name} account. This project then files issues through it.`;

const MISSING = {
  // A connection, not a key: a removed sign-in reads this too.
  removed: { option: "Disconnected connection (choose another)", error: "The connection this project filed through was disconnected. Choose another, or connect a new one." },
  unchosen: { option: "No connection chosen (choose one)", error: "This project has no connection yet. Choose one, or connect an API key." },
  // A sign-in whose access Linear took away files nothing, so it reads as missing too.
  reconnect: { option: "Linear access removed (reconnect or choose another)", error: SIGN_IN.needsReconnect },
};

type Missing = { value: string; removed: boolean; reconnect?: boolean };
const missingCopy = (m: Missing) => (m.reconnect ? MISSING.reconnect : m.removed ? MISSING.removed : MISSING.unchosen);

/**
 * What one tracker's Connection select holds.
 *
 * `list` is null when the relay's answer did not list this tracker's connections (a failed read, an
 * answer of another shape). That is unknown, not "none": the page shows no select and no connect
 * form, and the save names no connection, which keeps the one the project is on (the relay carries
 * it over).
 * `own` is a token the project stores itself (GitHub and GitLab), offered until the save turns it
 * into a connection. `missing` is the project's choice when the list does not have it: the key was
 * removed (`removed`), or the project names none and files through a `default` that is not there.
 * Its option's value is what the project already has, so saving it unchanged is still allowed.
 * `reconnect` is a sign-in Linear revoked: missing too, with Reconnect beside it.
 * `oauth` is whether this relay offers Connect Linear, and `ret` the screen a sign-in returns to.
 */
type ConnState = { list: Connection[] | null; selected: string; own?: { last4?: string }; missing?: Missing; oauth?: boolean; ret?: string };

const hasSelect = (s: ConnState): boolean => s.list !== null && (s.list.length > 0 || !!s.own || !!s.missing);

function connectionOptions(kind: TrackerKind, s: ConnState): [value: string, label: string][] {
  const m = s.missing && missingCopy(s.missing);
  return [
    ...(s.missing ? [[s.missing.value, m!.option] as [string, string]] : []),
    // A revoked sign-in the project is on is its missing option already, so it is not listed twice.
    ...(s.list ?? []).filter((c) => !(s.missing?.reconnect && c.id === s.missing.value)).map((c): [string, string] => [c.id, connectionLabel(kind, c)]),
    ...(s.own ? [["own", `This project's own API key${s.own.last4 ? ` (····${s.own.last4})` : ""}`] as [string, string]] : []),
    ["new", CONNECT_ANOTHER[kind]],
  ];
}

/**
 * The inside of `#<kind>-connection-box`: the select, or with no connection the connect form, or
 * when the list is unknown a neutral line saying so, so the control does not vanish unexplained.
 * `#<kind>-connect-inline` holds the connect form in both cases; under the select it stays hidden
 * until "Connect another ..." is chosen.
 */
function connectionHtml(kind: TrackerKind, s: ConnState, host: PanelHost): string {
  if (s.list === null) return `<p class="ds-note" id="${kind}-connection-unknown">${CONNECTIONS_UNKNOWN}</p>`;
  const name = TRACKERS[kind].name;
  if (!hasSelect(s)) {
    return `<p>${name} isn't connected yet, so this project's feedback can't be filed until it is. Connect one here. It's saved as a connection and chosen for this project.</p>
      <div id="${kind}-connect-inline" class="ds-stack">${connectFormHtml(kind, "pc-", s.oauth, host)}</div>`;
  }
  const reconnect = s.missing?.reconnect ? `<div><button type="button" class="ds-btn ds-btn--secondary" id="${kind}-reconnect" aria-describedby="${kind}-connection-hint">${SIGN_IN.reconnect}</button></div>` : "";
  const hint = connectionHint(!!s.own, kind === "linear" && !!s.oauth);
  return `<div class="ds-field"><label class="ds-label" for="${kind}-connection">Connection</label><select class="ds-select" id="${kind}-connection" aria-describedby="${kind}-connection-hint">${optionsHtml(connectionOptions(kind, s), s.missing ? s.missing.value : s.selected)}</select><p class="ds-help" data-field-hint id="${kind}-connection-hint">${esc(hint)}</p></div>
      ${reconnect}<div id="${kind}-connection-msg" role="status"></div>
      <div id="${kind}-connect-inline" class="ds-stack" hidden></div>`;
}

/** The repository fields, by tracker. */
type RepoKind = "github" | "gitlab";
const REPO_FIELD: Record<RepoKind, string> = { github: "ghRepo", gitlab: "glProject" };

/** The hint under a repository field. A complete list has none. */
const REPO_HINT = {
  // GitHub's search covers only the owners the recent list showed, so it promises no more.
  truncated: {
    github: "Showing your 100 most recently updated repositories. Type to search for others, or type the full path.",
    gitlab: "Showing your 100 most recently updated projects. Type to search for others.",
  } as Record<RepoKind, string>,
  failed: "Couldn't load your repositories. Type the path.",
  host: "Project lists load only from gitlab.com or a host in GITLAB_ALLOWED_HOSTS. Type the project's path instead.",
  searchFailed: "Couldn't search just now. Type the full path.",
};

/** How long typing pauses before a search is sent. */
const REPO_SEARCH_PAUSE_MS = 300;

/** Shown in place of the select when the relay's list of connections did not load. */
const CONNECTIONS_UNKNOWN = "Couldn't load your connections. Reload the page to try again. Saving now keeps the one this project uses.";

/**
 * A new project's draft, as the save would have sent it (buildPayload), kept in
 * sessionStorage across a trip to Linear. Read back field by field, each with its type checked, so
 * an odd draft renders as blank fields rather than breaking the page. Its destination is Linear's
 * alone: Connect Linear is only on the page while Linear is the chosen tracker. No connection is
 * read: the one the sign-in made is chosen after the render.
 */
function draftProject(d: Record<string, unknown>): Record<string, unknown> {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
  const dst = obj(d.destination);
  const tags = Array.isArray(d.tags)
    ? d.tags.map(obj).filter((t) => t && typeof t.name === "string").map((t) => ({ id: str(t!.id) ?? "", name: t!.name as string, ...(str(t!.color) ? { color: t!.color } : {}) }))
    : undefined;
  const accent = str(obj(d.theme)?.accent);
  const out: Record<string, unknown> = {
    id: str(d.id),
    name: str(d.name),
    origins: Array.isArray(d.origins) ? d.origins.filter((o): o is string => typeof o === "string") : [],
    destination: dst?.kind === "linear" ? { kind: "linear", teamId: str(dst.teamId) ?? "", ...(str(dst.projectId) ? { projectId: dst.projectId } : {}) } : undefined,
    mode: str(d.mode) ?? "on",
    tags,
    accessKey: str(d.accessKey),
    keyParam: str(d.keyParam),
    requireConsent: d.requireConsent === true,
    // Stored only when true, like the save.
    ...(d.hideBadge === true ? { hideBadge: true } : {}),
    theme: accent && /^#[0-9a-fA-F]{6}$/.test(accent) ? { accent } : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/** What a new project is, under its heading. An existing project's page has none: its section
 *  headings already say what is on it. */
const PAGE_LEDE = {
  create: "A project connects one site to one tracker. Say where the feedback widget runs and where its reports go.",
};

/** Shown above the connect form "Connect another ..." reveals. */
const CONNECT_INTRO = "Connect one here. It's saved as a connection and chosen for this project. Save the project to keep the choice.";

/**
 * `justCreated` is the landing after the first save: Install moves first. `project` is what that save
 * sent, used when the list does not have the new id yet: the relay builds the list from an
 * eventually consistent KV list, and a miss would otherwise show a blank form under "Project
 * created". A token it carries is never rendered: no field on this page is filled from one.
 */
export async function renderProjectPage(host: PanelHost, id: string | null, opts: { justCreated?: boolean; project?: Record<string, unknown>; fromUrl?: boolean; linearConnection?: Connection; draft?: Record<string, unknown> } = {}): Promise<void> {
  const ticket = screenTicket();
  const api = apiFor(host.apiBase);
  let p: Record<string, unknown> = { origins: [], mode: "on" };
  const [projects, { status: entStatus, body: ent }, integ] = await Promise.all([id ? api("/projects") : null, api("/entitlements"), api("/integrations")]);
  // A project that didn't load is never drawn as a blank form: Save replaces the whole project, so
  // saving a blank one would wipe it. Nor is a plan that didn't load (a save would then drop
  // hideBadge, read as a plan that may not hide the badge).
  if (isStale(ticket)) return;
  if ((projects && projects.status !== 200) || entStatus !== 200) {
    return renderLoadFailed(host, "projects", id ? "Project" : "New project", () => renderProjectPage(host, id, opts), id ? `projects/${encodeURIComponent(id)}` : "projects/new");
  }
  const found = id && projects ? (projects.body.projects || []).find((x: { id: string }) => x.id === id) : undefined;
  // A bookmarked or refreshed #projects/<id> opens only a project the list confirms, and a gone
  // project opens Projects (a list that did not load is the failure screen above): the id came from
  // the URL, which anyone can write, and it builds the Save and Delete request paths, so it is never
  // trusted unconfirmed.
  if (opts.fromUrl && id && !found) return renderPanel(host);
  if (id && projects) p = found || opts.project || p;
  // A new project left for a Linear sign-in comes back with what was typed. Never an existing one.
  if (!id && opts.draft) p = { ...p, ...draftProject(opts.draft) };
  const canTheme = ent.theming === true;
  const val = (k: string) => esc(String(p[k] ?? ""));
  const dst = p.destination as Destination | undefined;
  const kind = dst?.kind || "linear";
  const on = (k: string) => dst?.kind === k;
  const list = (k: string, f: "labels" | "assignees") => (on(k) ? (dst![f] ?? []).join(", ") : "");
  // A project saved without a destination files to Linear, with the pair at the top level.
  const linTeam = on("linear") ? dst!.teamId ?? "" : dst ? "" : String(p.teamId ?? "");
  const linProj = on("linear") ? dst!.projectId ?? "" : dst ? "" : String(p.linearProjectId ?? "");

  // Each tracker's connections and which one its select starts on. Only an explicit list is known
  // (a failed or odd answer is unknown, and unknown claims nothing).
  const connState = (k: TrackerKind): ConnState => {
    const raw = integ.status === 200 ? integ.body?.[k]?.connections : undefined;
    const listed = Array.isArray(raw) ? (raw as Connection[]) : null;
    // The connection a returning sign-in made, which the list may not have caught up with.
    const list = listed && k === "linear" && opts.linearConnection ? withConnection(listed, opts.linearConnection) : listed;
    // The project's own destination, when it is this tracker; a project with none files to Linear.
    const mine = kind === k ? dst : undefined;
    const stored = mine?.connection;
    const own = k !== "linear" && mine?.hasToken === true && !stored ? { last4: mine.tokenLast4 } : undefined;
    const want = stored ?? "default";
    // Connect Linear on this page, returning here.
    // Reconnect is offered on a revoked sign-in even so: a relay that lost its Linear app says so.
    const signIn = k === "linear" ? { oauth: integ.body?.linearOAuth === true, ret: id ? `projects/${id}` : "projects/new" } : {};
    if (!list) return { list, selected: own ? "own" : want, own, ...signIn };
    if (own) return { list, selected: "own", own, ...signIn };
    const chosen = list.find((c) => c.id === want);
    // The project's own choice, a sign-in Linear revoked: missing, with Reconnect.
    if (chosen?.needsReconnect && id && kind === k) return { list, selected: want, missing: { value: want, removed: false, reconnect: true }, ...signIn };
    // Anyone else's starting point is never a revoked sign-in while a working connection exists.
    if (chosen && !chosen.needsReconnect) return { list, selected: want, ...signIn };
    // The project's tracker, saved before, choosing a key the list does not have: say so.
    if (id && kind === k && (stored || list.length)) return { list, selected: stored ?? "", missing: { value: stored ?? "", removed: !!stored }, ...signIn };
    // A new project, or another tracker: the first key that works (the first of all when none does),
    // or with none, the connect form.
    return { list, selected: (list.find((c) => !c.needsReconnect) ?? list[0])?.id ?? "", ...signIn };
  };
  const conns = Object.fromEntries(KINDS.map(([k]) => [k, connState(k as TrackerKind)])) as Record<TrackerKind, ConnState>;
  // A sign-in Linear revoked has no teams to give either.
  const knownLinear = (c: string) => conns.linear.list === null || conns.linear.list.some((x) => x.id === c && !x.needsReconnect);
  // The teams come from the Linear connection the select starts on. A key that is gone, or none at
  // all, has no teams to ask for: the ids stay typed, and the connect form says what is missing.
  const lookup = conns.linear.selected && knownLinear(conns.linear.selected) ? await loadLinearTeams(host.apiBase, conns.linear.selected) : null;
  const linearState: Parameters<typeof linearFieldsHtml>[0] = { teams: lookup?.ok ? lookup.teams : null, truncated: !!lookup?.ok && lookup.truncated, teamId: linTeam, projectId: linProj, manual: false,
    ...(lookup && !lookup.ok ? { problem: errorMessage(lookup.token, lookup.status) } : {}) };
  const mode = effectiveMode(p as { mode?: string; accessKey?: string });
  const title = id ? esc(String(p.name || id)) : "New project";
  const storedOrigins = (p.origins as string[] | undefined) ?? [];

  // The consent box saves with Create too. One help text for a new project and an existing one.
  const consentField = `<div class="ds-field"><label class="ds-check"><input type="checkbox" id="requireConsent" aria-describedby="requireConsent-help"${p.requireConsent ? " checked" : ""}> This site uses a consent banner</label>
      <p class="ds-help" id="requireConsent-help">Check this if your site asks visitors for permission before running analytics or similar scripts. The feedback widget then waits until your banner says the visitor agreed. Your developer connects the two: when the banner says yes, your site calls <code>window.BurnsideSteps.start()</code>.</p></div>`;
  const nameHint = "For your own reference, for example Marketing site.";
  const projectBody = id
    ? `${field("name", "Name", ` value="${val("name")}"`, nameHint)}<p class="ds-note">Project id: <code>${esc(id)}</code></p>`
    // Empty unless a draft filled them.
    : `${field("name", "Name", ` value="${val("name")}"`, nameHint)}${field("id", "Project id", ` value="${val("id")}"`, "Used in your site's code. Lowercase letters, numbers, and hyphens, up to 40 characters, for example marketing-site. It fills in from the name until you type here, and can't be changed later.")}`;

  // Install is only on a project that exists, and holds only its line of code. The consent box is
  // in Who sees the widget, on create and edit alike, so it never moves: it decides when the widget
  // may show, which is that section's question.
  const installBody = `<div id="installSnippet"></div>`;

  // A visible label over the rows; each row keeps its numbered accessible name.
  const sitesBody = `<p class="ds-label" aria-hidden="true">Site address</p><div id="origins" class="ds-stack ds-stack--tight" role="group" aria-labelledby="sec-sites-title">${originRowsHtml(storedOrigins.length ? storedOrigins : [""])}</div>
    <div><button type="button" class="ds-btn ds-btn--secondary ds-btn--sm" id="add-origin">Add a site address</button></div>`;

  // Above the Tracker choice, outside every tracker's block: a sign-in that returns with a refusal
  // leaves the project on its saved tracker, whose block may not be Linear's. Focusable by script
  // only: a failed return focuses it when the Connection select is not on show.
  const destBody = `<div id="linear-signin-msg" role="status" tabindex="-1"></div><fieldset class="ds-field"><legend class="ds-label">Tracker</legend><div class="ds-choices">${KINDS.map(([k, label]) =>
      // Plain radios would read as out of place among the outlined fields under them. Each
      // choice is an outlined tile the height of those fields; the radio stays the control.
      `<label class="ds-choice"><span class="ds-choice__name">${label}</span><input type="radio" name="destKind" id="destKind-${k}" value="${k}"${kind === k ? " checked" : ""}></label>`).join("")}</div></fieldset>
    <div id="dest-linear" class="ds-stack">
      <div id="linear-connection-box" class="ds-stack">${connectionHtml("linear", conns.linear, host)}</div>
      <div id="linear-fields" class="ds-stack">${linearFieldsHtml(linearState)}</div>
    </div>
    <div id="dest-github" class="ds-stack">
      <div id="github-connection-box" class="ds-stack">${connectionHtml("github", conns.github, host)}</div>
      ${repoField("ghRepo", "Repository (owner/repo)", ` placeholder="acme/web" value="${esc(on("github") ? `${dst!.owner}/${dst!.repo}` : "")}"`, "The repository issues go to, written as owner/name, for example acme/website. Your token must have access to it.")}
      ${field("ghLabels", "Labels (optional)", ` value="${esc(list("github", "labels"))}"`, "Separated by commas, and added to every issue from this project, for example feedback, website.")}
      ${field("ghAssignees", "Assignees (optional)", ` value="${esc(list("github", "assignees"))}"`, "GitHub usernames separated by commas, assigned to every new issue, for example octocat. Each person needs access to the repository.")}
    </div>
    <div id="dest-gitlab" class="ds-stack">
      <div id="gitlab-connection-box" class="ds-stack">${connectionHtml("gitlab", conns.gitlab, host)}</div>
      ${repoField("glProject", "Project id or path", ` placeholder="acme/web or 42" value="${esc(on("gitlab") ? dst!.projectId ?? "" : "")}"`, "The project issues go to: its path, like acme/website, or its project ID, shown on the project's GitLab page.")}
      ${host.gitlabComOnly ? "" : field("glHost", "Host (optional)", ` placeholder="gitlab.com" value="${esc(on("gitlab") ? dst!.host ?? "" : "")}"`, "Only if your GitLab isn't gitlab.com: your server's address, like gitlab.example.com.")}
      ${field("glLabels", "Labels (optional)", ` value="${esc(list("gitlab", "labels"))}"`, "Separated by commas, and added to every issue from this project, for example feedback, website.")}
      ${field("glAssignees", "Assignees (optional)", ` value="${esc(list("gitlab", "assignees"))}"`, "Numeric user ids separated by commas, not usernames. Find one on the person's GitLab profile page, shown as User ID.")}
    </div>`;

  const whoBody = `<fieldset class="ds-field"><legend class="ds-label">Show the feedback widget to</legend><div class="ds-stack ds-stack--tight">${MODES.map(([m, label, help]) =>
      `<div><label class="ds-check"><input type="radio" name="mode" id="mode-${m}" value="${m}" aria-describedby="mode-${m}-help"${mode === m ? " checked" : ""}> ${label}</label><p class="ds-help" id="mode-${m}-help">${help}</p></div>`).join("")}</div></fieldset>
    <p class="ds-note" id="keyDropNote" role="status"></p>
    <p class="ds-note" id="repasteNote" role="status"></p>
    <div id="accessSection" class="ds-stack">
      <div class="ds-field"><label class="ds-label" for="accessKey">Access key</label>
        <div class="ds-field--inline"><input class="ds-input" id="accessKey" aria-describedby="accessKey-hint" value="${val("accessKey")}"><button class="ds-btn ds-btn--secondary ds-btn--sm" id="genKey" type="button">Generate</button></div>
        <p class="ds-help" data-field-hint id="accessKey-hint">A password-like code that goes in the share link. At least 16 characters. Press Generate to make one. Anyone with the link can see the feedback widget, so share it only with the people you want feedback from.</p></div>
      ${field("keyParam", "Name in the link", ` placeholder="burnside" value="${val("keyParam")}"`, "The word before the key in the share link, as in ?burnside=yourkey. Change it only if your site already uses that word in its links.")}
      <div id="shareHint" class="ds-stack"></div>
    </div>
    ${consentField}`;

  const startTags = (p.tags as { id: string; name: string; color?: string }[] | undefined) ?? (id ? [] : DEFAULT_TAGS);
  // An existing project with no tags says what that means; the line goes once a tag is added.
  const tagsBody = `<p class="ds-note" id="tags-empty"${startTags.length ? " hidden" : ""}>No tags. Reporters send feedback without choosing one. Add a tag to let them sort what they send, for example Bug or Idea.</p><div id="tags" class="ds-stack ds-stack--tight" role="group" aria-labelledby="sec-tags-title">${TAG_HEAD}${tagRowsHtml(startTags)}</div>
    <div><button type="button" class="ds-btn ds-btn--secondary ds-btn--sm" id="add-tag">Add a tag</button></div>`;

  const accent = esc(String((p.theme as { accent?: string } | undefined)?.accent ?? DEFAULT_ACCENT));
  const fullPlan = host.plans ? esc(host.plans.full) : "a paid plan";
  const colorBody = `<div class="ds-field"><label class="ds-label" for="accent">Color</label><input class="ds-color" type="color" id="accent" value="${accent}" aria-describedby="accent-hint${canTheme ? "" : " accent-locked"}"${canTheme ? "" : " disabled"}><p class="ds-help" data-field-hint id="accent-hint">The default is pink.</p></div>
    ${canTheme ? "" : `<p class="ds-note" id="accent-locked">Widget color is part of ${fullPlan}.${host.upgradeHint ? ` To change it, ${host.upgradeHint}.` : ""}</p>`}`;
  // The badge is a per-project switch. `removeBranding` is whether this plan MAY hide it (a
  // self-hosted relay always may); the project's `hideBadge` is whether it does. A plan that
  // cannot hide it sees the box ticked and disabled whatever is stored, since the widget shows the
  // badge there regardless.
  const canHideBadge = ent.removeBranding === true;
  const badgeBody = `<div class="ds-field"><label class="ds-check"><input type="checkbox" id="showBadge"${canHideBadge ? "" : ` aria-describedby="showBadge-locked"`}${canHideBadge && p.hideBadge === true ? "" : " checked"}${canHideBadge ? "" : " disabled"}> Show "Powered by Burnside Steps" in the widget</label>
      ${canHideBadge ? "" : `<p class="ds-note" id="showBadge-locked">Hiding it is part of ${fullPlan}.${host.upgradeHint ? ` ${host.upgradeHint.charAt(0).toUpperCase()}${host.upgradeHint.slice(1)}.` : ""}</p>`}</div>`;

  // A new project has no line to paste yet, so it has no Install section until it's saved.
  const install = id ? section("install", "Install", "Paste this line into every page of your site, just before &lt;/body&gt;.", installBody) : "";
  // After the first save Install comes first, directly under the message that points at it.
  const sections = [
    opts.justCreated ? install : "",
    section("project", "Project", "What you call the project, and the id your site's code uses.", projectBody),
    opts.justCreated ? "" : install,
    section("sites", "Site addresses", "The feedback widget only sends feedback from these addresses, so another website can't send feedback to your tracker by copying your code. Add each address your site is served from, with the https:// part, like https://example.com, and no path after it. www.example.com and example.com count as two addresses, and so does an address you test on, like http://localhost:3000.", sitesBody),
    section("dest", "Where feedback goes", "Each piece of feedback becomes an issue in this tracker.", destBody),
    section("who", "Who sees the widget", "Choose who can open the feedback widget on your site.", whoBody),
    section("tags", "Tags", "Reporters can pick any of these tags when they send feedback, and each one they pick is added to the issue. The color is how the tag looks in the feedback widget.", tagsBody),
    section("color", "Widget color", "The accent color of the feedback widget on your site.", colorBody),
    section("badge", "Badge", "The small credit line at the foot of the feedback widget.", badgeBody),
  ].join("");

  const name = esc(String(p.name || id || ""));
  // What is lost goes in the body, above the button, not in the narrow aside beside a lone button;
  // the question after the click asks only "for sure?", so the same paragraph is never on screen
  // twice.
  const consequence = `Deleting <strong>${name}</strong> removes its site addresses, tracker settings, tags, and access key. The feedback widget on any site still using this project stops sending feedback. Issues already filed stay in your tracker. Its stored screenshots aren't removed with it: delete them on Screenshots.`;
  const question = `Delete <strong>${name}</strong>?`;
  const danger = id
    ? `<div class="ds-settings">${section("danger", "Delete project", "This can't be undone.", `<p>${consequence}</p><div><button class="ds-btn ds-btn--danger" id="del">Delete project</button></div>`)}</div>`
    : "";

  if (isStale(ticket)) return;
  mountShell(host, "projects", `<nav aria-label="Breadcrumb"><ol class="ds-crumbs"><li><button type="button" class="ds-link" id="crumb-projects">Projects</button></li><li aria-current="page">${title}</li></ol></nav>
    ${pagehead(title, id ? feedbackBadge(typeof p.lastFeedbackAt === "number" ? p.lastFeedbackAt : undefined) : PAGE_LEDE.create)}
    ${opts.justCreated ? `<div id="created-msg" role="status"></div>` : ""}
    <div class="ds-settings">${sections}</div>
    <div class="ds-savebar"><div id="msg" role="status"></div><button id="save" class="ds-btn ds-btn--accent">${id ? "Save changes" : "Create project"}</button></div>
    ${danger}`, id ? `projects/${encodeURIComponent(id)}` : "projects/new");

  const $ = <T extends HTMLElement = HTMLInputElement>(k: string) => document.getElementById(k) as T;
  $("crumb-projects").onclick = async () => navigate(() => renderPanel(host));

  // --- Project: a new project's id follows its name until the id is typed into.
  if (!id) {
    // A draft's id that is not its name's slug was typed into before the trip.
    let idTyped = $("id").value !== "" && $("id").value !== slug($("name").value);
    $("id").addEventListener("input", () => { idTyped = true; });
    $("name").addEventListener("input", () => { if (!idTyped) $("id").value = slug($("name").value); });
  }

  // --- Site addresses.
  const originsBox = $<HTMLElement>("origins");
  const addOrigin = $<HTMLButtonElement>("add-origin");
  const rowCount = () => originsBox.querySelectorAll(":scope > .ds-field").length;
  const capOrigins = () => { addOrigin.disabled = rowCount() >= MAX_ORIGINS; };
  addOrigin.onclick = async () => {
    if (rowCount() >= MAX_ORIGINS) return;
    originsBox.insertAdjacentHTML("beforeend", originRow("", rowCount()));
    capOrigins();
    $(`origin-${rowCount() - 1}`).focus();
  };
  originsBox.onclick = (e) => {
    const row = (e.target as HTMLElement).closest(".origin-del")?.closest<HTMLElement>(".ds-field");
    if (!row) return;
    const at = [...originsBox.children].indexOf(row);
    row.remove();
    // At least one row always exists, so there is always somewhere to type the first address.
    if (rowCount() === 0) originsBox.insertAdjacentHTML("beforeend", originRow("", 0));
    renumberOrigins(originsBox);
    capOrigins();
    // The pressed button is gone; focus goes to the row that took its place, else the last row.
    $(`origin-${Math.min(at, rowCount() - 1)}`).focus();
  };
  capOrigins();

  // A row is checked on every keystroke once it has been left (a first blur sets data-touched), so
  // an address is not called wrong while it is still being typed. markInvalid's own one-shot
  // `input` listener on the row runs first (it is closer to the target) and clears the old error;
  // this then marks the row again if it is still wrong. `blur` does not bubble, hence capture.
  const originInputs = () => [...originsBox.querySelectorAll<HTMLInputElement>("input.origin")];
  const checkOrigin = (input: HTMLInputElement): boolean => {
    const value = input.value.trim();
    const token = value ? originProblem(value) : null;
    if (token) markInvalid(input, errorMessage(token));
    return !token;
  };
  originsBox.addEventListener("blur", (e) => {
    if ((e.target as HTMLElement).matches?.("input.origin")) (e.target as HTMLElement).setAttribute("data-touched", "");
  }, true);
  originsBox.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.matches?.("input.origin") && t.hasAttribute("data-touched")) checkOrigin(t);
  });

  // --- Where feedback goes: one panel per tracker, shown by style.display.
  const kindVal = () => document.querySelector<HTMLInputElement>('input[name="destKind"]:checked')?.value ?? "linear";
  const applyDestVisibility = () => {
    for (const [k] of KINDS) $<HTMLElement>(`dest-${k}`).style.display = k === kindVal() ? "" : "none";
  };
  for (const [k] of KINDS) $(`destKind-${k}`).addEventListener("change", applyDestVisibility);
  applyDestVisibility();

  // --- Linear fields: the dropdown/typed switch and the team's project list. The ids stay #teamId and
  // #linearProjectId in both modes, so the save below reads them the same way.
  const linearBox = $<HTMLElement>("linear-fields");
  const readLinear = () => {
    linearState.teamId = ($("teamId") as HTMLInputElement | HTMLSelectElement).value.trim();
    linearState.projectId = ($("linearProjectId") as HTMLInputElement | HTMLSelectElement).value.trim();
  };
  /** `focusId` null re-renders without moving focus: a connection change keeps it on the select. */
  const renderLinear = (focusId: string | null) => {
    linearBox.innerHTML = linearFieldsHtml(linearState);
    wireLinear();
    if (focusId) document.getElementById(focusId)?.focus();
  };
  function wireLinear() {
    const manual = document.getElementById("linear-manual");
    if (manual) manual.onclick = async () => { readLinear(); linearState.manual = true; renderLinear("teamId"); };
    const pick = document.getElementById("linear-pick");
    if (pick) pick.onclick = async () => { readLinear(); linearState.manual = false; renderLinear("teamId"); };
    const teamSel = document.getElementById("teamId");
    if (teamSel instanceof HTMLSelectElement) {
      // Only the project options change, so the team select the user is on keeps its focus.
      teamSel.onchange = () => {
        linearState.teamId = teamSel.value;
        linearState.projectId = "";
        $("linearProjectId").innerHTML = linearProjectOptions(linearState.teams?.find((t) => t.id === teamSel.value), "");
      };
    }
  }
  wireLinear();

  // --- Connections. The team lists follow the chosen Linear connection. Only the last
  // choice's answer is drawn: a slower answer for an earlier choice is dropped.
  let teamsAsked = 0;
  const reloadTeams = async (connection: string) => {
    const ask = ++teamsAsked;
    const r = knownLinear(connection) ? await loadLinearTeams(host.apiBase, connection) : null;
    if (ask !== teamsAsked || !linearBox.isConnected) return;
    // What is typed or chosen now is kept: a team the new key cannot see stays as stored.
    readLinear();
    linearState.teams = r?.ok ? r.teams : null;
    linearState.truncated = !!r?.ok && r.truncated;
    linearState.problem = r && !r.ok ? errorMessage(r.token, r.status) : undefined;
    linearState.manual = false;
    renderLinear(null);
  };

  // --- Repository suggestions. The GitHub and GitLab fields stay text inputs with a
  // datalist of what the chosen connection can reach. Loaded only for the tracker that is chosen,
  // and only for a real connection: the project's own token (`own`) and the connect form (`new`)
  // get none. `asked` does for each tracker what teamsAsked does for Linear: bumped by every load,
  // connection change and search, so an answer that is no longer the latest question is dropped.
  type RepoState = { asked: number; key: string | null; recent: Repo[]; truncated: boolean; timer?: ReturnType<typeof setTimeout> };
  const repos: Record<RepoKind, RepoState> = { github: { asked: 0, key: null, recent: [], truncated: false }, gitlab: { asked: 0, key: null, recent: [], truncated: false } };
  // Per connection (and GitLab host), for the page's life: the texts already searched, so none is
  // searched twice, and what those searches found, so a reload of the same list keeps them.
  const searched = new Map<string, { texts: Set<string>; found: Repo[] }>();
  const memo = (key: string) => searched.get(key) ?? (searched.set(key, { texts: new Set(), found: [] }), searched.get(key)!);
  // This render's own elements, held by reference: every render of the page uses the same ids, so
  // an id lookup from a late answer, or a pending pause, would find the next project's page.
  // Answers check `.isConnected` on these, as the Linear half checks linearBox.
  const repoEls = Object.fromEntries((["github", "gitlab"] as RepoKind[]).map((k) => [k, {
    input: $(REPO_FIELD[k]), list: $<HTMLElement>(`${REPO_FIELD[k]}-list`), hint: $<HTMLElement>(`${REPO_FIELD[k]}-hint`),
  }])) as Record<RepoKind, { input: HTMLInputElement; list: HTMLElement; hint: HTMLElement }>;
  // Absent on a gitlabComOnly host, which reaches gitlab.com alone: no host is then gitlab.com.
  const glHostInput = document.getElementById("glHost") as HTMLInputElement | null;
  const glHost = () => glHostInput?.value.trim() ?? "";
  /** The GitLab key form's settings link opens the token page on the server Host names. */
  const syncGitlabLink = () => {
    const link = document.getElementById("pc-gitlab-token-settings") as HTMLAnchorElement | null;
    if (link) link.href = gitlabTokenUrl(glHost() || "gitlab.com");
  };
  const repoConnection = (k: RepoKind): string | null => {
    const s = conns[k];
    if (!s.selected || s.selected === "own" || s.selected === "new") return null;
    // A key the list does not have (removed) has nothing to list. An unknown list claims nothing.
    return s.list === null || s.list.some((c) => c.id === s.selected) ? s.selected : null;
  };
  const repoKey = (k: RepoKind): string | null => {
    const c = repoConnection(k);
    return c === null ? null : [k, c, ...(k === "gitlab" ? [glHost().toLowerCase()] : [])].join("\n");
  };
  const shownRepos = (k: RepoKind): Repo[] => {
    const st = repos[k];
    const extra = st.key ? memo(st.key).found : [];
    const seen = new Set(st.recent.map((x) => x.path));
    return [...st.recent, ...extra.filter((x) => !seen.has(x.path) && (seen.add(x.path), true))];
  };
  const drawRepos = (k: RepoKind) => {
    repoEls[k].list.innerHTML = shownRepos(k).map((x) => `<option value="${esc(x.path)}"></option>`).join("");
  };
  /** Writes the hint, hidden when empty. A field showing an error keeps it; the hint returns after. */
  const repoHint = (k: RepoKind, text: string) => {
    const el = repoEls[k].hint;
    if (el.hasAttribute("data-original")) {
      el.setAttribute("data-original", text);
      el.toggleAttribute("data-was-hidden", !text);
      return;
    }
    el.textContent = text;
    el.hidden = !text;
  };
  /** Loads tracker k's recent list, or, when it is not the chosen tracker, forgets the old one. */
  const loadRepoList = async (k: RepoKind) => {
    const st = repos[k];
    const ask = ++st.asked;
    clearTimeout(st.timer);
    const connection = repoConnection(k);
    const chosen = kindVal() === k;
    st.key = chosen ? repoKey(k) : null;
    st.recent = [];
    st.truncated = false;
    drawRepos(k);
    repoHint(k, "");
    if (!chosen || connection === null) return;
    const r = await loadRepos(host.apiBase, k, connection, k === "gitlab" ? { host: glHost() } : {});
    if (ask !== st.asked || !repoEls[k].list.isConnected) return;
    if (!r.ok) {
      // Asked again the next time the tracker is chosen.
      st.key = null;
      repoHint(k, k === "gitlab" && r.status === 400 && r.error === "GitLab host is not allow-listed" ? REPO_HINT.host
        : r.error === "auth failed" ? errorMessage(r.error) : REPO_HINT.failed);
      return;
    }
    st.recent = r.repos;
    st.truncated = r.truncated;
    drawRepos(k);
    repoHint(k, r.truncated ? REPO_HINT.truncated[k] : "");
  };
  /** A search for text the cut-short list does not match, once per text per connection. */
  const searchRepos = async (k: RepoKind) => {
    const st = repos[k];
    // The page may have been left during the pause.
    const { input } = repoEls[k];
    if (!input.isConnected) return;
    const text = input.value.trim();
    // The tracker may have been changed during the pause.
    if (kindVal() !== k) return;
    // GitLab matches a name, never a project's numeric id, so digits alone cannot find anything.
    if (k === "gitlab" && /^\d+$/.test(text)) return;
    const connection = repoConnection(k);
    const key = st.key;
    // A complete list needs no search; matchesAny("") is true, so short text is ruled out first.
    // The route refuses text over 100 characters, so none is sent.
    if (!st.truncated || !key || connection === null || text.length < 2 || text.length > 100) return;
    const m = memo(key);
    const seen = text.toLowerCase();
    if (m.texts.has(seen) || matchesAny(text, shownRepos(k))) return;
    m.texts.add(seen);
    const ask = ++st.asked;
    const r = await loadRepos(host.apiBase, k, connection, { q: text, ...(k === "gitlab" ? { host: glHost() } : {}) });
    if (ask !== st.asked || !repoEls[k].list.isConnected) {
      // Never drawn, so not known: the text may be searched again.
      m.texts.delete(seen);
      return;
    }
    if (!r.ok) {
      m.texts.delete(seen);
      repoHint(k, REPO_HINT.searchFailed);
      return;
    }
    m.found = [...m.found, ...r.repos];
    drawRepos(k);
    repoHint(k, REPO_HINT.truncated[k]);
  };
  for (const k of ["github", "gitlab"] as RepoKind[]) {
    repoEls[k].input.addEventListener("input", () => {
      const st = repos[k];
      clearTimeout(st.timer);
      st.timer = setTimeout(() => void searchRepos(k), REPO_SEARCH_PAUSE_MS);
    });
    // Choosing the tracker loads its list, unless the one shown (or on its way) is already for it.
    // A failed load left key null, so it is asked again.
    $(`destKind-${k}`).addEventListener("change", () => { if (repos[k].key !== repoKey(k)) void loadRepoList(k); });
  }
  // GitLab: the list comes from the host typed, once the field is left.
  glHostInput?.addEventListener("change", () => void loadRepoList("gitlab"));
  glHostInput?.addEventListener("input", syncGitlabLink);

  /** A key connected in place: it joins the list, is chosen, and (Linear) the teams load from it. */
  const connected = async (k: TrackerKind, r: { verified: boolean; connection: Connection }) => {
    const s = conns[k];
    s.list = [...(s.list ?? []).filter((c) => c.id !== r.connection.id), r.connection];
    s.selected = r.connection.id;
    s.missing = undefined;
    $<HTMLElement>(`${k}-connection-box`).innerHTML = connectionHtml(k, s, host);
    wireConnection(k);
    // The form that held focus is gone; the select now naming the new key is where to carry on.
    $(`${k}-connection`).focus();
    const teams = k === "linear" ? reloadTeams(r.connection.id) : loadRepoList(k);
    if (!r.verified) {
      // Written a tick after the re-render, as the created-msg is: the region is on the page, empty,
      // before its text arrives, so a screen reader announces it as a change.
      await new Promise((done) => setTimeout(done, 0));
      const msg = document.getElementById(`${k}-connection-msg`);
      // Where the key has a Check again, it's on the Integrations page.
      const next = canCheck(k, host) ? "You can check it again on the Integrations page." : "If reports don't arrive, replace the API key on the Integrations page.";
      if (msg) msg.innerHTML = `<p class="ds-message">${esc(uncheckedNote(k))} ${next}</p>`;
    }
    await teams;
  };

  function wireConnection(k: TrackerKind) {
    const s = conns[k];
    const inline = document.getElementById(`${k}-connect-inline`);
    if (!inline) return;
    // GitLab: the project's host goes with the key, so the relay can name it from an allow-listed
    // self-managed instance. Read at the press, so a host typed after opening the form counts.
    // A new project keeps what was typed across a sign-in rather than asking to leave it.
    // Read at the press, through the save's own serializer (defined below; only called once wired).
    const wireForm = () => {
      if (k === "gitlab") syncGitlabLink();
      wireConnect(host, k, "pc-", (r) => connected(k, r),
        k === "gitlab" ? { host: () => glHost() || undefined }
          : s.oauth ? { oauth: s.ret, ...(id ? {} : { draft: () => buildPayload() }) } : {});
    };
    const reconnect = document.getElementById(`${k}-reconnect`);
    // Reconnect stands on the revoked sign-in this project names, so it names it to the relay.
    if (reconnect && s.ret) reconnect.onclick = () => startLinearSignIn(host, s.ret!, document.getElementById(`${k}-connection-msg`)!, reconnect, { reconnect: s.missing?.value });
    const select = document.getElementById(`${k}-connection`) as HTMLSelectElement | null;
    if (!select) { wireForm(); return; }
    if (s.missing) markInvalid(select, missingCopy(s.missing).error);
    select.onchange = () => {
      clearInvalid(select);
      s.selected = select.value;
      // The hint says what "Connect another ..." does while it is chosen.
      const hintEl = document.getElementById(`${k}-connection-hint`);
      if (hintEl) hintEl.textContent = select.value === "new" ? connectAnotherHint(TRACKERS[k].name, k === "linear" && !!s.oauth) : connectionHint(!!s.own, k === "linear" && !!s.oauth);
      if (select.value === "new") {
        // A team answer still on its way belongs to the choice just left: drop it.
        if (k === "linear") teamsAsked++;
        else void loadRepoList(k);
        // The form in a box of its own: its numbered steps carry no top margin of their own.
        inline.innerHTML = `<p>${CONNECT_INTRO}</p><div class="ds-stack">${connectFormHtml(k, "pc-", s.oauth, host)}</div>`;
        inline.hidden = false;
        wireForm();
      } else {
        inline.hidden = true;
        inline.innerHTML = "";
        if (k === "linear") void reloadTeams(select.value);
        else void loadRepoList(k);
      }
    };
  }
  for (const [k] of KINDS) wireConnection(k as TrackerKind);
  if (kind === "github" || kind === "gitlab") void loadRepoList(kind);

  // --- Tags.
  const tagsBox = $<HTMLElement>("tags");
  const tagsEmpty = () => { $<HTMLElement>("tags-empty").hidden = tagsBox.querySelector(".tag-row") !== null; };
  // Rows are numbered by position, so every add and remove renumbers them; otherwise each added
  // row would be "Tag 1". A row's Remove names the tag as typed.
  const renumberTags = () => tagsBox.querySelectorAll<HTMLElement>(".tag-row").forEach((row, i) => {
    const name = row.querySelector<HTMLInputElement>(".tag-name")!.value.trim();
    row.querySelector(".tag-name")!.setAttribute("aria-label", `Tag ${i + 1} name`);
    row.querySelector(".tag-color")!.setAttribute("aria-label", `Tag ${i + 1} color`);
    row.querySelector(".tag-del")!.setAttribute("aria-label", `Remove ${name ? `tag ${name}` : `tag ${i + 1}`}`);
  });
  $("add-tag").onclick = async () => {
    tagsBox.insertAdjacentHTML("beforeend", tagRowsHtml([{ id: "", name: "" }]));
    tagsEmpty();
    renumberTags();
    tagsBox.querySelector<HTMLInputElement>(".tag-row:last-child .tag-name")?.focus();
  };
  tagsBox.onclick = (e) => {
    const b = (e.target as HTMLElement).closest(".tag-del");
    if (!b) return;
    const row = b.closest(".tag-row")!;
    // Focus goes to the row that takes its place, else the one before, else Add a tag: removing the
    // row it stood on would otherwise drop focus to <body>.
    const next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector<HTMLElement>(".tag-name") ?? $("add-tag");
    row.remove();
    tagsEmpty();
    renumberTags();
    next.focus();
  };
  tagsBox.addEventListener("input", (e) => { if ((e.target as HTMLElement).classList.contains("tag-name")) renumberTags(); });

  // --- Who sees the widget.
  const modeVal = (): string => document.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value ?? "on";
  const consentVal = (): boolean => !!document.querySelector<HTMLInputElement>("#requireConsent")?.checked;
  const genKey = (): string => {
    const b = new Uint8Array(18);
    crypto.getRandomValues(b);
    return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  // Only an existing project has an Install section: its id is the one the snippet carries.
  // Who sees the widget, and the consent box, live in the snippet on the operator's site, not in
  // anything the relay serves: saving changes the snippet here and nothing there. Said while it's
  // different from the saved one, and again after the save.
  const savedSnippetShape = id ? `${snippetAttr(effectiveMode(p))}|${p.requireConsent === true}` : "";
  const snippetChanged = () => !!id && `${snippetAttr(modeVal())}|${consentVal()}` !== savedSnippetShape;
  const updateRepasteNote = () => {
    const note = document.getElementById("repasteNote");
    if (note) note.textContent = snippetChanged() ? "This changes the snippet. After you save, copy it again from Install and replace the one on your site." : "";
  };
  const updateInstallSnippet = () => {
    updateRepasteNote();
    const el = document.getElementById("installSnippet");
    if (!el || !id) return;
    // Every copy of the embed the panel hands out carries the project's consent setting.
    const snippet = host.buildSnippet(id, snippetAttr(modeVal()), consentVal());
    el.innerHTML = `<div class="ds-code"><button class="ds-btn ds-btn--sm ds-code__copy" type="button" data-copy="${esc(snippet)}">Copy</button><code>${esc(snippet)}</code></div>`;
    wireCopyButtons(el);
  };

  const updateShareHint = () => {
    const k = $("accessKey").value.trim();
    const param = $("keyParam").value.trim() || "burnside";
    const hint = $<HTMLElement>("shareHint");
    if (!k) { hint.innerHTML = ""; return; }
    const q = `?${param}=${k}`;
    hint.innerHTML = `<p>Add this to the end of any page address on your site, then share that link:</p><div class="ds-code"><button class="ds-btn ds-btn--sm ds-code__copy" type="button" data-copy="${esc(q)}">Copy</button><code>${esc(q)}</code></div>`;
    wireCopyButtons(hint);
  };

  // Leaving key mode is done by choosing another mode, and the save then drops the key
  // (see the payload below), so a saved key's links stop working. Said before the save, and only
  // for a key that was saved: an unsaved one has no links to break. The note is always in the DOM,
  // so the live region exists before its text arrives and is announced.
  const savedKey = typeof p.accessKey === "string" && p.accessKey !== "";
  const applyModeVisibility = () => {
    const keyed = modeVal() === "key";
    $<HTMLElement>("accessSection").style.display = keyed ? "" : "none";
    $<HTMLElement>("keyDropNote").textContent = savedKey && !keyed ? "Saving removes the access key. Links that use it will stop working." : "";
  };

  $("genKey").onclick = async () => { $("accessKey").value = genKey(); updateShareHint(); };
  $("accessKey").oninput = updateShareHint;
  $("keyParam").oninput = updateShareHint;
  for (const [m] of MODES) $(`mode-${m}`).addEventListener("change", () => { applyModeVisibility(); updateInstallSnippet(); });
  // The snippet is the whole point of the setting, so it follows the box rather than the save:
  // an operator ticks it and copies, in that order.
  document.getElementById("requireConsent")?.addEventListener("change", updateInstallSnippet);
  applyModeVisibility();
  updateInstallSnippet();
  updateShareHint();

  // One serializer, two readers: the Save below sends what it returns, and the unsaved-changes
  // check compares it with the snapshot. Anything the save would not send cannot make the
  // page dirty, and anything it would send can.
  const buildPayload = () => {
    const g = (k: string) => (document.getElementById(k) as HTMLInputElement | null)?.value.trim() || "";
    const pid = id || g("id");
    const csv = (k: string) => g(k).split(",").map((s) => s.trim()).filter(Boolean);
    const k = kindVal();
    // The select's value, always: a save that names no connection keeps the one the
    // project is on, so "default" is sent as itself. `own` sends none, which is what turns the
    // project's own token into a connection on the relay; `new` (nothing connected yet) is never
    // sent. No select (none connected, or the list unknown) sends none.
    const choice = g(`${k}-connection`);
    const connection = choice && choice !== "own" && choice !== "new" ? { connection: choice } : {};
    let destination: Record<string, unknown>;
    if (k === "github") {
      const [owner, repo] = g("ghRepo").split("/").map((s) => s.trim());
      destination = { kind: k, owner: owner || "", repo: repo || "", labels: csv("ghLabels"), assignees: csv("ghAssignees"), ...connection };
    } else if (k === "gitlab") {
      destination = { kind: k, projectId: g("glProject"), ...(g("glHost") ? { host: g("glHost") } : {}), labels: csv("glLabels"), assignees: csv("glAssignees"), ...connection };
    } else {
      destination = { kind: "linear", teamId: g("teamId"), ...(g("linearProjectId") ? { projectId: g("linearProjectId") } : {}), ...connection };
    }
    const payload = { id: pid, name: g("name"), origins: readOrigins(originsBox), destination, mode: modeVal(), tags: readTags(tagsBox),
      // Only in key mode. The field keeps its value while hidden, and sending it from any other
      // mode would keep the project keyed (effectiveMode() treats a stored key as key mode) and
      // could fail the save on a key the operator can no longer see. keyParam is still sent:
      // format.ts strips it from report URLs whatever the mode.
      accessKey: modeVal() === "key" ? g("accessKey") || undefined : undefined,
      keyParam: g("keyParam") || undefined,
      ...(consentVal() ? { requireConsent: true } : {}),
      // Stored only when true, and only from an enabled, unticked box: a locked box is disabled
      // and ticked, so it never sends it.
      // A locked page carries the stored choice through, as the theme below does: dropping it would
      // mean any edit while the badge is locked resets it, and unlocking it wouldn't bring it back.
      // The relay shows the badge whatever is stored while the plan may not hide it (ingress.ts,
      // removeBranding).
      ...(canHideBadge
        ? (!$<HTMLInputElement>("showBadge").checked ? { hideBadge: true } : {})
        : (p.hideBadge === true ? { hideBadge: true } : {})),
      // The save is a full replace server-side (relay/src/admin-api.ts storeShape), so any
      // field this payload omits is deleted from the stored project, not left untouched.
      // When entitled: g("accent") is never empty (an <input type="color"> has no empty
      // state), so the signal for "operator didn't set a theme" is the picker sitting at
      // the default magenta rather than a falsy value; omitting there is a deliberate
      // clear, since an entitled operator dragging the picker back to magenta is actively
      // choosing it. Comparing case-insensitively because the input reads back lowercase
      // hex per the HTML spec, while DEFAULT_ACCENT above is uppercase to match the
      // widget's own token literal.
      // When not entitled: the control is disabled and the picker only ever shows a
      // fallback the operator never chose, so it must never be read here. Pass the
      // previously stored theme through unchanged instead, or an unrelated edit (name,
      // origins, a tag) on an unentitled project would silently wipe a theme that is meant to
      // come back once it is entitled again (relay/test/widget-config-theme.spec.ts
      // "preserves a stored theme across an unentitled read").
      ...(canTheme
        ? (g("accent").toLowerCase() !== DEFAULT_ACCENT.toLowerCase() ? { theme: { accent: g("accent") } } : {})
        : (p.theme !== undefined ? { theme: p.theme } : {})),
    };
    return payload;
  };

  // What the form holds now, against what it held when it was last saved (or rendered).
  // The guard is only live while this page is the one on screen: a later render replaces #save.
  const serialized = (v: unknown) => JSON.stringify(v);
  // A restored draft was never saved, so it is unsaved from the start: no snapshot matches it.
  let snapshot = opts.draft && !id ? "" : serialized(buildPayload());

  const save = $<HTMLButtonElement>("save");
  save.onclick = async () => {
    // A second Save while the first is in flight would send a second POST, which can
    // hit the cap gate and report a failure for a project that was created. Disabled while it runs.
    if (save.disabled) return;
    // Checked before anything is sent, with the relay's own rules (validate.ts). Every bad field is
    // marked; focus and the one announcement go to the first, in page order.
    const problems: { field: HTMLElement; text: string }[] = [];
    if (!id) {
      // Top to bottom: an empty form flags Name, which fills Id by itself, not Id's rules.
      const nameEmpty = !$("name").value.trim();
      const idValue = ($("id").value ?? "").trim();
      if (nameEmpty && !idValue) problems.push({ field: $("name"), text: "Give the project a name. Its id is made from it." });
      else {
        const token = projectIdProblem(idValue);
        if (token) problems.push({ field: $("id"), text: errorMessage(token) });
      }
    }
    for (const input of originInputs()) {
      const value = input.value.trim();
      const token = value ? originProblem(value) : null;
      if (token) problems.push({ field: input, text: errorMessage(token) });
    }
    // "Connect another ..." still chosen, with nothing connected: there is no key to name.
    const connSelect = document.getElementById(`${kindVal()}-connection`) as HTMLSelectElement | null;
    if (connSelect?.value === "new") problems.push({ field: connSelect, text: "Connect an API key or choose a connection first." });
    // The same rule the relay applies, before the save rather than after it.
    if (modeVal() === "key") {
      const key = $("accessKey").value.trim();
      if (!key) problems.push({ field: $("accessKey"), text: errorMessage("access key required") });
      else if (key.length < 16) problems.push({ field: $("accessKey"), text: errorMessage("access key must be at least 16 characters") });
    }
    if (problems.length) {
      for (const p of problems.slice(1)) markInvalid(p.field, p.text);
      fail($<HTMLElement>("msg"), problems[0]!.text, { field: problems[0]!.field, control: save });
      return;
    }
    save.disabled = true;
    const payload = buildPayload();
    const pid = payload.id;
    const { status, body } = await api(id ? `/projects/${pid}` : "/projects", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    if (status === 200) {
      // What was SENT is the new baseline, so an edit made while the request was in flight still
      // counts.
      snapshot = serialized(payload);
      if (id) {
        const repaste = snippetChanged();
        await navigate(() => renderPanel(host, { saved: String(payload.name || pid), repaste }));
        // "Keep editing" (an edit made while the save was out) stays here: Save works again.
        if (save.isConnected) save.disabled = false;
        return;
      }
      // The project now exists, so this form can't create it again (its id is taken). The
      // new project's page shows what was saved; an edit typed while Create was out is not asked about.
      setLeaveGuard(null);
      await navigate(() => renderProjectPage(host, pid, { justCreated: true, project: payload }));
      // Written only now: the region was mounted empty and the title has taken focus, so the text
      // arrives as a change to an existing live region and is not talked over by the focus move.
      const msg = document.getElementById("created-msg");
      if (msg) say(msg, "success", "Project created. Add the snippet below to your site.");
      return;
    }
    // Re-enabled first: fail() may put focus back on Save, and a disabled button cannot take it.
    save.disabled = false;
    // A connection refused by the relay is the chosen tracker's select (its id carries the tracker).
    const connField = `${kindVal()}-connection`;
    const text = body.error === "project limit reached" ? projectLimitMessage(host.plans) : errorMessage(body.error, status);
    fail($<HTMLElement>("msg"), text, { token: body.error, fields: { ...FIELDS.editor, "connection not found": connField, "invalid connection": connField }, control: save });
  };

  if (id) {
    confirmThen("del", {
      consequence: question,
      confirmLabel: "Delete project",
      failure: "Couldn't delete this project. It's still here.",
      run: async () => (await api(`/projects/${id}`, { method: "DELETE" })).status,
      done: () => { setLeaveGuard(null); void navigate(() => renderPanel(host)); },
    });
  }

  setLeaveGuard(() => document.getElementById("save") === save && serialized(buildPayload()) !== snapshot);

  // Back from a Linear sign-in started here: choose the connection it made, as the operator
  // would, so the page counts it as an unsaved change and loads its teams. Linear first, in case the
  // project's tracker is another.
  if (opts.linearConnection) {
    const radio = document.getElementById("destKind-linear") as HTMLInputElement | null;
    if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event("change", { bubbles: true })); }
    const select = document.getElementById("linear-connection") as HTMLSelectElement | null;
    const chosen = opts.linearConnection.id;
    if (select && [...select.options].some((o) => o.value === chosen)) {
      select.value = chosen;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}
