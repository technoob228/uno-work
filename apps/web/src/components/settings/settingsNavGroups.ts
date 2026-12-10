/**
 * The Settings sidebar, as data: organized cleanly by scope so every setting
 * has ONE home, AI Providers is front-and-center, and nothing is duplicated
 * when Dev mode is turned on.
 *
 * Base sidebar (8 items, 3 honest scope groups + inline Dev mode toggle in footer):
 *  - Uno account    (Account, Connectors, Security) — follows you everywhere
 *  - Workspace & AI (AI Providers, Assistants, Computers) — per computer / workspace
 *  - This app       (App, Browser) — this device only
 *  - Developer      (only when Dev mode is ON — strictly developer-only pages,
 *    never duplicating normal user sections)
 *
 * Kept free of React so the grouping can be tested with plain objects.
 *
 * @module components/settings/settingsNavGroups
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ActivityIcon,
  BlocksIcon,
  CircleUserIcon,
  CodeIcon,
  FlaskConicalIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  Link2Icon,
  LockIcon,
  MonitorIcon,
  PuzzleIcon,
  ServerIcon,
  Settings2Icon,
  SmartphoneIcon,
  SparklesIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import type { FeatureFlagKey } from "../../featureFlags";
import {
  appSettingsPath,
  environmentSettingsPath,
  type AppSettingsSection,
  type EnvironmentSettingsSection,
} from "./settingsScopeRoutes";

type NavIcon = ComponentType<{ className?: string }>;

export interface SettingsNavEntry {
  readonly label: string;
  readonly to: string;
  readonly icon: NavIcon;
  /** Additional paths that keep this entry highlighted (e.g. Computers sub-tabs). */
  readonly matchPaths?: ReadonlyArray<string>;
}

export type SettingsNavGroupKind = "account" | "workspace" | "device" | "developer";

export type SettingsNavGroup =
  | {
      readonly kind: "account" | "workspace" | "device";
      readonly heading: string;
      readonly entries: ReadonlyArray<SettingsNavEntry>;
    }
  | {
      readonly kind: "developer";
      readonly heading: string;
      readonly environmentId: EnvironmentId | null;
      readonly entries: ReadonlyArray<SettingsNavEntry>;
    };

export const ACCOUNT_NAV_GROUP_HEADING = "Uno account";
export const WORKSPACE_NAV_GROUP_HEADING = "Workspace & AI";
export const APP_NAV_GROUP_HEADING = "This app";
export const DEVELOPER_NAV_GROUP_HEADING = "Developer tools";

/**
 * Primary settings paths. Every core user setting lives here — never hidden
 * behind Dev mode or an account feature flag.
 */
export const SIMPLE_SETTINGS_PATHS = {
  account: "/settings/account",
  ai: "/settings/ai",
  connectors: "/settings/connectors",
  skills: "/settings/skills",
  assistants: "/settings/assistants-phone",
  projects: "/settings/projects",
  computer: "/settings/computer",
  /** Local computer trust & journal (tab inside Computers). */
  myComputer: "/settings/my-computer",
  /** All connected computers (tab inside Computers). */
  workspace: "/settings/workspace",
  /** Cloud computer account permissions (tab inside Computers). */
  computerAccess: "/settings/computer-access",
  security: "/settings/security",
  appGeneral: "/settings/app/general",
  browser: "/settings/app/browser",
  vault: "/settings/vault",
  keyboard: "/settings/keyboard",
  developer: "/settings/developer",
} as const;

/** All sub-routes belonging to the unified AI Providers section (Providers, Models & Chats, Skills). */
export const AI_SECTION_PATHS: ReadonlyArray<string> = [
  SIMPLE_SETTINGS_PATHS.ai,
  SIMPLE_SETTINGS_PATHS.skills,
];

/** All sub-routes belonging to the unified Computers section (plus Projects). */
export const COMPUTERS_SECTION_PATHS: ReadonlyArray<string> = [
  SIMPLE_SETTINGS_PATHS.computer,
  SIMPLE_SETTINGS_PATHS.workspace,
  SIMPLE_SETTINGS_PATHS.myComputer,
  SIMPLE_SETTINGS_PATHS.computerAccess,
  SIMPLE_SETTINGS_PATHS.projects,
];

