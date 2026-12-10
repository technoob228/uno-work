/**
 * The Settings sidebar, as data: which entries belong to this app and which
 * belong to the machine currently being configured.
 *
 * Grouping is the whole point. A person reading "Agents" under a heading that
 * names a machine knows the page changes when they pick another machine; a
 * person reading "General" under "This app" knows it does not. The routes and
 * section ids are unchanged — only the presentation groups them.
 *
 * Kept free of React so the grouping can be tested with plain objects.
 *
 * @module components/settings/settingsNavGroups
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ActivityIcon,
  ArchiveIcon,
  BlocksIcon,
  BookOpenIcon,
  BotIcon,
  CircleUserIcon,
  CodeIcon,
  FolderKanbanIcon,
  FolderTreeIcon,
  MonitorIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyboardIcon,
  KeyRoundIcon,
  LaptopIcon,
  LayersIcon,
  LockIcon,
  Link2Icon,
  PlugIcon,
  PuzzleIcon,
  Settings2Icon,
  SmartphoneIcon,
  SparklesIcon,
  TerminalSquareIcon,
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

interface AppNavItem {
  readonly label: string;
  readonly section: AppSettingsSection;
  readonly icon: NavIcon;
  /** When set, the entry is hidden unless this feature flag is enabled. */
  readonly flag?: FeatureFlagKey;
}

interface EnvironmentNavItem {
  readonly label: string;
  readonly section: EnvironmentSettingsSection;
  readonly icon: NavIcon;
}

/**
 * Developer tools (Dev mode): only what the main groups don't have. General,
 * Browser, the computers list and Computer access are in the main groups now
 * and are not listed twice.
 */
const APP_NAV_ITEMS: ReadonlyArray<AppNavItem> = [
  { label: "Remote access", section: "connections", icon: Link2Icon },
  { label: "Mobile app pairing", section: "phone", icon: SmartphoneIcon },
  { label: "Labs", section: "labs", icon: FlaskConicalIcon },
];

const ENVIRONMENT_NAV_ITEMS: ReadonlyArray<EnvironmentNavItem> = [
  { label: "General", section: "general", icon: Settings2Icon },
  { label: "Agents", section: "providers", icon: PlugIcon },
  { label: "Harnesses", section: "harnesses", icon: TerminalSquareIcon },
  { label: "Assistant", section: "assistants", icon: BotIcon },
  { label: "Apps", section: "apps", icon: SparklesIcon },
  { label: "Source Control", section: "source-control", icon: GitBranchIcon },
  { label: "Worktrees", section: "worktrees", icon: FolderTreeIcon },
  { label: "Diagnostics", section: "diagnostics", icon: ActivityIcon },
  { label: "Archive", section: "archived", icon: ArchiveIcon },
];

/**
 * Credentials (one store for every machine), the machines list and Extensions
 * are reached through the primary daemon and do not change with the machine
 * selector, so they sit with the app's own entries.
 */
interface FlatNavItem {
  readonly label: string;
  readonly to: string;
  readonly icon: NavIcon;
  readonly flag?: FeatureFlagKey;
}

const FLAT_APP_NAV_ITEMS: ReadonlyArray<FlatNavItem> = [
  { label: "Credentials", to: "/settings/vault", icon: KeyRoundIcon, flag: "vault" },
  { label: "Extensions", to: "/settings/extensions", icon: PuzzleIcon, flag: "plugins" },
];

export interface SettingsNavEntry {
  readonly label: string;
  readonly to: string;
  readonly icon: NavIcon;
}

/**
 * The main groups (overhaul 09.12): what a page belongs to is in its group's
 * heading — the Uno account, AI, computers, this app. They are the same with
 * and without Dev mode; Dev mode only adds "Developer tools" and the raw
 * per-machine pages after them.
 */
export type MainNavGroupKind = "account" | "ai" | "computers" | "this-app";

export type SettingsNavGroup =
  | {
      readonly kind: MainNavGroupKind;
      readonly heading: string;
      readonly entries: ReadonlyArray<SettingsNavEntry>;
    }
  | {
      readonly kind: "app";
      readonly heading: string;
      readonly entries: ReadonlyArray<SettingsNavEntry>;
    }
  | {
      readonly kind: "machine";
      readonly heading: string;
      readonly environmentId: EnvironmentId;
      readonly entries: ReadonlyArray<SettingsNavEntry>;
    };

