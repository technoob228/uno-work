/**
 * What the scope bar at the top of each settings page shows. A page either lets
 * the person pick which computer/project it applies to, or states plainly who
 * owns the settings on that page (Uno account, all computers, or this app).
 * Pure, so the table can be tested.
 *
 * @module components/settings/settingsPageScope
 */
import { SIMPLE_SETTINGS_PATHS } from "./settingsNavGroups";
import { parseSettingsScopeLocation } from "./settingsScopeRoutes";

export type SettingsPageScope =
  /** Project and computer can be picked, "All computers" included. */
  | { readonly kind: "scoped" }
  /** Only a computer: what's here exists per computer, projects don't apply. */
  | { readonly kind: "computer" }
  /** Nothing to pick: says who owns the page. */
  | { readonly kind: "owned"; readonly owner: SettingsPageOwner };

export type SettingsPageOwner =
  | "account"
  | "connectors"
  | "security"
  | "all-computers"
  | "my-computer"
  | "computer-access"
  | "projects"
  | "skills"
  | "assistants"
  | "this-computer"
  | "dev-mode"
  | "device"
  | "credentials"
  | "extensions";

const SCOPED_MACHINE_SECTIONS: ReadonlySet<string> = new Set([
  "general",
  "source-control",
  "worktrees",
]);

const COMPUTER_PICKER_PATHS: ReadonlySet<string> = new Set([
  SIMPLE_SETTINGS_PATHS.computer,
  SIMPLE_SETTINGS_PATHS.assistants,
]);

const OWNED_PATHS: Readonly<Record<string, SettingsPageOwner>> = {
  [SIMPLE_SETTINGS_PATHS.account]: "account",
  [SIMPLE_SETTINGS_PATHS.connectors]: "connectors",
  [SIMPLE_SETTINGS_PATHS.security]: "security",
  [SIMPLE_SETTINGS_PATHS.workspace]: "all-computers",
  [SIMPLE_SETTINGS_PATHS.myComputer]: "my-computer",
  [SIMPLE_SETTINGS_PATHS.computerAccess]: "computer-access",
  [SIMPLE_SETTINGS_PATHS.projects]: "projects",
  [SIMPLE_SETTINGS_PATHS.skills]: "skills",
  [SIMPLE_SETTINGS_PATHS.keyboard]: "device",
  [SIMPLE_SETTINGS_PATHS.developer]: "dev-mode",
  [SIMPLE_SETTINGS_PATHS.vault]: "credentials",
  "/settings/extensions": "extensions",
};

export function settingsPageScope(pathname: string): SettingsPageScope | null {
  if (pathname === SIMPLE_SETTINGS_PATHS.ai) return { kind: "scoped" };
  if (COMPUTER_PICKER_PATHS.has(pathname)) return { kind: "computer" };
  const owner = OWNED_PATHS[pathname];
  if (owner) return { kind: "owned", owner };
  const location = parseSettingsScopeLocation(pathname);
  if (pathname.startsWith("/settings/environment/")) {
    return location.section !== null && SCOPED_MACHINE_SECTIONS.has(location.section)
      ? { kind: "scoped" }
      : { kind: "computer" };
  }
  if (pathname.startsWith("/settings/app/")) return { kind: "owned", owner: "device" };
  return null;
}

/** The one-line scope summary shown on pages where nothing needs to be picked. */
export function settingsOwnerLine(owner: SettingsPageOwner, computerLabel: string): string {
  switch (owner) {
    case "account":
      return "Your Uno account, plan and balance — shared across every computer you sign in on.";
    case "connectors":
      return `Account apps connect once to your Uno account and work on every computer. Custom MCP servers and agent email belong to ${computerLabel}.`;
    case "security":
      return "Account-wide protection, network rules and access journal across your cloud computers.";
    case "all-computers":
      return "Every cloud computer and local machine connected to this app.";
    case "my-computer":
      return "Permissions and activity journal for cloud agents accessing your own connected computer.";
    case "computer-access":
      return "What each cloud computer — and the agents running on it — may do in your Uno account.";
    case "projects":
      return "Projects across your connected computers. Pick one to open its settings.";
    case "this-computer":
      return `These settings apply to ${computerLabel}.`;
    case "skills":
      return `Skills are installed on ${computerLabel} and apply to new chats there.`;
    case "assistants":
      return `Assistants and messenger channels on ${computerLabel}.`;
    case "dev-mode":
      return "Dev mode follows you across chats and unlocks developer tools in Settings.";
    case "device":
      return "Applies to Uno Work on this device only.";
    case "credentials":
      return "Saved website logins — stored on this computer, or synced across computers through your Uno account.";
    case "extensions":
      return `Plugins installed on ${computerLabel}.`;
  }
}
