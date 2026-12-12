export type Step = "secret" | "claim" | "login" | "panel";

export interface WizardState {
  setupReady: boolean;
  setup: boolean;
  authed: boolean;
}

// Signed in always means the panel. Whether a tracker is connected and whether a project exists is
// the first run's business on Projects, not a routing decision made at boot.
export function resolveStep(s: WizardState): Step {
  if (!s.setup) return s.setupReady ? "claim" : "secret";
  if (!s.authed) return "login";
  return "panel";
}

/**
 * `consent` emits `data-consent="deferred"`.
 *
 * A per-project consent switch cannot be a setting the WIDGET reads at runtime: consent is decided
 * before the first network call, a server-side setting lives on the server, and reading it needs
 * exactly the request consent is meant to gate. Gating submissions instead would be an access
 * control, not consent, because the collection has already happened by then.
 *
 * So the switch changes the SNIPPET. Ticked once, every copy the panel hands out carries the
 * attribute, including the one a colleague copies next month.
 */
export function buildSnippet(origin: string, projectId: string, mode?: string, consent?: boolean): string {
  const modeAttr = mode ? ` data-mode="${mode}"` : "";
  const consentAttr = consent ? ` data-consent="deferred"` : "";
  return `<script src="${origin}/widget.js" type="module" data-project="${projectId}"${modeAttr}${consentAttr}></script>`;
}

// The stored `mode` and the presence of an `accessKey` together decide the
// effective mode. A stored key means the project is keyed (a keyed project
// can have accessKey set but mode still "on"); to leave key mode the
// operator clears the key. This keeps "has a key" and "is in key mode" from
// diverging and never silently downgrades a keyed project to an ungated mode.
export function effectiveMode(p: { mode?: string; accessKey?: string }): string {
  return p.accessKey ? "key" : (p.mode || "on");
}

// Maps an effective mode to the `data-mode` value buildSnippet should emit.
// "on" is the widget default, so it emits no attribute.
export function snippetAttr(mode: string): string | undefined {
  return mode === "on" ? undefined : mode;
}

/** The embed line the panel hands out for a project: its mode and consent setting travel with it. */
export function projectSnippet(host: { buildSnippet: (projectId: string, mode?: string, consent?: boolean) => string }, p: { id: string; mode?: string; accessKey?: string; requireConsent?: boolean }): string {
  return host.buildSnippet(p.id, snippetAttr(effectiveMode(p)), p.requireConsent === true);
}
