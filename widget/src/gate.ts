import type { WidgetConfig } from "./types";

/**
 * Extracts the one parameter the relay checks, so only the value being checked ever leaves the
 * page. This runs on page load, before any user action: sending the host page's ENTIRE query
 * string would send every reset token, magic link and session id on the customer's page with it.
 *
 * `keyParam` is required rather than defaulted. Defaulting it would let a call site that does not
 * know the operator's configured name silently check "burnside" and fail closed, which looks
 * exactly like a wrong key and is the harder failure to diagnose.
 */
export async function checkAccessKey(config: WidgetConfig, keyParam: string, timeoutMs = 10000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.relay}/api/gate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: config.projectId,
        key: new URLSearchParams(location.search).get(keyParam) ?? "",
      }),
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return data.ok === true;
  } catch { return false; }
  finally { clearTimeout(timer); }
}
