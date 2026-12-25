/**
 * Pure filtering, sorting, grouping and active-state logic for the Uno Work 2.0
 * sidebar (WORK_V2_SIMPLIFICATION.md): Home · Apps · Files, the Bots list, the
 * collapsed Threads drawer, and Settings at the bottom.
 *
 * Kept free of React so all rules are thoroughly unit-tested.
 *
 * @module uno2/sidebar2.logic
 */
import { isAssistantProjectId } from "@t3tools/contracts";

import { effectiveSourceStatus } from "./aiSourcesClient";
import { evaluateHandProtocolCompatibility } from "./handProtocol";
import { isActiveBotTask } from "./fluidBotsApi";
import type { AISource, BotProfile, BotTask, ConnectedComputer } from "./types";

export type Uno2TopEntityId = "home" | "bots" | "apps" | "files";

export interface Uno2TopEntityDescriptor {
  readonly id: Uno2TopEntityId;
  readonly label: string;
  readonly to: "/" | "/bots" | "/apps" | "/files";
  readonly description: string;
}

/**
 * The daily places, top to bottom. Bots are listed by name under them, AI and
 * Computers live in Settings, so neither takes a row of its own.
 */
export const UNO2_TOP_ENTITIES: readonly Uno2TopEntityDescriptor[] = [
  {
    id: "home",
    label: "Home",
    to: "/",
    description: "What needs you, what is in progress, and your resources",
  },
  {
    id: "apps",
    label: "Apps",
    to: "/apps",
    description: "Your apps and sites",
  },
  {
    id: "files",
    label: "Files",
    to: "/files",
    description: "Your files and Uno Drive",
  },
] as const;

/** Bots that lead the list when present: the main coordinator, then the personal assistant. */
export const PINNED_BOT_IDS: readonly string[] = ["cooper", "uno"];

/** The bot `/bots` opens: the last one used, else Cooper, else the first. */
export function resolveDefaultBotId(
  bots: readonly Pick<BotProfile, "id">[],
  lastBotId: string | null,
): string | null {
  if (bots.length === 0) return null;
  if (lastBotId && bots.some((bot) => bot.id === lastBotId)) return lastBotId;
  for (const pinned of PINNED_BOT_IDS) {
    if (bots.some((bot) => bot.id === pinned)) return pinned;
  }
  return bots[0]!.id;
}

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
  /** Optional saved bot id order from workspace UI; unlisted bots follow in default order. */
  readonly botOrder?: readonly string[] | undefined;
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

  const customOrder = input.botOrder && input.botOrder.length > 0 ? input.botOrder : null;
  const customRank = (id: string) => {
    if (!customOrder) return -1;
    const rank = customOrder.indexOf(id);
    return rank === -1 ? customOrder.length : rank;
  };
  // Saved custom order leads when set; otherwise Cooper, Uno, waiting, active, alphabetical.
  const pinRank = (id: string) => {
    const rank = PINNED_BOT_IDS.indexOf(id);
    return rank === -1 ? PINNED_BOT_IDS.length : rank;
  };
  const sorted = items.toSorted((a, b) => {
    if (customOrder) {
      const orderDiff = customRank(a.bot.id) - customRank(b.bot.id);
      if (orderDiff !== 0) return orderDiff;
    }
    const pinDiff = pinRank(a.bot.id) - pinRank(b.bot.id);
    if (pinDiff !== 0) return pinDiff;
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
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (pathname === "/" || under("/computer")) return "home";
  if (under("/bots")) return "bots";
  if (under("/apps") || pathname === "/app" || pathname === "/sites") return "apps";
  if (under("/files") || under("/drive") || under("/office")) return "files";
  return null;
}

/**
 * Whether a route is a manual coding session / workbench thread route (as
 * opposed to one of the primary Uno Work 2.0 places).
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
    "inbox",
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
 * click or when the user opens a manual thread directly. Once a thread opened
 * it, it stays: a click on Bots must not take the list away (22.12). With no
 * bots at all the threads are the only thing there, so they show. Once bots
 * lead the chats, no layout keeps them open by itself.
 */
export function resolveWorkbenchExpanded(input: {
  readonly userChoice: boolean | null;
  readonly pathname: string;
  readonly threadWasOpen?: boolean;
  readonly noBots?: boolean;
  /** The Developer layout keeps the chats in reach. */
  readonly openByLayout?: boolean;
  readonly ledByBots?: boolean;
}): boolean {
  if (input.userChoice !== null) return input.userChoice;
  return (
    input.threadWasOpen === true ||
    input.noBots === true ||
    (input.openByLayout === true && input.ledByBots !== true) ||
    isManualWorkbenchThreadPath(input.pathname)
  );
}

/**
 * What the chats list carries around the threads themselves. The v1 list
 * opens with the assistants (or the old Uno row), then pinned links and
 * files, and ends with Uno AI chats. In Uno Work 2.0 the assistants are the
 * bots above, so the Threads drawer keeps none of it: manual threads only.
 */
export interface ChatListExtras {
  readonly assistants: "team" | "uno-row" | null;
  readonly pinnedItems: boolean;
  readonly unoAiChats: boolean;
}

export function resolveChatListExtras(input: {
  readonly unoWorkV2: boolean;
  readonly assistantChatsInSidebar: boolean;
}): ChatListExtras {
  if (input.unoWorkV2) return { assistants: null, pinnedItems: false, unoAiChats: false };
  return {
    assistants: input.assistantChatsInSidebar ? "team" : "uno-row",
    pinnedItems: true,
    unoAiChats: true,
  };
}

/** Threads (2.0) lists the person's own threads: never a chat in an assistant's folder. */
export function isUno2ThreadsChat(thread: { readonly projectId: string }): boolean {
  return !isAssistantProjectId(thread.projectId);
}
