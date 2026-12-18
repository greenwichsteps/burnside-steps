import { esc, apiFor, oneAtATime, wireCopyButtons } from "./dom";
import { errorMessage } from "./messages";
import { fail } from "./status";
import { navigate } from "./shell";
import { feedbackLabel } from "./last-feedback";
import { connectFormHtml, wireConnect, TRACKERS, trackerAbout, type TrackerKind } from "./integrations";
import { projectSnippet } from "./wizard-state";
import { renderProjectPage } from "./project-page";
import { renderPanel } from "./projects-list";
import type { Connections } from "./connections";
import type { PanelHost } from "./panel-host";

/**
 * The first run on Projects: three steps, shown until all three are true.
 *
 *   1. a tracker is connected   2. a project exists   3. a project has received feedback
 *
 * Each is derived from what the relay already says, so nothing is stored here and a step ticks
 * itself the next time Projects opens. Only the first undone step shows its body; done steps
 * collapse to a title and a badge, later ones to a title and a sentence.
 *
 * Step 3 makes no claim that the panel is waiting or listening: nothing polls. It says the step
 * updates the next time Projects opens.
 *
 * Step 1 and step 2 can disagree: projects that exist with no tracker connected (an environment
 * bootstrap, or a key disconnected later) leave step 1 open under a done step 2.
 */

export interface FirstRunState { tracker: boolean; project: boolean; feedback: boolean }

/** A GitHub or GitLab project can file with its own token, with no shared key connected. */
const ownToken = (p: { destination?: { kind?: string; hasToken?: boolean } }): boolean =>
  p.destination?.hasToken === true && (p.destination.kind === "github" || p.destination.kind === "gitlab");

/** A tracker is connected when it holds at least one key (it can hold several). */
export function firstRunState(
  connections: Partial<Connections>,
  projects: { lastFeedbackAt?: number; destination?: { kind?: string; hasToken?: boolean } }[],
): FirstRunState {
  return {
    tracker: KINDS.some((k) => (connections[k]?.length ?? 0) > 0) || projects.some(ownToken),
    project: projects.length > 0,
    feedback: projects.some((p) => typeof p.lastFeedbackAt === "number"),
  };
}

export const firstRunDone = (s: FirstRunState): boolean => s.tracker && s.project && s.feedback;

const KINDS = Object.keys(TRACKERS) as TrackerKind[];
const PREFIX = "fr-";

type FirstProject = { id: string; origins?: string[]; mode?: string; accessKey?: string; requireConsent?: boolean };

/**
 * With `oauth` (the relay has a Linear app), Linear's body is the Integrations screen's:
 * Connect Linear, with the key form behind Paste a key instead. A sign-in from here returns to
 * Integrations, since Projects is not a screen a sign-in can return to.
 */
const trackerBody = (kind: TrackerKind, oauth: boolean, host: PanelHost): string => connectFormHtml(kind, PREFIX, oauth, host);
const SIGN_IN_RETURN = "integrations";

function trackerStep(oauth: boolean, host: PanelHost): string {
  // The project page's tiles, so the same question has the same control in both places.
  // What the chosen tracker means is said once, under the tiles, and follows the choice.
  const tiles = KINDS.map((k) => `<label class="ds-choice"><span class="ds-choice__name">${esc(TRACKERS[k].name)}</span><input type="radio" name="fr-kind" value="${k}" aria-describedby="fr-kind-about"${k === "linear" ? " checked" : ""}></label>`).join("");
  return `<fieldset class="ds-field" aria-describedby="fr-kind-help"><legend class="ds-label">Where should feedback go?</legend><p class="ds-help" id="fr-kind-help">Each piece of feedback becomes an issue there. You can connect more than one later.</p><div class="ds-choices">${tiles}</div><p class="ds-help" id="fr-kind-about">${esc(trackerAbout("linear", host))}</p></fieldset>
    <div id="fr-connect" class="ds-stack">${trackerBody("linear", oauth, host)}</div>`;
}

function projectStep(importAvailable: boolean): string {
  const imp = importAvailable
    ? `<div class="ds-stack ds-stack--tight"><p class="ds-note">This relay's configuration already sets projects or a Linear key (PROJECT_MAP or LINEAR_TOKEN). Import them to manage them on this page instead.</p><div><button type="button" class="ds-btn ds-btn--secondary" id="fr-import">Import your existing config</button></div></div>`
    : "";
  // What a project is, the page's lede already says.
  return `<div><button type="button" class="ds-btn ds-btn--accent" id="fr-create">Create a project</button></div>
    ${imp}
    <div id="fr-msg" role="status"></div>`;
}

function snippetStep(host: PanelHost, p?: FirstProject): string {
  if (!p) return "";
  const snippet = projectSnippet(host, p);
  return `<div class="ds-code"><button type="button" class="ds-btn ds-btn--sm ds-code__copy" data-copy="${esc(snippet)}">Copy</button><code>${esc(snippet)}</code></div>
    <p>Paste this line into the HTML of every page on ${esc(p.origins?.[0] || "your site")}, just before the closing &lt;/body&gt; tag. If your pages share a layout or template, add it there once. Each report then becomes an issue in your tracker. Then open your site and send a first piece of feedback.</p>
    <p class="ds-note">This step is marked done the next time you open Projects after the first report arrives.</p>`;
}

