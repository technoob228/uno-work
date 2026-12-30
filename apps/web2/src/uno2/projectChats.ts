/**
 * Automatic Project Threads ("Project chats") for a bot's workspace:
 * shows live and recent Mac & cloud chats automatically linked to the bot's
 * projects — zero manual thread dragging required.
 *
 * Combines three sources gracefully:
 *   1. `GET /v1/bots/{id}/project-chats` (when supported by the bot service)
 *   2. `board.project_chats` on `AccountSharedBoard` (when sent by `/v1/board`)
 *   3. Connected Mac & cloud threads already live in Uno Work's store matched
 *      against `bot.projects` and `bot.workspace_paths`
 *
 * Older bot services that don't expose `/project-chats` fall back silently with
 * zero error banners or retry loops.
 *
 * @module uno2/projectChats
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useSidebarEnvironmentLabelResolver } from "../components/sidebar/useSidebarMachineIdentities";
import { type EnvironmentState, useStore } from "../store";
import type { Project, SidebarThreadSummary } from "../types";
import { getSharedFluidBotsClient, isFluidBotsAuthRequiredError } from "./fluidBotsClient";
import { useAccountSharedBoard } from "./sharedBoardApi";
import type { BotProfile, BotProjectChat } from "./types";
import { uno2QueryKeys } from "./useUno2Data";

const EMPTY_CHATS: readonly BotProjectChat[] = [];

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^~\/|^\//, "")
    .replace(/\/+$/, "")
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "");
}

function pathBasename(raw: string): string {
  const clean = raw.trim().replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? clean;
}

/** Set of normalized project names/slugs a bot watches. */
export function botProjectTokens(bots: readonly BotProfile[]): ReadonlySet<string> {
  const tokens = new Set<string>();
  for (const bot of bots) {
    for (const slug of bot.projects) {
      const n = normalizeSlug(slug);
      if (n) tokens.add(n);
    }
    for (const [slug, path] of Object.entries(bot.workspace_paths ?? {})) {
      const nSlug = normalizeSlug(slug);
      if (nSlug) tokens.add(nSlug);
      const nBase = normalizeSlug(pathBasename(path));
      if (nBase) tokens.add(nBase);
    }
  }
  return tokens;
}

/** Matches a Uno Work store project against the bot's project tokens. */
export function projectMatchesBotTokens(
  project: Pick<Project, "name" | "cwd">,
  tokens: ReadonlySet<string>,
): boolean {
  if (tokens.size === 0) return false;
  const byName = normalizeSlug(project.name);
  if (byName && tokens.has(byName)) return true;
  const byCwd = normalizeSlug(pathBasename(project.cwd));
  if (byCwd && tokens.has(byCwd)) return true;
  return false;
}

export function inferComputerKind(
  computerName: string,
  explicit?: BotProjectChat["computer_kind"],
): "mac" | "cloud" | "other" {
  if (explicit === "mac" || explicit === "cloud" || explicit === "other") return explicit;
  const lower = computerName.trim().toLowerCase();
  if (/\b(?:mac|macbook|imac|local|studio|air)\b/.test(lower)) return "mac";
  if (/\b(?:cloud|uno-|box-|vps|vm|ninja|ephemeral|spark)\b/.test(lower)) return "cloud";
  return "other";
}

function threadSummaryStatus(summary: SidebarThreadSummary): BotProjectChat["status"] {
  if (summary.hasPendingApprovals || summary.hasPendingUserInput || summary.personCalledAt) {
    return "waiting";
  }
  const sessionStatus = summary.session?.status;
  if (sessionStatus === "running" || sessionStatus === "connecting") return "running";
  if (sessionStatus === "error") return "error";
  if (summary.backgroundWork || summary.childWork?.working) return "running";
  if (summary.settledOverride === "settled") return "done";
  return "idle";
}

function threadSummaryLine(summary: SidebarThreadSummary): string | undefined {
  if (summary.hasPendingApprovals) return "Waiting for approval";
  if (summary.hasPendingUserInput) return "Waiting for your answer";
  if (summary.personCallReason?.trim()) return summary.personCallReason.trim();
  if (summary.branch?.trim()) return `Branch ${summary.branch.trim()}`;
  return undefined;
}

/** Extract live & recent threads from connected Mac & cloud environments matching `bots`. */
export function extractStoreProjectChats(input: {
  readonly bots: readonly BotProfile[];
  readonly environmentStateById: Readonly<Record<string, EnvironmentState>>;
  readonly resolveEnvironmentLabel: (envId: EnvironmentId) => string | null;
}): readonly BotProjectChat[] {
  const tokens = botProjectTokens(input.bots);
  if (tokens.size === 0) return EMPTY_CHATS;
  const out: BotProjectChat[] = [];
  for (const [envId, envState] of Object.entries(input.environmentStateById)) {
    const computerName = input.resolveEnvironmentLabel(envId as EnvironmentId)?.trim() || "Cloud";
    const computerKind = inferComputerKind(computerName);
    for (const threadId of envState.threadIds) {
      const summary = envState.sidebarThreadSummaryById[threadId];
      const shell = envState.threadShellById[threadId];
      if (!summary && !shell) continue;
      const archivedAt = summary?.archivedAt ?? shell?.archivedAt;
      if (archivedAt) continue;
      // Skip internal assistant threads — those belong to the assistant itself, not project chats.
      const assistantRole = summary?.assistantRole ?? shell?.assistantRole;
      if (assistantRole === "chat") continue;
      const projectId = summary?.projectId ?? shell?.projectId;
      const project = projectId ? envState.projectById[projectId] : undefined;
      if (!project || !projectMatchesBotTokens(project, tokens)) continue;
      const title = (summary?.title ?? shell?.title ?? "").trim() || "Untitled chat";
      const updatedAt =
        summary?.updatedAt ??
        shell?.updatedAt ??
        summary?.latestUserMessageAt ??
        summary?.createdAt ??
        shell?.createdAt ??
        "";
      const status: BotProjectChat["status"] = summary
        ? threadSummaryStatus(summary)
        : envState.threadSessionById[threadId]?.status === "running"
          ? "running"
          : "idle";
      const lastSummary = summary ? threadSummaryLine(summary) : undefined;
      out.push({
        thread_id: threadId,
        project: project.name || pathBasename(project.cwd),
        title,
        computer: computerName,
        computer_kind: computerKind,
        environment_id: envId,
        status,
        updated_at: updatedAt,
        ...(lastSummary ? { last_summary: lastSummary } : {}),
      });
    }
  }
  return out;
}

