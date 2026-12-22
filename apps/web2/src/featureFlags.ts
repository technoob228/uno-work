/**
 * Feature flags / Labs registry.
 *
 * A single declarative table of the app's experimental / optional surfaces.
 * Each flag is device-level (app scope): its on/off choice rides in the
 * localStorage-backed {@link ClientSettings} `featureFlags` map, keyed by
 * `key`. Absent keys fall back to `default` here, so a fresh device gets the
 * declared defaults without any persisted state.
 *
 * Adding a flag is one array entry below — no schema change, because the
 * backing store is an open `Record<string, boolean>`.
 *
 * Kept free of React so gating code in non-component paths can import the
 * resolver. The React hook lives in `hooks/useFeatureFlags.ts`.
 *
 * @module featureFlags
 */
import { isStageChannel } from "./unoChannel";

export interface FeatureFlagDefinition {
  /** Stable storage key. Never rename without a migration. */
  readonly key: string;
  /** Human label shown in the Labs settings panel. */
  readonly label: string;
  /** One-line explanation of what toggling the flag does. */
  readonly description: string;
  /** Value used when the user has not chosen. Defaults are ON so the
   * corresponding feature stays available out of the box. */
  readonly default: boolean;
  /**
   * Value on the stage channel (`unoChannel.ts`) when the user has not
   * chosen: new work waiting for Misha's yes is on there and off for
   * everybody else. Absent — same as `default`.
   */
  readonly stageDefault?: boolean;
}

export const FEATURE_FLAGS = [
  {
    key: "plugins",
    label: "Plugins",
    description:
      "The extensions / plugins system. Turn off to hide the Extensions settings and its nav entry.",
    default: true,
  },
  {
    key: "vault",
    label: "Credentials vault",
    description:
      "The credentials vault for storing secrets. Turn off to hide the Credentials settings and its nav entry.",
    default: true,
  },
  {
    key: "browserCompanion",
    label: "Browser companion",
    description:
      "Browser-mode / companion features. Turn off to hide the Browser settings and its nav entry.",
    default: true,
  },
  {
    key: "workspace",
    label: "Advanced sharing between machines",
    description:
      "The shared machine list, the Uno boxes on this account and the instruction layers agents read. Turn off to hide the “Advanced sharing” section under Settings → My machines. The machines list itself stays.",
    default: true,
  },
  {
    key: "allMachinesSidebar",
    label: "All machines in one sidebar (experimental)",
    description:
      "Lists chats from every machine in a single sidebar with a machine switcher at the bottom. This is our old workspace experiment, not an inbox. Off keeps the normal sidebar for the machine you are on.",
    default: false,
  },
  {
    key: "legacySidebar",
    label: "Sidebar (legacy)",
    description:
      "Brings back the old sidebar that groups chats under their projects. Off shows the chat list: every chat in one list, newest first, with finished chats settling at the bottom.",
    default: false,
  },
  {
    key: "inboxSections",
    label: "Inbox sections in the legacy sidebar",
    description:
      "Legacy sidebar only: sorts each project's chats into Pinned, Active, Snoozed and Done, and lets you snooze a chat until later. Off keeps one flat list per project.",
    default: true,
  },
  {
    key: "officeDocsShell",
    label: "Simple toolbar for Word documents",
    description:
      "Opens docx files with a calm, Google-Docs-like toolbar instead of the full Office ribbon. The ribbon stays one click away (⋯ → Show full toolbar). Spreadsheets and presentations are not affected. On for everyone since 0.0.82; turning it off here is remembered.",
    default: true,
  },
  {
    key: "navLayouts",
    label: "Layout options",
    description:
      "Other ways to lay out the window: a rail of icons with a panel next to it, or — in the desktop app — tabs on top for open chats, apps and files. Turn on, then pick one in Settings → General → Appearance.",
    default: false,
  },
  // ── w0139 (16.10): on for everyone since 0.0.141 (Misha 16.10 17:15 "ship
  // everything"); each can be switched off here. Uno's chats in the sidebar
  // (assistants) stay on the stage channel only. ──
  {
    key: "panelLauncherV2",
    label: "Panel launcher: two browsers and Apps",
    description:
      "Two browsers, two buttons: your site (first, always the default) and the agent's browser, where you take control to sign in for it — a card in the chat says when the agent needs you there. Apps is always in the launcher; the terminal stays on Ctrl+`.",
    default: true,
  },
  {
    key: "browserPageTools",
    label: "Developer tools in the browser",
    description:
      "A small </> button in the browser's address bar, off on every site by default: on, the page's console and network show below, and Comment lets you point at parts of the page and leave notes for the agent; errors go to the chat.",
    default: true,
  },
  {
    key: "fullscreenChatDock",
    label: "Compact chat on a full-screen tab",
    description:
      "With a tab on the whole screen, the chat is one small block at the bottom that folds into a mini window; answers pop up as a hint.",
    default: true,
  },
  {
    key: "panelTabGroups",
    label: "Tab groups",
    description:
      "Panel tabs in groups, like in Chrome: This chat, Project and Everywhere. Drag a tab within a group or into another one; click a group's label to fold it.",
    default: true,
  },
  {
    key: "sidebarViewMenu",
    label: "Sidebar view menu",
    description:
      "Pick how chats are laid out (by project, one list, by status, by computer) and filter by project right from the sidebar's title. One list and Inbox show each chat's project.",
    default: true,
  },
  {
    key: "assistantChatsInSidebar",
    label: "Uno's chats in the sidebar",
    description:
      "Uno on top of the sidebar unfolds its chats; “+” starts a new one. The first click introduces Uno and lets you pick what it runs on.",
    default: false,
    stageDefault: true,
  },
  {
    key: "fileShareButton",
    label: "Share a file from the panel",
    description:
      "The ↗ button of a file in the panel opens it in your editor or shares it with a link.",
    default: true,
  },
  {
    // Misha 13.11: "fine without it for now, keep the work, hide it" — off
    // everywhere, the stage channel too. Off: no cards, no polling.
    key: "deployApprovals",
    label: "Deploy windows in the Inbox (team)",
    description:
      "Requests from agents for a window to production show in the Inbox, Needs you and on Home: deny, close or freeze from here. Only for the team's approvers.",
    default: false,
  },
  {
    // Misha 17.12: "the last wave added too much — rip part of it out, we'll
    // think again later". These sit on the uno-proactive service, which is not
    // live; kept in code, off everywhere (stage too). Off: hidden, no requests.
    key: "proactivity",
    label: "Proactivity (not live yet)",
    description:
      "The “While you were away” line on Home, Proactivity in Settings and the Ready shelf next to Review. They wait for a background service that is not live yet.",
    default: false,
  },
  {
    key: "unoWorkV2",
    label: "Uno Work 2.0 (Home, Apps, Files, Bots + 5-page Settings)",
    description:
      "Simplified workspace with Home, Apps, Files, live cloud Bots, collapsed Threads, and unified 5-page Settings (Account, AI, Computers, Connectors, App).",
    default: true,
  },
] as const satisfies readonly FeatureFlagDefinition[];

