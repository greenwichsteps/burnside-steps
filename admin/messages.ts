/**
 * What the admin panels say when the server says no.
 *
 * The server's `error` field is a token, not a sentence. Rendered verbatim, signing in with the
 * wrong password would show the single word "invalid", and other paths a TypeScript type, a raw
 * regex or an internal wire-field name, and the dashboard is meant to explain what went wrong in
 * plain words.
 *
 * The tokens are not bad. They are correct API vocabulary, they are stable, and other clients may
 * depend on them, so the translation is here rather than in the routers: the wire keeps its token
 * and the screen gets a sentence.
 *
 * WHO IS READING. The operator, through whichever host renders panel.ts. That rules out both
 * registers: not "Something went wrong" (they can act on more than that, and usually have to), and
 * not the token (they should not have to read the source to use the product). Every sentence below
 * names the thing that is wrong and, where there is one, the move that fixes it.
 *
 * admin/test/messages.spec.ts asserts this map against the relay's routers in both directions (no
 * token without a sentence, no sentence without a token).
 */
import type { PanelHost } from "./panel-host";
export const MESSAGES: Record<string, string> = {
  // Authentication and setup.
  "invalid": "That password isn't right.",
  "unauthorized": "Your session has ended. Sign in again to continue.",
  // A Linear sign-in whose access was taken away, said as the sign-in's own note says it.
  "reconnect required": "Linear access was removed. Reconnect to keep filing.",
  "auth failed": "That API key was rejected. Check you copied all of it, and that it hasn't been revoked.",
  // Without these two, both would fall back to "You don't have permission to do that."
  "setup token too short": "The ADMIN_SETUP_TOKEN saved on this relay is shorter than 24 characters, so setup stays locked. Save a longer value, then try again.",
  // The panel names the host's plans where it shows this (projectLimitMessage); this is the wording
  // for a host that names none.
  "project limit reached": "You've reached your plan's project limit. Delete a project to add another.",
  "invalid setup token": "That setup token doesn't match. Use the value you saved as ADMIN_SETUP_TOKEN.",
  "setup is disabled: set the ADMIN_SETUP_TOKEN secret": "Setup is locked. Save an ADMIN_SETUP_TOKEN secret on this relay to unlock it.",
  "already set up": "This page has already been set up. Sign in with the password you chose.",
  "token required": "Enter an API key before continuing.",
  "password must be ≥8 chars": "Choose a password of at least eight characters.",
  "rate limited": "Too many attempts. Wait a minute and try again.",

  // Projects.
  "id must be [a-z0-9-]{1,40}": "A project id can use lowercase letters, numbers, and hyphens, up to forty characters.",
  "not found": "That item no longer exists. It may have been deleted in another tab.",
  "origins must be a string[]": "Enter each site address on its own row.",
  "at most 50 origins": "That's more than fifty site addresses. Fifty is the limit for one project.",
  "each origin must be a valid scheme://host[:port]": "Start each site address with https:// and leave off anything after the domain and port, like https://example.com.",
  "bad origin": "This page's address isn't allowed to make changes here. Open the dashboard from its usual address and try again.",
  "invalid mode": "Choose one of the options under Who sees the widget.",
  "invalid key param": "That name can't be used in a link. Use letters, numbers, hyphens, or underscores, up to 40.",
  "access key must be at least 16 characters": "An access key needs at least sixteen characters.",
  "access key must be at most 256 characters": "An access key can have at most 256 characters.",
  "access key required": "Add an access key, or press Generate. Without one, nobody sees the feedback widget.",
  "theme.accent must be a six-digit hex color, e.g. #0a2540": "The widget color needs to be a six-digit hex value, like #0a2540.",

  // Screenshots. Storage is optional: a Workers relay with no R2 (`SHOTS`) binding takes
  // reports without images and is working as configured, so this is a setup fact, not a fault.
  "unsupported screenshot type": "That screenshot is in a format the dashboard doesn't show. You can still delete it.",
  "no screenshot storage configured": "Screenshots aren't being saved on this relay. Feedback still arrives without images.",

  // Destinations.
  "invalid destination": "Some tracker settings are missing or not valid. Check the Where feedback goes section.",
  "unknown destination kind": "Burnside Steps can't send feedback to that tracker. Choose Linear, GitHub, or GitLab.",
  // Shown on Integrations (Check again) and on a project page (teams, repositories), so it
  // names neither screen's sections: the connection has no key stored.
  "no token configured": "There's no API key saved for this connection. Replace its API key on Integrations.",
  // Check again on a GitLab key needs the server to ask; it never guesses gitlab.com.
  "gitlab host required": "Burnside Steps only checks a GitLab API key on a server it's been told about. If reports don't arrive, replace the API key.",
  "network error": "The tracker didn't answer. It may be down for a moment. Try again shortly.",
  "teamId required": "Choose a team before saving.",
  "linear teams unavailable": "Linear didn't send back your teams. Try again, or enter the team and project ids by hand.",
  "invalid search": "Type at least two characters to search, and no more than a hundred.",
  "GitLab host is not allow-listed": "Project lists load only from gitlab.com or a host in GITLAB_ALLOWED_HOSTS. Type the project's path instead.",
  "github repos unavailable": "GitHub didn't send back your repositories. Try again, or type the path.",
  "gitlab repos unavailable": "GitLab didn't send back your projects. Try again, or type the path.",
  "linear teamId required": "Choose a Linear team before saving.",
  "gitlab projectId required": "Enter the GitLab project's path or id.",
  "gitlab host is not allow-listed; add it to GITLAB_ALLOWED_HOSTS (gitlab.com needs no configuration)":
    "That GitLab host isn't allowed. Add it to the GITLAB_ALLOWED_HOSTS setting on this relay. gitlab.com needs no configuration.",
  "github owner and repo required": "Enter both the GitHub owner and the repository name.",
  "github owner and repo must be plain names": "Enter the owner and repository as plain names, not a full URL.",

  // Connections: the keys a tracker holds.
  "invalid connection": "That connection isn't available. Reload the page and choose it again.",
  "project id taken": "Another project already uses this id. Change the id, or the name it's made from.",
  "connection not found": "That connection is no longer here. It may have been removed in another tab. Reload the page and choose another.",
  "token or name required": "Enter a new API key or a new name before saving.",
  "name must be text of at most 100 characters": "Choose a name of at most one hundred characters.",

  // Connect Linear by signing in.
  "invalid state": "That sign-in took too long or was started in another window. Press Connect Linear to try again.",
  "could not connect": "Couldn't connect Linear. Try again, or paste an API key instead.",
  "invalid return": "Couldn't start the sign-in. Reload the page and try again.",
  "invalid code": "Linear didn't send back a sign-in. Try Connect Linear again.",
  "not configured": "Signing in with Linear isn't available here. Paste an API key instead.",
  "a sign-in has no key to replace": "A sign-in has no API key to replace. Reconnect it instead.",
  // Reconnect signed in to another workspace than the connection's; nothing was saved.
  "different workspace": "That Linear account is in a different workspace. Sign in to the workspace this connection uses, or use Connect Linear to add it as a new connection.",
};