export const APP_NAV_GROUP_HEADING = "Developer tools";

/** Every page of the main nav, by name. The routes are unchanged since 01.10. */
export const SIMPLE_SETTINGS_PATHS = {
  account: "/settings/account",
  ai: "/settings/ai",
  connectors: "/settings/connectors",
  skills: "/settings/skills",
  assistants: "/settings/assistants-phone",
  projects: "/settings/projects",
  /** The list of computers on the account (was "My machines", Dev mode only). */
  computers: "/settings/workspace",
  computer: "/settings/computer",
  /** The person's own computer: what agents may do there, the journal, Stop all (13.11). */
  myComputer: "/settings/my-computer",
  security: "/settings/security",
  general: "/settings/app/general",
  keyboard: "/settings/keyboard",
  browser: "/settings/app/browser",
  developer: "/settings/developer",
} as const;

interface MainNavItem extends SettingsNavEntry {
  readonly flag?: FeatureFlagKey;
}

/**
 * Uno Work 2.0 has its own places for what these pages did: bots keep their
 * settings on the bot, AI accounts live under AI, computers under Computers.
 * Settings must not open a second copy of any of them.
 */
const V2_HIDDEN_PATHS: ReadonlySet<string> = new Set([SIMPLE_SETTINGS_PATHS.assistants]);
const V2_REDIRECTED_ENTRIES: Readonly<Record<string, SettingsNavEntry>> = {
  [SIMPLE_SETTINGS_PATHS.ai]: { label: "AI accounts", to: "/ai-sources", icon: SparklesIcon },
  [SIMPLE_SETTINGS_PATHS.computers]: { label: "All computers", to: "/computers", icon: LayersIcon },
};
const V2_HIDDEN_ENVIRONMENT_SECTIONS: ReadonlySet<EnvironmentSettingsSection> = new Set([
  "assistants",
]);

const MAIN_NAV: ReadonlyArray<{
  readonly kind: MainNavGroupKind;
  readonly heading: string;
  readonly entries: ReadonlyArray<MainNavItem>;
}> = [
  {
    kind: "account",
    heading: "Uno account",
    entries: [
      { label: "Account", to: SIMPLE_SETTINGS_PATHS.account, icon: CircleUserIcon },
      // Always here (Misha 09.12: "I can't find Gmail"): no Dev mode, no gate.
      { label: "Connectors", to: SIMPLE_SETTINGS_PATHS.connectors, icon: BlocksIcon },
      { label: "Assistants & phone", to: SIMPLE_SETTINGS_PATHS.assistants, icon: SmartphoneIcon },
    ],
  },
  {
    kind: "ai",
    heading: "AI",
    entries: [
      { label: "Models & agents", to: SIMPLE_SETTINGS_PATHS.ai, icon: SparklesIcon },
      { label: "Skills", to: SIMPLE_SETTINGS_PATHS.skills, icon: BookOpenIcon },
    ],
  },
  {
    kind: "computers",
    heading: "Computers",
    entries: [
      { label: "All computers", to: SIMPLE_SETTINGS_PATHS.computers, icon: LayersIcon },
      { label: "Computer settings", to: SIMPLE_SETTINGS_PATHS.computer, icon: MonitorIcon },
      { label: "Agents on my computer", to: SIMPLE_SETTINGS_PATHS.myComputer, icon: LaptopIcon },
      { label: "Projects", to: SIMPLE_SETTINGS_PATHS.projects, icon: FolderKanbanIcon },
      // 16.10 Misha: Security out of Developer — internet access and the red button are for everyone.
      { label: "Security", to: SIMPLE_SETTINGS_PATHS.security, icon: LockIcon },
    ],
  },
  {
    kind: "this-app",
    heading: "This app",
    entries: [
      { label: "General", to: SIMPLE_SETTINGS_PATHS.general, icon: Settings2Icon },
      { label: "Keyboard", to: SIMPLE_SETTINGS_PATHS.keyboard, icon: KeyboardIcon },
      {
        label: "Browser",
        to: SIMPLE_SETTINGS_PATHS.browser,
        icon: GlobeIcon,
        flag: "browserCompanion",
      },
      { label: "Developer", to: SIMPLE_SETTINGS_PATHS.developer, icon: CodeIcon },
    ],
  },
];

/** The main entries, flat (Developer page, tests). */
export const SIMPLE_NAV_ENTRIES: ReadonlyArray<SettingsNavEntry> = MAIN_NAV.flatMap(
  (group) => group.entries,
);

