import { esc, apiFor } from "./dom";
import { readableDate } from "./dates";
import { errorMessage } from "./messages";
import { confirmThen } from "./confirm";
import { isStale, mountShell, navigate, pagehead, renderLoadFailed, screenTicket } from "./shell";
import type { PanelHost } from "./panel-host";

/**
 * Screenshots, so a data-subject request can actually be answered.
 *
 * The operator is the controller for this data: it is their users' content, so an erasure request
 * lands with them and the deadline is theirs. A reporter who wants a screenshot gone asks the site
 * they sent the report from, and this screen is how that site finds it and deletes it.
 *
 * SEARCH, NOT BROWSE. The two questions an operator is actually asked are "everything you hold
 * about me" (a project, or a person's reports) and "this specific report". So the controls are a
 * project and a report id, and the server does the filtering: filtering a fetched page in the
 * browser would silently miss anything past the cap. When the cap does bite the screen says so,
 * because a partial answer that looks complete is how an operator ends up telling someone there
 * is nothing left.
 *
 * "Not recorded" is not "no project". Some stored objects carry no metadata, and nothing can say
 * whose they are. A blank cell would read as an answer; this is the absence of one, and
 * an operator deciding whether to delete needs that difference.
 *
 * TWO CLICKS, even though this is unrecoverable. The operator is here BECAUSE they mean to
 * delete: making them type DELETE once per screenshot would tax the exact workflow the screen
 * exists to serve. The consequence sentence is the part that has to be there.
 *
 * Row ids are by POSITION, not handle. A handle is [A-Za-z0-9_-]{1,64}, so a scheme built from it
 * (`del-${h}`) lets handle `a-confirm` spell the id confirmThen derives from handle `a`:
 * `del-a-confirm` would be both the second row's Delete and the first row's confirm button.
 * `shotdel_${i}_` cannot be spelled by any other row's index; the handle is read from the closure.
 *
 * After a delete the list is rebuilt and focus goes to the page title: the row the focus was in no
 * longer exists, and the next row's Delete may not.
 */
const ids = {
  del: (i: number) => `shotdel_${i}_`,
  slot: (i: number) => `shotslot_${i}`,
};