/** Chosen when the token is unmapped, or absent, by what the status can still tell us. */
const BY_STATUS: [test: (s: number) => boolean, message: string][] = [
  [(s) => s === 0, "Couldn't reach the server. Check your connection and try again."],
  [(s) => s === 401, "Your session has ended. Sign in again to continue."],
  [(s) => s === 403, "You don't have permission to do that."],
  [(s) => s === 404, "That item no longer exists. It may have been deleted in another tab."],
  [(s) => s === 429, "Too many attempts. Wait a minute and try again."],
  [(s) => s >= 500, "The server returned an error. Trying again usually works."],
  [(s) => s >= 400, "That wasn't accepted. Check what you entered and try again."],
];

const GENERIC = "That didn't work. Trying again usually works.";

/**
 * The sentence for a server error.
 *
 * An unmapped token is never shown. It IS logged, and that is deliberate rather than tidy: on a
 * self-host the person reading this screen is the same person who has to debug it, and the panel
 * is the only place the token surfaces at all. Swallowing it would trade one bad outcome for
 * another. The spec asserts both halves.
 */
export function errorMessage(token: unknown, status?: number): string {
  const key = typeof token === "string" ? token : "";
  if (key && key in MESSAGES) return MESSAGES[key]!;
  if (key) console.warn(`[admin] no message for server error token: ${JSON.stringify(key)}`);
  if (typeof status === "number") {
    for (const [test, message] of BY_STATUS) if (test(status)) return message;
  }
  return GENERIC;
}

/** "project limit reached", in the host's own plan names when it has them. */
export function projectLimitMessage(plans: PanelHost["plans"]): string {
  return plans
    ? `You've reached the number of projects ${plans.limited} covers. Delete a project to add another, or go ${plans.full}.`
    : MESSAGES["project limit reached"]!;
}
