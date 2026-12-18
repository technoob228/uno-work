/**
 * Settings → Account: how this window signs out of the Uno account. Pure, so
 * the table can be tested.
 * - desktop app, signed in: the app holds the token — "Sign out" and
 *   "Switch account" drop it here;
 * - the browser at app.uno4.work (or a box's own Work domain): "/logout"
 *   ends the console session;
 * - the computer's direct address or localhost: nothing to sign out of here.
 *
 * @module components/settings/accountSettings.logic
 */
export type AccountSignOutKind = "desktop" | "web" | "none";

export function accountSignOutKind(input: {
  readonly transport: "work-proxy" | "desktop" | "none";
  readonly signedIn: boolean;
  readonly isWebApp: boolean;
  readonly loopback: boolean;
}): AccountSignOutKind {
  if (!input.signedIn) return "none";
  if (input.transport === "desktop") return "desktop";
  if (input.isWebApp && !input.loopback) return "web";
  return "none";
}
