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
 * Uno Work 2.0 in the browser: the web is only a front end, not "on" a
 * computer, so pages that are all about the backend serving this window
 * (pairing other devices to it) are not listed. The desktop app keeps them.
 */
const V2_WEB_HIDDEN_APP_SECTIONS: ReadonlySet<AppSettingsSection> = new Set(["connections"]);

export function isV2WebHiddenAppSection(section: AppSettingsSection): boolean {
  return V2_WEB_HIDDEN_APP_SECTIONS.has(section);
}

/** Uno Work 2.0: assistants are bots, so no machine lists its Assistant page. */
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

/**
 * Uno Work 2.0 Settings (Pass 4): six flat pages, never leaving `/settings/*`.
 * Everything the 38 old routes did folds into one of them; Dev mode adds one
 * `Advanced` entry (the Developer page lists the raw pages), not 26 rows.
 */
export const V2_SETTINGS_PATHS = {
  account: "/settings/account",
  ai: "/settings/ai",
  computers: "/settings/computers",
  network: "/settings/network",
  connectors: "/settings/connectors",
  app: "/settings/app/general",
  advanced: "/settings/developer",
} as const;

export const V2_SETTINGS_NAV_ENTRIES: ReadonlyArray<SettingsNavEntry> = [
  { label: "Account", to: V2_SETTINGS_PATHS.account, icon: CircleUserIcon },
  { label: "AI", to: V2_SETTINGS_PATHS.ai, icon: SparklesIcon },
  { label: "Computers", to: V2_SETTINGS_PATHS.computers, icon: MonitorIcon },
  // Network spec 14.12: the account's exits, its own page — not "under the machines".
  { label: "Network", to: V2_SETTINGS_PATHS.network, icon: GlobeIcon },
  { label: "Connectors", to: V2_SETTINGS_PATHS.connectors, icon: BlocksIcon },
  { label: "App", to: V2_SETTINGS_PATHS.app, icon: Settings2Icon },
];

const V2_ADVANCED_ENTRY: SettingsNavEntry = {
  label: "Advanced",
  to: V2_SETTINGS_PATHS.advanced,
  icon: CodeIcon,
};

/** The six unified pages: they carry their own header, no scope line above it. */
export function isV2UnifiedSettingsPath(pathname: string): boolean {
  return V2_SETTINGS_NAV_ENTRIES.some((entry) => entry.to === pathname);
}

const V2_AI_PATHS: ReadonlySet<string> = new Set(["/settings/ai", "/settings/skills"]);
const V2_COMPUTER_PATHS: ReadonlySet<string> = new Set([
  "/settings/computers",
  "/settings/computer",
  "/settings/workspace",
  "/settings/my-computer",
  "/settings/projects",
  "/settings/security",
  "/settings/computer-access",
  "/settings/archived",
]);
const V2_APP_PATHS: ReadonlySet<string> = new Set([
  "/settings/app/general",
  "/settings/general",
  "/settings/keyboard",
  "/settings/app/browser",
  "/settings/browser",
  // Extensions is a tab of App in Work 2.0 (no Dev mode needed).
  "/settings/extensions",
]);
const V2_ADVANCED_PATHS: ReadonlySet<string> = new Set([
  "/settings/developer",
  "/settings/app/labs",
  "/settings/app/connections",
  "/settings/app/phone",
  "/settings/vault",
]);

/** Which of the six pages (or Advanced) a Work 2.0 Settings path belongs to. */
function v2ActiveSettingsNavPath(pathname: string): string {
  const section = /^\/settings\/environment\/[^/]+\/([^/]+)/.exec(pathname)?.[1];
  if (section !== undefined) {
    switch (section) {
      case "providers":
      case "harnesses":
        return V2_SETTINGS_PATHS.ai;
      case "archived":
      case "general":
      case "projects":
        return V2_SETTINGS_PATHS.computers;
      default:
        return V2_SETTINGS_PATHS.advanced;
    }
  }
  if (pathname === V2_SETTINGS_PATHS.account) return V2_SETTINGS_PATHS.account;
  if (pathname === V2_SETTINGS_PATHS.network) return V2_SETTINGS_PATHS.network;
  if (pathname === V2_SETTINGS_PATHS.connectors) return V2_SETTINGS_PATHS.connectors;
  if (V2_AI_PATHS.has(pathname)) return V2_SETTINGS_PATHS.ai;
  if (V2_COMPUTER_PATHS.has(pathname)) return V2_SETTINGS_PATHS.computers;
  if (V2_APP_PATHS.has(pathname)) return V2_SETTINGS_PATHS.app;
  if (V2_ADVANCED_PATHS.has(pathname)) return V2_SETTINGS_PATHS.advanced;
  return pathname;
}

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
export function activeSettingsNavPath(
  pathname: string,
  devMode: boolean,
  unoWorkV2 = false,
): string {
  if (unoWorkV2) return v2ActiveSettingsNavPath(pathname);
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
  // Work 2.0: one flat list of six pages; Dev mode adds Advanced, nothing more.
  // "classic" (the Developer page's own list of raw pages) is unchanged below.
  if (unoWorkV2 && input.mode !== "classic") {
    return [
      {
        kind: "account",
        heading: "",
        entries:
          input.mode === "developer"
            ? [...V2_SETTINGS_NAV_ENTRIES, V2_ADVANCED_ENTRY]
            : V2_SETTINGS_NAV_ENTRIES,
      },
    ];
  }
  const mainGroups: SettingsNavGroup[] = MAIN_NAV.map((group) => ({
    kind: group.kind,
    heading: group.heading,
    entries: group.entries
      .filter((entry) => input.isFlagEnabled(entry.flag))
      .map(({ label, to, icon }) => ({ label, to, icon })),
  }));
  if (input.mode === "simple") return mainGroups;
  const appEntries: SettingsNavEntry[] = [
    ...APP_NAV_ITEMS.filter(
      (item) =>
        input.isFlagEnabled(item.flag) &&
        !(unoWorkV2 && input.isWebApp && isV2WebHiddenAppSection(item.section)),
    ).map((item) => ({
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
