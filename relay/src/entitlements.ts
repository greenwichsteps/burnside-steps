/**
 * What a tenant's plan allows, in the terms the relay enforces. The relay holds no plans of its
 * own: every handler that needs this takes a resolver from its caller. A self-hosted relay passes
 * SELF_HOSTED; a host with plans passes one that resolves the tenant's.
 */
export interface Entitlements {
  maxProjects: number;
  // The plan MAY hide the badge. Whether it is hidden is the project's own `hideBadge`.
  removeBranding: boolean;
  theming: boolean; // per-project widget accent, served by handleWidgetConfig
}

/**
 * The plan for the request being handled. Required wherever it is taken, never defaulted, so a
 * host that forgets to pass its own cannot silently grant everything.
 */
export type ResolveEntitlements = () => Promise<Entitlements>;

// A self-hosted relay gets every feature, with no project cap.
export const SELF_HOSTED: Entitlements = { maxProjects: Infinity, removeBranding: true, theming: true };
