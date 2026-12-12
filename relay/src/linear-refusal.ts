/**
 * Whether Linear refused the token itself: a 401, or an AUTHENTICATION_ERROR in a GraphQL answer.
 * This is the one rule for when a sign-in is worth a forced refresh, shared by filing (linear.ts)
 * and the teams and Check routes (through fetchLinearTeams and identify). A 403 is not on it:
 * Linear refusing the request, not the token, which a new token would not change.
 */
export function refusesToken(status: number, json: unknown): boolean {
  if (status === 401) return true;
  const errors = json && typeof json === "object" ? (json as { errors?: unknown }).errors : undefined;
  return Array.isArray(errors) && errors.some((e) => (e as { extensions?: { code?: unknown } } | null)?.extensions?.code === "AUTHENTICATION_ERROR");
}
