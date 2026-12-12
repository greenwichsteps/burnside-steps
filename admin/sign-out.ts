import { api } from "./dom";

/**
 * The relay's Sign out. It reloads only once the session is gone, and says so beside the button
 * otherwise: reloading whatever the POST answered would take a failed sign-out (offline, a relay
 * error) straight back into the dashboard, still signed in, as if the click had done nothing.
 */
export async function signOut(button: HTMLElement | null, call = api, reload = () => location.reload()): Promise<void> {
  document.getElementById("out-failed")?.remove();
  const { status } = await call("/logout", { method: "POST" });
  // 401: the session had already ended, which is all signing out was for.
  if ((status >= 200 && status < 300) || status === 401) return reload();
  button?.insertAdjacentHTML("afterend", `<p class="ds-note" role="alert" id="out-failed">Couldn't sign out. Check your connection, then try again.</p>`);
}
