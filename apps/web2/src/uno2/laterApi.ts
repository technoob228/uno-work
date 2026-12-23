/**
 * Reads and writes the bots' Later lists (`laterList.logic.ts`) through the
 * bot service's cloud docs. Every write starts from the doc as it is now, one
 * write at a time per bot, so two quick changes never undo each other.
 *
 * @module uno2/laterApi
 */
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { getSharedFluidBotsClient } from "./fluidBotsClient";
import {
  addLater,
  LATER_DOC_ID,
  LATER_DOC_TITLE,
  type LaterItem,
  MAX_DOC_BYTES,
  parseLater,
  serializeLater,
  wishesWithoutTask,
} from "./laterList.logic";
import type { BotMessage, BotProfile } from "./types";
import { uno2QueryKeys } from "./useUno2Data";
import { ownStorage } from "./ownStorage";

const LATER_ALL = ["uno2", "bots", "all-later"] as const;

/**
 * The doc's text, or null when the bot has none yet. Asked through the doc
 * list: "no such doc" and "the service didn't answer" must never look alike,
 * or a hiccup would start a new list over the old one.
 */
async function readLaterDoc(botId: string): Promise<string | null> {
  const client = getSharedFluidBotsClient();
  const docs = await client.listDocs(botId);
  if (!docs.some((doc) => doc.id === LATER_DOC_ID)) return null;
  return (await client.getDoc(botId, LATER_DOC_ID)).content;
}

const writes = new Map<string, Promise<unknown>>();

export async function updateLater(
  botId: string,
  change: (items: readonly LaterItem[]) => readonly LaterItem[],
): Promise<readonly LaterItem[]> {
  const run = async () => {
    const client = getSharedFluidBotsClient();
    const previous = await readLaterDoc(botId);
    const before = parseLater(previous ?? "");
    const after = change(before);
    if (after === before) return before;
    const content = serializeLater(after, { previous: previous ?? "", now: Date.now() });
    if (new TextEncoder().encode(content).length > MAX_DOC_BYTES) {
      throw new Error("The Later list is full. Finish or remove something first.");
    }
    if (previous === null) {
      await client.createDoc(botId, {
        id: LATER_DOC_ID,
        title: LATER_DOC_TITLE,
        kind: "markdown",
        content,
        updated_by: "user",
      });
    } else {
      await client.updateDoc(botId, LATER_DOC_ID, { content, updated_by: "user" });
    }
    return parseLater(content);
  };
  const next = (writes.get(botId) ?? Promise.resolve()).then(run, run);
  writes.set(
    botId,
    next.catch(() => undefined),
  );
  return next;
}

export type LaterByBot = Readonly<Record<string, readonly LaterItem[]>>;

/** Later lists of all bots. `failed`: some list couldn't be read, so the view isn't complete. */
export function useLater(bots: readonly BotProfile[]) {
  const ids = bots.map((bot) => bot.id);
  return useQuery({
    queryKey: [...LATER_ALL, ids.join(",")],
    queryFn: async (): Promise<{ readonly byBot: LaterByBot; readonly failed: boolean }> => {
      let failed = false;
      const pairs = await Promise.all(
        ids.map(async (botId) => {
          try {
            return [botId, parseLater((await readLaterDoc(botId)) ?? "")] as const;
          } catch {
            failed = true;
            return [botId, []] as const;
          }
        }),
      );
      return { byBot: Object.fromEntries(pairs), failed };
    },
    enabled: ids.length > 0,
    staleTime: 20_000,
    refetchInterval: 60_000,
  });
}

async function refreshLater(queryClient: QueryClient, botId: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: LATER_ALL }),
    queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) }),
    queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDoc(botId, LATER_DOC_ID) }),
  ]);
}

export function useLaterActions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["uno2", "later"],
    mutationFn: (vars: {
      readonly botId: string;
      readonly change: (items: readonly LaterItem[]) => readonly LaterItem[];
    }) => updateLater(vars.botId, vars.change),
    onSettled: (_data, _error, vars) => refreshLater(queryClient, vars.botId),
  });
}

export const LATER_SINCE_STORAGE_KEY = "uno-work:later:since";

/** When this device began to fill Later: the first start of a version that does. */
export function laterCaptureSince(now: number): number {
  try {
    const saved = Number(ownStorage()?.getItem(LATER_SINCE_STORAGE_KEY));
    if (Number.isFinite(saved) && saved > 0) return saved;
    ownStorage()?.setItem(LATER_SINCE_STORAGE_KEY, String(now));
  } catch {
    // Storage is off: this start of the app is the beginning.
  }
  return now;
}

/** Read once per start, before any conversation is on screen. */
const captureSince = laterCaptureSince(Date.now());

/**
 * Keeps what was said to this bot and turned into no task: puts it on Later
 * while the conversation is on screen. A failed write is tried again with the
 * next update of the conversation.
 */
export function useCaptureLater(botId: string | null, messages: readonly BotMessage[] | undefined) {
  const queryClient = useQueryClient();
  const saved = useRef(new Set<string>());
  useEffect(() => {
    if (!botId || !messages) return;
    const wishes = wishesWithoutTask(messages, { now: Date.now(), since: captureSince }).filter(
      (item) => !saved.current.has(`${botId}:${item.id}`),
    );
    if (wishes.length === 0) return;
    for (const item of wishes) saved.current.add(`${botId}:${item.id}`);
    updateLater(botId, (items) => addLater(items, wishes)).then(
      () => refreshLater(queryClient, botId),
      () => {
        for (const item of wishes) saved.current.delete(`${botId}:${item.id}`);
      },
    );
  }, [botId, messages, queryClient]);
}