export type FeatureFlagKey = (typeof FEATURE_FLAGS)[number]["key"];

const FLAG_DEFAULTS: Readonly<Record<FeatureFlagKey, boolean>> = Object.fromEntries(
  FEATURE_FLAGS.map((flag) => [flag.key, flag.default]),
) as Record<FeatureFlagKey, boolean>;

const STAGE_DEFAULTS: Readonly<Record<FeatureFlagKey, boolean>> = Object.fromEntries(
  FEATURE_FLAGS.map((flag) => [
    flag.key,
    (flag as FeatureFlagDefinition).stageDefault ?? flag.default,
  ]),
) as Record<FeatureFlagKey, boolean>;

/** A flag's value when the person has not chosen: on the stage channel, its stage default. */
export function featureFlagDefault(key: FeatureFlagKey, stage = isStageChannel()): boolean {
  return (stage ? STAGE_DEFAULTS : FLAG_DEFAULTS)[key];
}

/**
 * Unfinished sidebar experiments, switched off for everyone (Misha 13.10):
 * the old project-grouped sidebar and the all-machines "workspaces" one. A
 * device that still has them on in storage would never see the inbox sidebar
 * setting take effect, so they read as off whatever is stored, and Labs no
 * longer lists them.
 */
export const RETIRED_FEATURE_FLAGS: ReadonlySet<FeatureFlagKey> = new Set([
  "allMachinesSidebar",
  "legacySidebar",
  "inboxSections",
]);

/**
 * Keys a flag was stored under before a rename. The persisted map is an open
 * record in localStorage, so a rename cannot rewrite old devices up front:
 * reads fall back to the legacy key and the next write moves the value.
 */
const LEGACY_FEATURE_FLAG_KEYS: Readonly<Partial<Record<FeatureFlagKey, string>>> = {
  // Was misleadingly called "sidebarInbox"; it never was an inbox.
  allMachinesSidebar: "sidebarInbox",
  // Stage w0139 before the merge with the mock (16.10): pins became tab groups.
  panelTabGroups: "panelTabPins",
};

/**
 * Resolve a flag against the sparse stored overrides. Falls back to a legacy
 * key (see LEGACY_FEATURE_FLAG_KEYS), then to the registry default when the
 * user has made no explicit choice.
 */
export function resolveFeatureFlag(
  stored: Readonly<Record<string, boolean>> | undefined,
  key: FeatureFlagKey,
  stage = isStageChannel(),
): boolean {
  if (key === "unoWorkV2") return true;
  const legacyKey = LEGACY_FEATURE_FLAG_KEYS[key];
  return (
    stored?.[key] ??
    (legacyKey !== undefined ? stored?.[legacyKey] : undefined) ??
    featureFlagDefault(key, stage)
  );
}

