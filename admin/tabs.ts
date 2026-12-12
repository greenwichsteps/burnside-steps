import type { PanelTab } from "./panel-host";

// The self-hosted relay's tabs list, here rather than as an inline literal in app.ts so it is
// importable and assertable without triggering app.ts's module-scope boot() call. Empty: Projects,
// Integrations and Screenshots are the shared screens, a host's tabs are only what it adds, and a
// self-hosted relay adds none.
export const tabs: PanelTab[] = [];