export function firstRunHtml(host: PanelHost, s: FirstRunState, firstProject?: FirstProject, importAvailable = false, linearOAuth = false): string {
  const done = [s.tracker, s.project, s.feedback];
  const open = done.indexOf(false);
  const steps = [
    { title: "Connect a tracker", sentence: "Choose where each piece of feedback becomes an issue.", body: () => trackerStep(linearOAuth, host) },
    { title: "Create a project", sentence: "Add the site that will send feedback.", body: () => projectStep(importAvailable) },
    { title: "Add the feedback widget to your site", sentence: "Paste one line of code into your site's pages, then send yourself a first piece of feedback.", body: () => snippetStep(host, firstProject) },
  ];
  const items = steps.map((st, i) => {
    // Step 3's status, once it is the open step, is what the Projects list says of a
    // project with no reports yet; it sits beside the title like the other two steps' status.
    const pending = i === 2 && i === open ? feedbackLabel(undefined, Date.now()) : "Not done";
    const badge = done[i] ? `<span class="ds-badge ds-badge--success">Done</span>` : `<span class="ds-badge">${esc(pending)}</span>`;
    const body = done[i] ? "" : i === open ? `<div class="ds-stack">${st.body()}</div>` : `<p class="ds-note">${esc(st.sentence)}</p>`;
    // The open step's body (a snippet box, a form) sits one full gap under its title, the
    // gap its own parts keep between them; a closed step's one sentence stays tight to its title.
    const gap = i === open && !done[i] ? "ds-stack" : "ds-stack ds-stack--tight";
    return `<li class="${gap}"><div class="ds-cluster"><h3 class="ds-h4 app-step__title" id="fr-step-${i + 1}" tabindex="-1">${esc(st.title)}</h3>${badge}</div>${body}</li>`;
  }).join("");
  // Numbered by the heading itself (a CSS counter), so the numbers start at the card's
  // left edge with the heading. role="list" because list-style: none drops the list role in Safari.
  const list = `<ol class="ds-stack app-steps" role="list">${items}</ol>`;
  const heading = `<h2 class="ds-card__title ds-disclosure__title" id="first-run-title">Get set up</h2>`;
  // What the card is for, and that it goes.
  const lede = `<p class="ds-note">Three steps to your first piece of feedback. This card goes away once they're done.</p>`;
  // Once a tracker and a project exist only step 3 is left, and the full card would push the
  // project list down for one remaining step. It folds to the heading and a count, and opens on a
  // click, or by itself when something moves focus to a step (wireFirstRun). Its own .ds-stack:
  // inside <details>, the lede and the steps are out of the card's stack, and the first step would
  // sit flush on the lede.
  if (s.tracker && s.project) {
    const count = `${done.filter(Boolean).length} of ${done.length} done`;
    return `<section id="first-run" class="ds-card ds-stack" aria-labelledby="first-run-title"><details class="ds-disclosure ds-stack"><summary>${heading}<span class="ds-badge">${count}</span></summary>${lede}${list}</details></section>`;
  }
  return `<section id="first-run" class="ds-card ds-stack" aria-labelledby="first-run-title">${heading}${lede}${list}</section>`;
}

export function wireFirstRun(host: PanelHost, s: FirstRunState, linearOAuth = false): void {
  const api = apiFor(host.apiBase);
  const root = document.getElementById("first-run");
  if (!root) return;
  wireCopyButtons(root);

  if (!s.tracker) {
    const holder = document.getElementById("fr-connect")!;
    const wire = (kind: TrackerKind) => wireConnect(host, kind, PREFIX, async () => {
      // The success is the new state: Projects again, then a named target rather than <body>.
      await renderPanel(host);
      // The first step still undone: step 2 normally, step 3 when projects already exist. When
      // connecting finished the setup no step is left, so the title (tabindex -1 from pagehead) is
      // the stable target.
      const next = [1, 2, 3].map((n) => document.getElementById(`fr-step-${n}`)).find((h) => h?.closest("li")?.querySelector(".ds-badge--success") === null);
      // A step inside the folded checklist cannot take focus until it is open.
      const fold = next?.closest("details");
      if (fold) fold.open = true;
      (next ?? document.getElementById("page-title"))?.focus();
    }, kind === "linear" && linearOAuth ? { oauth: SIGN_IN_RETURN } : {});
    wire("linear");
    root.querySelectorAll<HTMLInputElement>('input[name="fr-kind"]').forEach((r) => (r.onchange = () => {
      if (!r.checked) return;
      const kind = r.value as TrackerKind;
      const about = document.getElementById("fr-kind-about");
      if (about) about.textContent = trackerAbout(kind, host);
      holder.innerHTML = trackerBody(kind, linearOAuth, host);
      wire(kind);
    }));
  }

  const create = document.getElementById("fr-create");
  if (create) create.onclick = async () => navigate(() => renderProjectPage(host, null));

  const imp = document.getElementById("fr-import");
  if (imp) imp.onclick = oneAtATime(async () => {
    const { status, body } = await api("/import-env", { method: "POST" });
    if (status !== 200) return fail(document.getElementById("fr-msg")!, errorMessage(body.error, status), { control: imp });
    await navigate(() => renderPanel(host));
  });
}
