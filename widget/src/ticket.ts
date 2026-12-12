import type { WidgetConfig } from "./types";

/**
 * Asks the relay for a submit ticket, at the moment a reporter presses Send.
 *
 * Not with widget-config: a ticket in that response makes it uncacheable on every deployment that
 * signs tickets, and so costs a request on every page view of every customer site. Fetched here
 * instead, it costs one request per REPORT.
 *
 * Resolves to `undefined` rather than throwing, whatever happens: a relay that signs no tickets
 * answers `{}`, and an error status, a network failure or the deadline is the same "no ticket" as
 * far as the caller is concerned. The submit goes out regardless and the relay decides; a
 * deployment that requires a ticket says "missing", which the widget already answers with one fresh
 * attempt. Refusing to send here would lose a report the reporter has already written over a token
 * they never saw.
 *
 * Bounded like every other outbound call the widget makes, and shorter than submit's
 * thirty seconds: this sits in front of the report on the Send path, and a relay slow to answer this
 * is not going to be quick with the upload behind it.
 */
export async function fetchTicket(config: Pick<WidgetConfig, "relay" | "projectId">, timeoutMs = 10000): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.relay}/api/ticket?project=${encodeURIComponent(config.projectId)}`, { signal: controller.signal });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { nonce?: unknown };
    // Crosses a trust boundary like everything else the relay sends: a non-string is no ticket.
    return typeof data.nonce === "string" && data.nonce ? data.nonce : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