/** All sub-routes belonging to the unified App section (Appearance + Keyboard). */
export const APP_SECTION_PATHS: ReadonlyArray<string> = [
  SIMPLE_SETTINGS_PATHS.appGeneral,
  SIMPLE_SETTINGS_PATHS.keyboard,
];

/** All sub-routes belonging to the unified Browser section (Browser + Saved logins). */
export const BROWSER_SECTION_PATHS: ReadonlyArray<string> = [
  SIMPLE_SETTINGS_PATHS.browser,
  SIMPLE_SETTINGS_PATHS.vault,
];

const ACCOUNT_NAV_ENTRIES: ReadonlyArray<SettingsNavEntry> = [
  { label: "Account", to: SIMPLE_SETTINGS_PATHS.account, icon: CircleUserIcon },
  { label: "Connectors", to: SIMPLE_SETTINGS_PATHS.connectors, icon: BlocksIcon },
  { label: "Security", to: SIMPLE_SETTINGS_PATHS.security, icon: LockIcon },
];

const WORKSPACE_NAV_ENTRIES: ReadonlyArray<SettingsNavEntry> = [
  {
    label: "AI Providers",
    to: SIMPLE_SETTINGS_PATHS.ai,
    icon: SparklesIcon,
    matchPaths: AI_SECTION_PATHS,
  },
  { label: "Assistants", to: SIMPLE_SETTINGS_PATHS.assistants, icon: SmartphoneIcon },
  {
    label: "Computers",
    to: SIMPLE_SETTINGS_PATHS.computer,
    icon: MonitorIcon,
    matchPaths: COMPUTERS_SECTION_PATHS,
  },
];

const DEVICE_NAV_ENTRIES: ReadonlyArray<SettingsNavEntry> = [
  {
    label: "App",
    to: SIMPLE_SETTINGS_PATHS.appGeneral,
    icon: Settings2Icon,
    matchPaths: APP_SECTION_PATHS,
  },
  {
    label: "Browser",
    to: SIMPLE_SETTINGS_PATHS.browser,
    icon: GlobeIcon,
    matchPaths: BROWSER_SECTION_PATHS,
  },
];

/**
 * Entries shown in the Developer tools group when Dev mode is ON.
 * Strictly developer-only surfaces — zero duplication of Account, AI,
 * Connectors, Computers, App General, Browser, or Credentials.
 */
interface DeveloperAppNavItem {
  readonly kind: "app";
  readonly label: string;
  readonly section: AppSettingsSection;
  readonly icon: NavIcon;
  readonly flag?: FeatureFlagKey;
}

interface DeveloperFlatNavItem {
  readonly kind: "flat";
  readonly label: string;
  readonly to: string;
  readonly icon: NavIcon;
  readonly flag?: FeatureFlagKey;
}

interface DeveloperEnvNavItem {
  readonly kind: "environment";
  readonly label: string;
  readonly section: EnvironmentSettingsSection;
  readonly icon: NavIcon;
}

type DeveloperNavSpec = DeveloperAppNavItem | DeveloperFlatNavItem | DeveloperEnvNavItem;

const DEVELOPER_TOOL_SPECS: ReadonlyArray<DeveloperNavSpec> = [
  { kind: "flat", label: "Developer prefs", to: SIMPLE_SETTINGS_PATHS.developer, icon: CodeIcon },
  { kind: "environment", label: "Source Control", section: "source-control", icon: GitBranchIcon },
  { kind: "environment", label: "Worktrees", section: "worktrees", icon: FolderTreeIcon },
  { kind: "app", label: "Remote Machines", section: "connections", icon: Link2Icon },
  { kind: "environment", label: "Machine & API Keys", section: "general", icon: ServerIcon },
  { kind: "environment", label: "Apps SDK & AI", section: "apps", icon: SparklesIcon },
  {
    kind: "flat",
    label: "Extensions",
    to: "/settings/extensions",
    icon: PuzzleIcon,
    flag: "plugins",
  },
  { kind: "environment", label: "Diagnostics", section: "diagnostics", icon: ActivityIcon },
  { kind: "app", label: "Labs", section: "labs", icon: FlaskConicalIcon },
];

