/**
 * Pure filtering, sorting, grouping and active-state logic for the Uno Work 2.0
 * top-level sidebar (4 entities: Bots, Apps, AI Sources, Computers + collapsed
 * Sessions / Workbench drawer).
 *
 * Kept free of React so all rules are thoroughly unit-tested.
 *
 * @module uno2/sidebar2.logic
 */
import { effectiveSourceStatus } from "./aiSourcesClient";
import { evaluateHandProtocolCompatibility } from "./handProtocol";
import { isActiveBotTask } from "./fluidBotsClient";
import type { AISource, BotProfile, BotTask, ConnectedComputer } from "./types";

export type Uno2TopEntityId = "bots" | "apps" | "ai-sources" | "computers";

export interface Uno2TopEntityDescriptor {
  readonly id: Uno2TopEntityId;
  readonly label: string;
  readonly to: "/bots" | "/apps" | "/ai-sources" | "/computers";
  readonly description: string;
}

export const UNO2_TOP_ENTITIES: readonly Uno2TopEntityDescriptor[] = [
  {
    id: "bots",
    label: "Bots",
    to: "/bots",
    description: "Assistants that live in the cloud, with background tasks and memory",
  },
  {
    id: "apps",
    label: "Apps",
    to: "/apps",
    description: "Software that spans your Mac, cloud functions and render workers",
  },
  {
    id: "ai-sources",
    label: "AI",
    to: "/ai-sources",
    description: "Your AI accounts, shared by every bot and computer",
  },
  {
    id: "computers",
    label: "Computers",
    to: "/computers",
    description: "Your Mac, outside servers and cloud computers in one list",
  },
] as const;

export interface SidebarBotItem {
  readonly bot: BotProfile;
  readonly activeTaskCount: number;
  readonly waitingUserCount: number;
  readonly runningCount: number;
}

export interface BotsSidebarSummary {
  readonly items: readonly SidebarBotItem[];
  readonly totalActiveTasks: number;
  readonly totalWaitingUser: number;
}

export function buildSidebarBotsSummary(input: {
  readonly bots: readonly BotProfile[];
  readonly tasksByBotId: Readonly<Partial<Record<string, readonly BotTask[]>>>;
  readonly query?: string | undefined;
}): BotsSidebarSummary {
  const needle = input.query?.trim().toLowerCase() ?? "";

  const filtered = needle
    ? input.bots.filter(
        (bot) =>
          bot.name.toLowerCase().includes(needle) ||
          bot.role.toLowerCase().includes(needle) ||
          bot.projects.some((project) => project.toLowerCase().includes(needle)),
      )
    : [...input.bots];

  const items: SidebarBotItem[] = filtered.map((bot) => {
    const tasks = input.tasksByBotId[bot.id] ?? [];
    const active = tasks.filter(isActiveBotTask);
    const waitingUserCount = active.filter((task) => task.status === "waiting_user").length;
    const runningCount = active.filter((task) => task.status === "running").length;
    return {
      bot,
      activeTaskCount: active.length,
      waitingUserCount,
      runningCount,
    };
  });

  // Jarvis (primary coordinator) always leads, then bots waiting for user,
  // then bots with active tasks, then alphabetical by name.
  const sorted = items.toSorted((a, b) => {
    const aJarvis = a.bot.id === "jarvis" ? 0 : 1;
    const bJarvis = b.bot.id === "jarvis" ? 0 : 1;
    if (aJarvis !== bJarvis) return aJarvis - bJarvis;
    if (a.waitingUserCount !== b.waitingUserCount) return b.waitingUserCount - a.waitingUserCount;
    if (a.activeTaskCount !== b.activeTaskCount) return b.activeTaskCount - a.activeTaskCount;
    return a.bot.name.localeCompare(b.bot.name, "ru");
  });

  return {
    items: sorted,
    totalActiveTasks: sorted.reduce((sum, item) => sum + item.activeTaskCount, 0),
    totalWaitingUser: sorted.reduce((sum, item) => sum + item.waitingUserCount, 0),
  };
}

