import type { Env, ProjectConfig, Meta } from "../types";
import { resolveDestination } from "./resolve";
import { submitToLinear } from "../linear";
import { submitToGithub } from "./github";
import { submitToGitlab } from "./gitlab";
import type { TenantId } from "../storage/types";

export interface SubmitInput {
  env: Env; project: ProjectConfig; meta: Meta; screenshot: Blob | null; ua: string | null; relayOrigin: string; tenantId: TenantId;
}
export interface Destination { submit(input: SubmitInput): Promise<string> }

export function getDestination(project: ProjectConfig): Destination {
  const dest = resolveDestination(project);
  switch (dest.kind) {
    case "linear":
      return { submit: (i) => submitToLinear(i.env, i.project, i.meta, i.screenshot, i.ua, i.tenantId) };
    case "github":
      return { submit: (i) => submitToGithub(i, dest) };
    case "gitlab":
      return { submit: (i) => submitToGitlab(i, dest) };
  }
}