export function isSimpleSettingsPath(pathname: string): boolean {
  return (Object.values(SIMPLE_SETTINGS_PATHS) as ReadonlyArray<string>).includes(pathname);
}

/** Where Settings opens, with or without Dev mode. */
export const SIMPLE_SETTINGS_LANDING = SIMPLE_SETTINGS_PATHS.account;

export function machineNavGroupHeading(machineLabel: string): string {
  return `Machine: ${machineLabel}`;
}

/**
 * Which main entry a page belongs to, so the nav lights the right row on the
 * pages it doesn't list itself — a chat's "Sign in" lands on the machine's
 * Agents page, an assistant's link on its machine's Assistant page.
 */
export function activeSettingsNavPath(pathname: string, devMode: boolean): string {
  if (devMode) return pathname;
  const section = /^\/settings\/environment\/[^/]+\/([^/]+)/.exec(pathname)?.[1];
  switch (section) {
    case "providers":
    case "harnesses":
      return SIMPLE_SETTINGS_PATHS.ai;
    case "assistants":
      return SIMPLE_SETTINGS_PATHS.assistants;
    case "archived":
    case "general":
      return SIMPLE_SETTINGS_PATHS.computer;
    default:
      break;
  }
  if (pathname === "/settings/computer-access") return SIMPLE_SETTINGS_PATHS.computer;
  if (pathname === "/settings/app/phone") return SIMPLE_SETTINGS_PATHS.assistants;
  return pathname;
}

/**
 * Build the grouped nav. `machine` is the machine being configured (null
 * before the app knows any, in which case its raw pages aren't listed rather
 * than a group of broken links).
 */
export function buildSettingsNavGroups(input: {
  readonly isWebApp: boolean;
  readonly isFlagEnabled: (flag: FeatureFlagKey | undefined) => boolean;
  readonly machine: { readonly environmentId: EnvironmentId; readonly label: string } | null;
  /**
   * "simple": the main groups (no Dev mode). "developer": the main groups,
   * then Developer tools and the machine's raw pages. "classic": only the
   * developer groups (the list on Settings → Developer).
   */
  readonly mode?: "classic" | "simple" | "developer";
}): ReadonlyArray<SettingsNavGroup> {
  const unoWorkV2 = input.isFlagEnabled("unoWorkV2");
  const mainGroups: SettingsNavGroup[] = MAIN_NAV.map((group) => ({
    kind: group.kind,
    heading: group.heading,
    entries: group.entries
      .filter((entry) => input.isFlagEnabled(entry.flag))
      .filter((entry) => !(unoWorkV2 && V2_HIDDEN_PATHS.has(entry.to)))
      .map(({ label, to, icon }) =>
        unoWorkV2 && V2_REDIRECTED_ENTRIES[to] ? V2_REDIRECTED_ENTRIES[to] : { label, to, icon },
      ),
  }));
  if (input.mode === "simple") return mainGroups;
  const appEntries: SettingsNavEntry[] = [
    ...APP_NAV_ITEMS.filter((item) => input.isFlagEnabled(item.flag)).map((item) => ({
      label: item.label,
      icon: item.icon,
      to: appSettingsPath(item.section),
    })),
    ...FLAT_APP_NAV_ITEMS.filter((item) => input.isFlagEnabled(item.flag)).map((item) => ({
      label: item.label,
      icon: item.icon,
      to: item.to,
    })),
  ];

  const groups: SettingsNavGroup[] = [
    ...(input.mode === "developer" ? mainGroups : []),
    { kind: "app", heading: APP_NAV_GROUP_HEADING, entries: appEntries },
  ];

  const machine = input.machine;
  if (machine) {
    // The browser build serves one machine; its entries are the same (09.12).
    const items = unoWorkV2
      ? ENVIRONMENT_NAV_ITEMS.filter((item) => !V2_HIDDEN_ENVIRONMENT_SECTIONS.has(item.section))
      : ENVIRONMENT_NAV_ITEMS;
    groups.push({
      kind: "machine",
      heading: machineNavGroupHeading(machine.label),
      environmentId: machine.environmentId,
      entries: items.map((item) => ({
        label: item.label,
        icon: item.icon,
        to: environmentSettingsPath(machine.environmentId, item.section),
      })),
    });
  }

  return groups;
}