/** All primary nav entries combined (useful for tests and route classification). */
export const SIMPLE_NAV_ENTRIES: ReadonlyArray<SettingsNavEntry> = [
  ...ACCOUNT_NAV_ENTRIES,
  ...WORKSPACE_NAV_ENTRIES,
  ...DEVICE_NAV_ENTRIES,
];

export function isSimpleSettingsPath(pathname: string): boolean {
  return (Object.values(SIMPLE_SETTINGS_PATHS) as ReadonlyArray<string>).includes(pathname);
}

export function isNavEntryActive(entry: SettingsNavEntry, pathname: string): boolean {
  if (pathname === entry.to) return true;
  return entry.matchPaths !== undefined && entry.matchPaths.includes(pathname);
}

/** Where Settings opens (consistent whether Dev mode is on or off). */
export const SIMPLE_SETTINGS_LANDING = SIMPLE_SETTINGS_PATHS.account;

export function machineNavGroupHeading(machineLabel: string): string {
  return `Developer · ${machineLabel}`;
}

/**
 * Build the grouped Settings sidebar nav.
 *
 * - Default ("simple"): Uno account, AI & workspace, This app.
 * - With Dev mode ("developer"): the same three clean groups + Developer tools
 *   (only truly developer-only surfaces; no duplicates).
 */
export function buildSettingsNavGroups(input: {
  readonly isWebApp: boolean;
  readonly isFlagEnabled: (flag: FeatureFlagKey | undefined) => boolean;
  readonly machine: { readonly environmentId: EnvironmentId; readonly label: string } | null;
  readonly mode?: "simple" | "developer";
  /** Kept optional for backwards-compatible call sites; Connectors and Skills are always visible. */
  readonly assistantsUpdate?: boolean;
}): ReadonlyArray<SettingsNavGroup> {
  const browserEnabled = input.isFlagEnabled("browserCompanion");
  const vaultEnabled = input.isFlagEnabled("vault");
  const deviceEntries: SettingsNavEntry[] = [
    {
      label: "App",
      to: SIMPLE_SETTINGS_PATHS.appGeneral,
      icon: Settings2Icon,
      matchPaths: APP_SECTION_PATHS,
    },
  ];
  if (browserEnabled || vaultEnabled) {
    deviceEntries.push({
      label: browserEnabled ? "Browser" : "Saved logins",
      to: browserEnabled ? SIMPLE_SETTINGS_PATHS.browser : SIMPLE_SETTINGS_PATHS.vault,
      icon: GlobeIcon,
      matchPaths: BROWSER_SECTION_PATHS,
    });
  }

  const groups: SettingsNavGroup[] = [
    {
      kind: "account",
      heading: ACCOUNT_NAV_GROUP_HEADING,
      entries: ACCOUNT_NAV_ENTRIES,
    },
    {
      kind: "workspace",
      heading: WORKSPACE_NAV_GROUP_HEADING,
      entries: WORKSPACE_NAV_ENTRIES,
    },
    {
      kind: "device",
      heading: APP_NAV_GROUP_HEADING,
      entries: deviceEntries,
    },
  ];

  if (input.mode === "developer") {
    const machine = input.machine;
    const devEntries: SettingsNavEntry[] = [];
    for (const spec of DEVELOPER_TOOL_SPECS) {
      if (spec.kind === "app") {
        if (!input.isFlagEnabled(spec.flag)) continue;
        devEntries.push({
          label: spec.label,
          icon: spec.icon,
          to: appSettingsPath(spec.section),
        });
      } else if (spec.kind === "flat") {
        if (!input.isFlagEnabled(spec.flag)) continue;
        devEntries.push({
          label: spec.label,
          icon: spec.icon,
          to: spec.to,
        });
      } else if (machine) {
        devEntries.push({
          label: spec.label,
          icon: spec.icon,
          to: environmentSettingsPath(machine.environmentId, spec.section),
        });
      }
    }

    groups.push({
      kind: "developer",
      heading: machine ? machineNavGroupHeading(machine.label) : DEVELOPER_NAV_GROUP_HEADING,
      environmentId: machine?.environmentId ?? null,
      entries: devEntries,
    });
  }

  return groups;
}