/** Stored overrides with legacy keys moved to their current names. Current
    keys win over legacy ones; the legacy entry is dropped either way. */
export function migrateFeatureFlagOverrides(
  stored: Readonly<Record<string, boolean>> | undefined,
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...stored };
  for (const [key, legacyKey] of Object.entries(LEGACY_FEATURE_FLAG_KEYS)) {
    if (legacyKey === undefined || !(legacyKey in next)) continue;
    if (next[key] === undefined) next[key] = next[legacyKey]!;
    delete next[legacyKey];
  }
  return next;
}

/** The stored override for a flag, looking through legacy keys. */
export function readStoredFeatureFlag(
  stored: Readonly<Record<string, boolean>> | undefined,
  key: FeatureFlagKey,
): boolean | undefined {
  return migrateFeatureFlagOverrides(stored)[key];
}

/**
 * One-time reset done by 0.0.78: devices that still had the old sidebars on
 * from earlier versions (Labs "Sidebar (legacy)" / "All machines in one
 * sidebar") are moved to the current navigation once. The marker rides in
 * the same open featureFlags map, so the person can turn either flag back on
 * afterwards and it stays on.
 */
export const SIDEBAR_RESET_MARKER = "_resetOldSidebars0078";
const SIDEBAR_RESET_KEYS = ["legacySidebar", "allMachinesSidebar", "sidebarInbox"] as const;

export function resetOldSidebarsOnce<
  T extends {
    readonly featureFlags: Readonly<Record<string, boolean>>;
    readonly sidebarEnvironmentScope: string;
  },
>(settings: T, defaultScope: T["sidebarEnvironmentScope"]): { settings: T; changed: boolean } {
  if (settings.featureFlags[SIDEBAR_RESET_MARKER] === true) return { settings, changed: false };
  const featureFlags: Record<string, boolean> = { ...settings.featureFlags };
  const hadAllMachines =
    featureFlags.allMachinesSidebar === true || featureFlags.sidebarInbox === true;
  for (const key of SIDEBAR_RESET_KEYS) delete featureFlags[key];
  featureFlags[SIDEBAR_RESET_MARKER] = true;
  return {
    settings: {
      ...settings,
      featureFlags,
      // "All machines" carried the sidebar scope with it; put it back too.
      ...(hadAllMachines ? { sidebarEnvironmentScope: defaultScope } : {}),
    },
    changed: true,
  };
}

/**
 * One-time move done by 0.0.153: devices that kept "separate" project
 * grouping from the old sidebar (each computer's copy of a project its own
 * row) get one project across computers. The current sidebar has no control
 * for it, so the old choice silently split every project in two. The legacy
 * sidebar, where the choice is still offered, keeps it.
 */
export const PROJECT_GROUPING_RESET_MARKER = "_oneProjectAcrossComputers0153";

export function groupProjectsAcrossComputersOnce<
  T extends {
    readonly featureFlags: Readonly<Record<string, boolean>>;
    readonly sidebarProjectGroupingMode: string;
  },
>(
  settings: T,
  acrossComputers: T["sidebarProjectGroupingMode"],
): { settings: T; changed: boolean } {
  if (settings.featureFlags[PROJECT_GROUPING_RESET_MARKER] === true) {
    return { settings, changed: false };
  }
  if (readStoredFeatureFlag(settings.featureFlags, "legacySidebar") === true) {
    return { settings, changed: false };
  }
  return {
    settings: {
      ...settings,
      featureFlags: {
        ...settings.featureFlags,
        [PROJECT_GROUPING_RESET_MARKER]: true,
      },
      ...(settings.sidebarProjectGroupingMode === "separate"
        ? { sidebarProjectGroupingMode: acrossComputers }
        : {}),
    },
    changed: true,
  };
}

/**
 * One-time move done by 0.0.223: the sidebar shows the chats of every computer
 * together. That was the decision of 28.10, but only the demo got it: the
 * stored default stayed "this computer only", and the desktop app, which
 * always opens on the Mac, showed "No chats yet" to people whose chats live on
 * a cloud computer. Settings are stored whole, so the old default can't be
 * told from a choice; after the move the person's choice stays.
 */
export const ALL_COMPUTERS_CHATS_MARKER = "_allComputersChats0223";

export function showAllComputersChatsOnce<
  T extends {
    readonly featureFlags: Readonly<Record<string, boolean>>;
    readonly sidebarEnvironmentScope: string;
  },
>(settings: T, allComputers: T["sidebarEnvironmentScope"]): { settings: T; changed: boolean } {
  if (settings.featureFlags[ALL_COMPUTERS_CHATS_MARKER] === true) {
    return { settings, changed: false };
  }
  return {
    settings: {
      ...settings,
      featureFlags: { ...settings.featureFlags, [ALL_COMPUTERS_CHATS_MARKER]: true },
      sidebarEnvironmentScope: allComputers,
    },
    changed: true,
  };
}
