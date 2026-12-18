import { esc, apiFor } from "./dom";
import { say } from "./status";
import { isStale, mountShell, navigate, pagehead, renderLoadFailed, screenTicket, setUsage } from "./shell";
import { feedbackBadge } from "./last-feedback";
import { renderProjectPage } from "./project-page";
import { firstRunDone, firstRunHtml, firstRunState, wireFirstRun } from "./first-run";
import { describeDestination, goesToLinear, loadLinearTeams, type LinearTeam, type ProjectSummary } from "./linear-teams";
import { loadConnections } from "./connections";
import { TRACKERS, type TrackerKind } from "./integrations";
import type { PanelHost } from "./panel-host";

/** What to do about a tracker that refuses reports. */
function failingNote(p: { destination?: { kind?: string } }): string {
  const tracker = p.destination?.kind === "github" ? "GitHub" : p.destination?.kind === "gitlab" ? "GitLab" : "Linear";
  return `${tracker} refused the last report. Its API key may have been revoked or expired, or the repository or team may have moved. Check this project's connection on Integrations. This clears once a report gets through.`;
}

/**
 * The Projects list, on the sidebar shell.
 *
 * Each row says what the project is (its name), where it lives (its site addresses) and where its
 * feedback goes (the tracker, named from Linear when Linear answers), not "team 1a2b3c4d-..." or
 * "2 origin(s)", which answer none of those.
 *
 * A row has no actions of its own: its name opens the project, and the project page has the code
 * (Install) and Delete.
 *
 * New project is disabled at the cap and described by the cap sentence below.
 */

/** The Linear key a project files through: the one it names, else `default`, as the relay reads it. */
const linearConnectionOf = (p: ProjectSummary): string => p.destination?.connection ?? "default";

type Project = ProjectSummary & { id: string; name?: string; origins?: string[]; mode?: string; accessKey?: string; requireConsent?: boolean };

