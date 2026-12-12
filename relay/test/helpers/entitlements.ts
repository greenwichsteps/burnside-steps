import { SELF_HOSTED, type ResolveEntitlements } from "../../src/entitlements";

/** Every feature with no cap, as a self-hosted relay resolves its plan. */
export const everything: ResolveEntitlements = () => Promise.resolve(SELF_HOSTED);

/** Every feature, with a project cap. */
export const capped = (maxProjects: number): ResolveEntitlements =>
  () => Promise.resolve({ ...SELF_HOSTED, maxProjects });

/** No project cap, and neither badge removal nor theming. */
export const locked: ResolveEntitlements = () => Promise.resolve({ ...SELF_HOSTED, removeBranding: false, theming: false });