export async function renderScreenshots(host: PanelHost): Promise<void> {
  const ticket = screenTicket();
  const api = apiFor(host.apiBase);
  const q = new URLSearchParams();
  const project = (document.getElementById("shot-project") as HTMLSelectElement | null)?.value ?? "";
  const submission = (document.getElementById("shot-submission") as HTMLInputElement | null)?.value.trim() ?? "";
  if (project) q.set("project", project);
  if (submission) q.set("submission", submission);

  const [{ status: projStatus, body: projBody }, { status, body }] = await Promise.all([
    api("/projects"),
    api(`/shots${q.toString() ? `?${q}` : ""}`),
  ]);
  if (isStale(ticket)) return;
  // Without the project list the filter is wrong, and a 401 is the session ending.
  if (projStatus !== 200) return renderLoadFailed(host, "screenshots", "Screenshots", () => renderScreenshots(host));
  const projects: { id: string; name?: string }[] = projBody.projects || [];
  const shots: { handle: string; size: number; meta?: { projectId?: string; submissionId?: string; submittedAt?: number } }[] = body.shots || [];

  const options = [`<option value="">Every project</option>`,
    ...projects.map((p) => `<option value="${esc(p.id)}"${p.id === project ? " selected" : ""}>${esc(p.name || p.id)}</option>`)].join("");

  // A grid whose fields share its rows (subgrid): the labels sit on one line, the controls on the
  // next with Search level with them, and the report id's help under its own input.
  // The help stays inside its field, which is where a .ds-help belongs. The report-id
  // field takes the slack, because it holds the content whose length the operator cannot control.
  const controls = `<div class="ds-card ds-stack">
    <div class="app-searchrow">
      <div class="ds-field"><label class="ds-label" for="shot-project">Project</label><select class="ds-select" id="shot-project">${options}</select></div>
      <div class="ds-field"><label class="ds-label" for="shot-submission">Report id</label><input class="ds-input" id="shot-submission" value="${esc(submission)}" aria-describedby="shot-submission-help"><p class="ds-help" id="shot-submission-help">Shown at the end of each issue Burnside Steps files.</p></div>
      <button type="button" class="ds-btn ds-btn--accent" id="shot-search">Search</button>
    </div>
  </div>`;
  const names = new Map(projects.map((p) => [p.id, p.name || p.id]));

  const rows = shots.map((s, i) => {
    const m = s.meta;
    // The project by its name (its id once the project is deleted), the image itself, and no
    // storage handle: the operator could do nothing with it, and it would crowd out the date.
    // A screenshot stored without either is said plainly, in the row's own weight: in bold italic
    // it would be louder than a real project's name.
    const where = m?.projectId ? `<strong>${esc(names.get(m.projectId) ?? m.projectId)}</strong>` : m?.submissionId ? "Project not recorded" : "Project and report not recorded";
    const which = m?.submissionId ? ` · report ${esc(m.submissionId)}` : m?.projectId ? " · report not recorded" : "";
    const when = m?.submittedAt ? readableDate(m.submittedAt) : "date unknown";
    const alt = m?.submissionId ? `Screenshot from report ${m.submissionId}` : "Screenshot";
    return `<li class="ds-list__row">
      <div class="ds-list__main app-shotrow">
        <a class="app-shot__open" href="${esc(`${host.apiBase}/shots/${encodeURIComponent(s.handle)}`)}" target="_blank" rel="noopener" aria-label="${esc(`${alt}, full size (opens in a new tab)`)}"><img class="app-shot" src="${esc(`${host.apiBase}/shots/${encodeURIComponent(s.handle)}`)}" alt="" loading="lazy" width="96" height="64"></a>
        <div class="ds-stack ds-stack--tight">
          <p>${where}${which}</p>
          <p class="ds-note">${esc(when)} · ${Math.round(s.size / 1024)} KB</p>
        </div>
      </div>
      <button type="button" class="ds-btn ds-btn--secondary ds-btn--sm" id="${ids.del(i)}">Delete</button>
      <div class="app-row__extra" id="${ids.slot(i)}"></div>
    </li>`;
  }).join("");

  // A 404 here is a configured state, not a fault: a relay with no object storage takes reports
  // without images and is working as intended. errorMessage carries that sentence.
  // The screen's own sentence for that state says how to turn storage on; the shared
  // message (messages.ts) stays short for the other places it is shown.
  const noStorage = status === 404 && body.error === "no screenshot storage configured"
    ? "Screenshots aren't being saved on this relay, so there's nothing to show. Feedback still arrives without images. To keep them, set up screenshot storage in the relay's configuration."
    : null;
  const problem = status === 200 ? "" :
    `<p class="ds-message${status === 404 ? "" : " ds-message--danger"}">${esc(noStorage ?? errorMessage(body.error, status))}</p>`;
  // Before any search, an empty list means nothing has been stored yet; after one, the search found
  // nothing.
  const searchedFor = project !== "" || submission !== "";
  const empty = searchedFor
    ? `<div class="ds-empty"><h2 class="ds-empty__title">No screenshots match this project or report id</h2></div>`
    : `<div class="ds-empty"><h2 class="ds-empty__title">No screenshots yet</h2>
    <p class="ds-note">They appear here when someone attaches one to their feedback.</p></div>`;
  const capped = body.truncated
    ? `<p class="ds-message">This isn't showing everything stored. Narrow the search by project or report id to be sure you have seen all of it.</p>`
    : "";
  // With nothing stored and nothing searched for, there's nothing to search: the empty state leads,
  // not a form.
  const nothingStored = status === 200 && !searchedFor && shots.length === 0;
  // Said only when a listed screenshot is missing its project or report, so the caption explains
  // a row on screen rather than hedging a list where every row is complete.
  const unrecorded = shots.some((s) => !s.meta?.projectId || !s.meta?.submissionId)
    ? `<p class="ds-note">Some screenshots don't show their project or report.</p>` : "";
  const results = rows ? `${unrecorded}<ul class="ds-list" aria-label="Screenshots">${rows}</ul>` : empty;

  mountShell(host, "screenshots", `${pagehead("Screenshots", "Images people attached to their feedback. If someone asks you to delete their screenshot, find it here by its report id.")}
    ${host.screenshotsNotice?.() ?? ""}${nothingStored ? "" : controls}${problem || capped + results}`);

  // Search re-renders the whole shell, which destroys the control that had focus, so focus goes to
  // the rebuilt control the person was using.
  const search = (focusId: string) => async () => {
    await renderScreenshots(host);
    document.getElementById(focusId)?.focus();
  };
  document.getElementById("shot-search")?.addEventListener("click", search("shot-search"));
  // Enter in the id field is how anyone who has just pasted an id will actually run the search.
  document.getElementById("shot-submission")?.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") void search("shot-submission")();
  });

  shots.forEach((s, i) => {
    confirmThen(ids.del(i), {
      within: document.getElementById(ids.slot(i))!,
      consequence: "This deletes the image. It can't be undone, and the report it came from keeps everything else the reporter sent.",
      confirmLabel: "Delete it",
      failure: "Couldn't delete that screenshot. Nothing has been removed.",
      run: async () => (await api(`/shots/${encodeURIComponent(s.handle)}`, { method: "DELETE" })).status,
      done: () => navigate(() => renderScreenshots(host)),
    });
  });
}