export interface AISourcesSidebarSummary {
  readonly total: number;
  readonly ready: number;
  readonly cooldown: number;
  readonly authRequired: number;
  readonly disabled: number;
  readonly label: string;
}

export function summarizeAISourcesForSidebar(
  sources: readonly AISource[],
  nowMs: number = Date.now(),
): AISourcesSidebarSummary {
  let ready = 0;
  let cooldown = 0;
  let authRequired = 0;
  let disabled = 0;

  for (const source of sources) {
    const st = effectiveSourceStatus(source, nowMs);
    if (st === "ready") ready += 1;
    else if (st === "cooldown") cooldown += 1;
    else if (st === "auth_required") authRequired += 1;
    else disabled += 1;
  }

  const label =
    sources.length === 0
      ? "Not set up"
      : cooldown > 0
        ? `${ready} ready, ${cooldown} cooling down`
        : `${ready} ready`;

  return {
    total: sources.length,
    ready,
    cooldown,
    authRequired,
    disabled,
    label,
  };
}

export interface ComputersSidebarSummary {
  readonly total: number;
  readonly online: number;
  readonly idle: number;
  readonly offline: number;
  readonly incompatibleCount: number;
  readonly ordered: readonly ConnectedComputer[];
}

const COMPUTER_STATUS_RANK = {
  online: 0,
  idle: 1,
  offline: 2,
} as const;

export function summarizeComputersForSidebar(
  computers: readonly ConnectedComputer[],
): ComputersSidebarSummary {
  let online = 0;
  let idle = 0;
  let offline = 0;
  let incompatibleCount = 0;

  for (const comp of computers) {
    if (comp.status === "online") online += 1;
    else if (comp.status === "idle") idle += 1;
    else offline += 1;

    const compat = evaluateHandProtocolCompatibility({
      handProtocol: comp.protocol,
      serverVersion: comp.serverVersion,
      cloudBotMode: true,
    });
    if (!compat.compatible) incompatibleCount += 1;
  }

  const ordered = computers.toSorted((a, b) => {
    const rankDiff = COMPUTER_STATUS_RANK[a.status] - COMPUTER_STATUS_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, "ru");
  });

  return {
    total: computers.length,
    online,
    idle,
    offline,
    incompatibleCount,
    ordered,
  };
}

export function activeUno2EntityForPath(pathname: string): Uno2TopEntityId | null {
  if (pathname === "/bots" || pathname.startsWith("/bots/")) return "bots";
  if (
    pathname === "/apps" ||
    pathname.startsWith("/apps/") ||
    pathname === "/app" ||
    pathname === "/sites"
  ) {
    return "apps";
  }
  if (pathname === "/ai-sources" || pathname.startsWith("/ai-sources/")) return "ai-sources";
  if (pathname === "/computers" || pathname.startsWith("/computers/") || pathname === "/computer") {
    return "computers";
  }
  return null;
}

/**
 * Whether a route is a manual coding session / workbench thread route (as
 * opposed to one of the 4 primary Uno Work 2.0 surfaces).
 */
export function isManualWorkbenchThreadPath(pathname: string): boolean {
  if (pathname.startsWith("/draft/")) return true;
  if (pathname.startsWith("/shared/")) return true;
  // `/<environmentId>/<threadId>` has exactly two non-empty segments where
  // the first is not a reserved top-level route.
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length !== 2) return false;
  const first = segments[0]!;
  const reserved = new Set([
    "bots",
    "apps",
    "ai-sources",
    "computers",
    "settings",
    "assistant",
    "assistants",
    "computer",
    "files",
    "drive",
    "sites",
    "automations",
    "pull-requests",
    "my-uno",
    "office",
    "setup",
    "ai",
    "new",
  ]);
  return !reserved.has(first);
}

/**
 * Secondary "Threads" section is collapsed by default so the user
 * never faces "which thread do I write into?", and expands either by explicit
 * click or when the user opens a manual thread directly.
 */
export function resolveWorkbenchExpanded(input: {
  readonly userChoice: boolean | null;
  readonly pathname: string;
}): boolean {
  if (input.userChoice !== null) return input.userChoice;
  return isManualWorkbenchThreadPath(input.pathname);
}