export async function renderPanel(host: PanelHost, opts: { saved?: string; repaste?: boolean } = {}): Promise<void> {
  const ticket = screenTicket();
  const api = apiFor(host.apiBase);
  const entitlements = api("/entitlements");
  const connectionsReply = loadConnections(host.apiBase);
  const { status, body } = await api("/projects");
  // A list that didn't load is not an empty account: no first-run card, no "no projects".
  if (isStale(ticket)) return;
  if (status !== 200) return renderLoadFailed(host, "projects", "Projects", () => renderPanel(host));
  const projects: Project[] = Array.isArray(body.projects) ? body.projects : [];
  const connections = await connectionsReply;
  const state = firstRunState(connections.ok ? connections.connections : {}, projects);
  // Step 1 offers Connect Linear when the relay has a Linear app, as Integrations does.
  const linearOAuth = connections.ok && connections.linearOAuth;
  // Import is offered only while no project exists, and only a self-host relay with something in
  // its environment says yes.
  const importAvailable = !state.project && (await api("/onboarding")).body.importAvailable === true;
  // Linear is asked only when some row needs a Linear name, once for each key the Linear rows file
  // through: a team is named by the workspace its project's key reaches. Any failure leaves those
  // rows saying the team name is unavailable, which is true, so nothing is reported and nothing
  // is stored.
  const linearConnections = [...new Set(projects.filter(goesToLinear).map(linearConnectionOf))];
  const [{ status: entStatus, body: ent }, ...teamsResults] = await Promise.all([entitlements, ...linearConnections.map((c) => loadLinearTeams(host.apiBase, c))]);
  // Nor is a plan that didn't load: guessing it could put the wrong plan in the sidebar.
  if (isStale(ticket)) return;
  if (entStatus !== 200) return renderLoadFailed(host, "projects", "Projects", () => renderPanel(host));
  const teamsByConnection = new Map<string, LinearTeam[] | null>(linearConnections.map((c, i) => {
    const r = teamsResults[i]!;
    return [c, r.ok ? r.teams : null];
  }));
  const teamsFor = (p: Project): LinearTeam[] | null => (goesToLinear(p) ? teamsByConnection.get(linearConnectionOf(p)) ?? null : null);
  const max: number = typeof ent.maxProjects === "number" ? ent.maxProjects : Infinity;
  const atCap = projects.length >= max;

  const rows = projects.map((p) => projectRow(p, teamsFor(p))).join("");
  const list = rows ? `<ul class="ds-list" aria-label="Projects">${rows}</ul>` : "";
  // A failed integrations read says nothing about trackers. With projects present the operator has
  // probably set up already, so no first run beats a wrong "Connect a tracker"; with none, step 1
  // is the honest default.
  const trackerUnknown = !connections.ok && projects.length > 0;
  // Projects whose only tracker went missing aren't a new account, so the Get set up card, with its
  // later steps marked Done, doesn't come back above them. One line says what's wrong and where to
  // fix it, naming the tracker when the projects agree on one.
  const trackerGone = connections.ok && !state.tracker && projects.length > 0;
  const goneKinds = [...new Set(projects.map((p) => p.destination?.kind).filter((k): k is TrackerKind => !!k && k in TRACKERS))];
  const goneWhat = goneKinds.length === 1 ? `${TRACKERS[goneKinds[0]!].name} isn't connected` : "No tracker is connected";
  const trackerGoneHtml = trackerGone
    ? `<p class="ds-message ds-message--danger" id="tracker-gone">${goneWhat}, so your projects can't file feedback. Connect it in the <button type="button" class="ds-link" data-nav="nav-i">Integrations</button> tab.</p>`
    : "";
  const firstRun = firstRunDone(state) || trackerUnknown || trackerGone ? "" : firstRunHtml(host, state, projects[0], importAvailable, linearOAuth);

  /**
   * The cap explained on the page rather than in a tooltip.
   *
   * A `title` attribute would not exist for anyone on a touch device, and less than that for a
   * screen-reader user: a `disabled` button is out of the tab order, so they could never land on it
   * to hear the tooltip at all. A bare "5 of 3" reads like a rendering bug, so the count lives in
   * the sidebar's plan box, as a sentence, and the page does not repeat it.
   *
   * TWO STATES, because they need different advice. At the cap, deleting one frees a slot. OVER the
   * cap, deleting one changes nothing, and that state is ordinary rather than exotic: `maxProjects`
   * is enforced only on creation (admin-api.ts guards on `!existing.has(id)`), so a lower cap takes
   * somebody with ten projects to "10 of 3".
   *
   * The reassurance in that second sentence is the load-bearing part. These gates limit future
   * behavior and never destroy data, and somebody staring at "10 of 3" has no way to know their
   * projects still work unless it is said out loud.
   *
   * The upgrade advice is the host's, so shared copy names no screen. A self-hosted relay has no
   * cap and no upgrade, so it supplies no hint and the clause is dropped rather than left dangling.
   */
  const overCap = Number.isFinite(max) && projects.length > max;
  const upgradeOr = host.upgradeHint ? `, or ${host.upgradeHint} to remove the limit` : "";
  const limitedPlan = host.plans ? esc(host.plans.limited) : "your plan";
  const capHelp = !atCap ? ""
    : overCap
      ? `<p class="ds-message" id="cap-help">You have ${projects.length} projects and ${limitedPlan} covers ${max}. Nothing has been removed and they all keep working. To add another, delete enough to get under ${max}${upgradeOr}.</p>`
      : `<p class="ds-message" id="cap-help">You're using all ${max} projects ${limitedPlan} covers. Delete one to add another${upgradeOr}.</p>`;
  // No title attribute: it would duplicate the sentence for the one group who can already read it,
  // and a tooltip on a disabled control is announced inconsistently enough to be worse than nothing.
  // With no tracker connected yet, New project says a project needs one and that it can be
  // connected on the way. Only when the integrations read said so: a failed read claims nothing.
  // Not while the Get set up card is showing: its first step says the same thing.
  const noTracker = connections.ok && !state.tracker && firstRun === "" && !trackerGone;
  const newHelp = noTracker ? `<p class="ds-note" id="new-help">Each project sends its feedback to a tracker such as Linear or GitHub. You can connect one while you create the project.</p>` : "";
  const newBtn = atCap
    ? `<button type="button" id="new" class="ds-btn ds-btn--accent" disabled aria-describedby="cap-help${noTracker ? " new-help" : ""}">New project</button>`
    : `<button type="button" id="new" class="ds-btn ds-btn--accent"${noTracker ? ` aria-describedby="new-help"` : ""}>New project</button>`;

  // The plan box counts from here and nowhere else: Projects is the only screen that has the count.
  if (isStale(ticket)) return;
  setUsage({ used: projects.length, max });
  mountShell(host, "projects", `${pagehead("Projects", "Each project is one site sending feedback to one tracker.", newBtn)}<div id="list-msg" role="status"></div>${newHelp}${capHelp}${trackerGoneHtml}${firstRun}${list}`);
  // Saving a project lands here, so this screen says it saved. Written a tick after the region
  // exists, so it's announced.
  if (opts.saved) {
    const saved = opts.saved;
    const text = opts.repaste ? `Saved ${saved}. Replace the snippet on your site with the new one from the project's Install section.` : `Saved ${saved}.`;
    setTimeout(() => { const msg = document.getElementById("list-msg"); if (msg?.isConnected) say(msg, "success", text); }, 0);
  }

  const main = document.getElementById("ds-panel")!;
  wireFirstRun(host, state, linearOAuth);
  if (!atCap) document.getElementById("new")!.onclick = async () => navigate(() => renderProjectPage(host, null));
  main.querySelectorAll<HTMLElement>("[data-open]").forEach((b) => (b.onclick = async () => navigate(() => renderProjectPage(host, b.dataset.open!))));
}

function projectRow(p: Project, teams: LinearTeam[] | null): string {
  const id = esc(p.id);
  const name = esc(p.name || p.id);
  const origins = p.origins ?? [];
  const where = origins.length === 0 ? "No site address yet"
    : origins.length === 1 ? origins[0]! : `${origins[0]} and ${origins.length - 1} more`;
  return `<li class="ds-list__row ds-list__row--link">
    <div class="ds-list__main ds-stack ds-stack--tight">
      <div class="app-row__head ds-cluster ds-cluster--tight"><button type="button" class="ds-link ds-list__link" data-open="${id}">${name}</button>${p.lastFailureAt !== undefined ? `<span class="ds-badge ds-badge--danger">Feedback isn't reaching your tracker</span>` : feedbackBadge(p.lastFeedbackAt)}</div>
      ${p.lastFailureAt !== undefined ? `<p class="ds-note app-row__failing">${esc(failingNote(p))}</p>` : ""}
      <p class="ds-note">${esc(where)}</p>
      <p class="ds-note">${esc(describeDestination(p, teams))}</p>
    </div>
  </li>`;
}