const STATUS_PRIORITY: Readonly<Record<string, number>> = {
  waiting: 0,
  running: 1,
  error: 2,
  idle: 3,
  done: 4,
};

function updatedMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/** Deduplicate and order project chats: waiting/running first, then newest activity. */
export function mergeProjectChats(
  sources: readonly (readonly BotProjectChat[])[],
  projectFilter?: ReadonlySet<string>,
): readonly BotProjectChat[] {
  const byId = new Map<string, BotProjectChat>();
  for (const list of sources) {
    for (const chat of list) {
      if (!chat.thread_id) continue;
      if (projectFilter && projectFilter.size > 0) {
        const token = normalizeSlug(chat.project);
        if (token && !projectFilter.has(token)) continue;
      }
      const existing = byId.get(chat.thread_id);
      if (!existing) {
        byId.set(chat.thread_id, {
          ...chat,
          computer_kind: inferComputerKind(chat.computer, chat.computer_kind),
        });
        continue;
      }
      // Prefer the entry with an environment_id (clickable) or newer timestamp, preserving summary.
      const keepNew = updatedMs(chat.updated_at) > updatedMs(existing.updated_at);
      byId.set(chat.thread_id, {
        ...(keepNew ? existing : chat),
        ...(keepNew ? chat : existing),
        environment_id: existing.environment_id ?? chat.environment_id,
        last_summary: (keepNew ? chat.last_summary : existing.last_summary) ?? existing.last_summary ?? chat.last_summary,
        computer_kind: inferComputerKind(
          (keepNew ? chat.computer : existing.computer) || existing.computer,
          chat.computer_kind ?? existing.computer_kind,
        ),
      });
    }
  }
  return [...byId.values()].toSorted((a, b) => {
    const pa = STATUS_PRIORITY[a.status] ?? 3;
    const pb = STATUS_PRIORITY[b.status] ?? 3;
    if (pa !== pb) return pa - pb;
    return updatedMs(b.updated_at) - updatedMs(a.updated_at) || a.thread_id.localeCompare(b.thread_id);
  });
}

export function useBotProjectChats(input: {
  readonly bots: readonly BotProfile[];
  readonly activeBotId: string | null;
  readonly scope: "bot" | "all";
  readonly enabled?: boolean;
}): { readonly chats: readonly BotProjectChat[]; readonly isLoading: boolean } {
  const enabled = input.enabled ?? true;
  const scopedBots = useMemo(
    () =>
      input.scope === "all"
        ? input.bots
        : input.bots.filter((bot) => bot.id === input.activeBotId),
    [input.activeBotId, input.bots, input.scope],
  );
  const queryBotId = input.scope === "bot" ? input.activeBotId : input.bots[0]?.id ?? null;

  const endpointQuery = useQuery({
    queryKey: [
      ...uno2QueryKeys.botProjectChats(input.scope === "all" ? "__all__" : (queryBotId ?? "")),
      scopedBots.map((b) => b.id).join(","),
    ],
    queryFn: async (): Promise<readonly BotProjectChat[]> => {
      const client = getSharedFluidBotsClient();
      if (typeof client.listProjectChats !== "function") return EMPTY_CHATS;
      const results = await Promise.all(
        scopedBots.map(async (bot) => {
          try {
            return await client.listProjectChats!(bot.id);
          } catch (error) {
            if (isFluidBotsAuthRequiredError(error)) throw error;
            return EMPTY_CHATS;
          }
        }),
      );
      return results.flat();
    },
    enabled: enabled && scopedBots.length > 0,
    staleTime: 15_000,
    retry: false,
  });

  const { board } = useAccountSharedBoard({ enabled: enabled && scopedBots.length > 0 });
  const environmentStateById = useStore((state) => state.environmentStateById);
  const resolveEnvironmentLabel = useSidebarEnvironmentLabelResolver();

  const chats = useMemo(() => {
    const tokens = botProjectTokens(scopedBots);
    const storeChats = extractStoreProjectChats({
      bots: scopedBots,
      environmentStateById,
      resolveEnvironmentLabel,
    });
    const boardChats = Array.isArray(board.project_chats) ? board.project_chats : EMPTY_CHATS;
    return mergeProjectChats(
      [endpointQuery.data ?? EMPTY_CHATS, boardChats, storeChats],
      tokens.size > 0 ? tokens : undefined,
    );
  }, [board.project_chats, endpointQuery.data, environmentStateById, resolveEnvironmentLabel, scopedBots]);

  return { chats, isLoading: endpointQuery.isLoading && chats.length === 0 };
}
