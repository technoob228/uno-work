/**
 * Always-on Deliverables / Results shelf synthesis & one-click right-panel opening.
 *
 * Unlike `useDeliverablesShelf` (which waited behind `proactivity: false` for the
 * standalone `uno-proactive` service), this module builds the Results shelf directly
 * from the bot docs, task deliverables, task reports and task artifacts already
 * loaded in Uno Work — zero 404 network spam, instant one-click preview in the right
 * panel, and reactive local "Seen / Mark as new" persistence.
 *
 * When `proactivity` is enabled, live `/v1/deliverables` items merge cleanly on top.
 *
 * @module uno2/useBotDeliverables
 */
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { makeAppFile, useOptionalPreviewPane } from "../components/preview/PreviewPaneContext";
import { useOpenArtifact } from "../components/uno2/tasks/useOpenArtifact";
import { useOpenBotDoc } from "../components/uno2/tasks/useOpenBotDoc";
import { absoluteUrl, openExternal } from "../components/uno2/usePanelOpener";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { readLocalReviewedMap, writeLocalReviewedItem } from "./proactive/proactiveClient";
import {
  type DeliverableItem,
  type DeliverableKind,
  inferDeliverableKindFromUrl,
  isTraceOrLogUrl,
} from "./proactive/proactiveContract";
import { useDeliverablesShelf, useMarkDeliverableReviewed } from "./proactive/useProactive";
import { taskTitle } from "./taskApp.logic";
import { hasReport, reportTitle } from "./taskWork.logic";
import type { BotDocSummary, BotProfile, BotTask, TaskDeliverable } from "./types";
import { type BotDocsGroup, useAllBotDocs } from "./useUno2Data";

// Reactive local revision counter so toggling Seen updates every shelf view in 1 frame.
let reviewedRevision = 0;
const reviewedListeners = new Set<() => void>();

function subscribeReviewed(listener: () => void): () => void {
  reviewedListeners.add(listener);
  return () => reviewedListeners.delete(listener);
}

function getReviewedRevision(): number {
  return reviewedRevision;
}

export function toggleLocalDeliverableReviewed(id: string, reviewed: boolean): void {
  writeLocalReviewedItem(id, reviewed, new Date().toISOString());
  reviewedRevision += 1;
  for (const listener of reviewedListeners) listener();
}

function docKindToDeliverable(kind: BotDocSummary["kind"]): DeliverableKind {
  if (kind === "code") return "code";
  if (kind === "html") return "site";
  return "doc";
}

function taskDeliverableKind(kind: TaskDeliverable["kind"], url?: string): DeliverableKind {
  switch (kind) {
    case "pr":
      return "code";
    case "site":
      return "site";
    case "image":
      return "media";
    case "report":
      return "report";
    case "file":
      return url ? inferDeliverableKindFromUrl(url) : "doc";
  }
}

/** Pure synthesis of Deliverables from docs + tasks + optional live items, newest first. */
export function collectBotDeliverables(input: {
  readonly bots: readonly BotProfile[];
  readonly docsByBot: readonly BotDocsGroup[];
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly reviewedMap: Readonly<Record<string, string>>;
  readonly liveItems?: readonly DeliverableItem[] | undefined;
  readonly botId?: string | null | undefined;
}): readonly DeliverableItem[] {
  const targetBots = input.botId
    ? input.bots.filter((bot) => bot.id === input.botId)
    : input.bots;
  const targetIds = new Set(targetBots.map((bot) => bot.id));
  const botById = new Map(input.bots.map((bot) => [bot.id, bot] as const));
  const byKey = new Map<string, DeliverableItem>();

  const put = (dedupKey: string, item: DeliverableItem) => {
    if (!targetIds.has(item.bot_id)) return;
    if (!byKey.has(dedupKey)) byKey.set(dedupKey, item);
  };

  // 1. Live proactive service items first when present.
  for (const item of input.liveItems ?? []) {
    const key = item.doc_id
      ? `doc:${item.bot_id}:${item.doc_id}`
      : item.url
        ? `url:${item.bot_id}:${item.url}`
        : `id:${item.id}`;
    const localReviewed = input.reviewedMap[item.id];
    put(key, {
      ...item,
      reviewed: item.reviewed || localReviewed !== undefined,
      ...(item.reviewed_at || localReviewed ? { reviewed_at: item.reviewed_at ?? localReviewed } : {}),
    });
  }

  // 2. Collaborative cloud BotDocs across bots.
  for (const group of input.docsByBot) {
    if (!targetIds.has(group.bot.id)) continue;
    for (const doc of group.docs) {
      // Skip internal Later-list storage docs.
      if (doc.id.startsWith("uno2_later_") || doc.id.startsWith("later_")) continue;
      const id = `doc:${group.bot.id}:${doc.id}`;
      const reviewedAt = input.reviewedMap[id];
      put(id, {
        id,
        kind: docKindToDeliverable(doc.kind),
        bot_id: group.bot.id,
        bot_name: group.bot.name,
        bot_emoji: group.bot.emoji,
        title: doc.title,
        summary: doc.excerpt || `${doc.kind} · v${doc.version}`,
        doc_id: doc.id,
        source: "bot_doc",
        created_at: doc.updated_at,
        updated_at: doc.updated_at,
        reviewed: reviewedAt !== undefined,
        ...(reviewedAt ? { reviewed_at: reviewedAt } : {}),
      });
    }
  }

  // 3. Task deliverables, task reports, and artifact URLs from finished tasks.
  for (const bot of targetBots) {
    const tasks = input.tasksByBot?.[bot.id] ?? [];
    for (const task of tasks) {
      if (task.status !== "done" || task.silent) continue;
      const createdAt = task.updated_at || task.created_at;
      const botMeta = botById.get(task.bot_id) ?? bot;

      // Explicit structured deliverables (`task.deliverables`)
      for (const deliv of task.deliverables ?? []) {
        if (deliv.url && isTraceOrLogUrl(deliv.url)) continue;
        const id = `deliv:${bot.id}:${task.id}:${deliv.id}`;
        const reviewedAt = input.reviewedMap[id];
        const dedup = deliv.doc_id
          ? `doc:${bot.id}:${deliv.doc_id}`
          : deliv.url
            ? `url:${bot.id}:${deliv.url}`
            : id;
        put(dedup, {
          id,
          kind: taskDeliverableKind(deliv.kind, deliv.url),
          bot_id: botMeta.id,
          bot_name: botMeta.name,
          bot_emoji: botMeta.emoji,
          title: deliv.title || taskTitle(task),
          summary: task.headline || task.summary || "",
          ...(deliv.doc_id ? { doc_id: deliv.doc_id } : {}),
          ...(deliv.url ? { url: deliv.url } : {}),
          ...(task.project ? { project: task.project } : {}),
          source: deliv.doc_id ? "bot_doc" : "task_artifact",
          task_id: task.id,
          created_at: deliv.created_at || createdAt,
          updated_at: deliv.created_at || createdAt,
          reviewed: reviewedAt !== undefined,
          ...(reviewedAt ? { reviewed_at: reviewedAt } : {}),
        });
      }

      // Structured task report (`task.report`)
      if (hasReport(task)) {
        const rep = task.report!;
        const id = `report:${bot.id}:${task.id}`;
        const reviewedAt = input.reviewedMap[id];
        const dedup = rep.doc_id
          ? `doc:${bot.id}:${rep.doc_id}`
          : rep.url
            ? `url:${bot.id}:${rep.url}`
            : id;
        put(dedup, {
          id,
          kind: "report",
          bot_id: botMeta.id,
          bot_name: botMeta.name,
          bot_emoji: botMeta.emoji,
          title: reportTitle(task),
          summary: task.headline || task.summary || "",
          ...(rep.doc_id ? { doc_id: rep.doc_id } : {}),
          ...(rep.url ? { url: rep.url } : {}),
          ...(task.project ? { project: task.project } : {}),
          source: "report_card",
          task_id: task.id,
          created_at: rep.updated_at || createdAt,
          updated_at: rep.updated_at || createdAt,
          reviewed: reviewedAt !== undefined,
          ...(reviewedAt ? { reviewed_at: reviewedAt } : {}),
        });
      }

      // Legacy `artifact_urls`
      const urls = (task.artifact_urls ?? []).filter((url) => url && !isTraceOrLogUrl(url));
      urls.forEach((url, idx) => {
        const id = `task_art:${bot.id}:${task.id}:${idx}`;
        const reviewedAt = input.reviewedMap[id];
        const kind = inferDeliverableKindFromUrl(url);
        put(`url:${bot.id}:${url}`, {
          id,
          kind,
          bot_id: botMeta.id,
          bot_name: botMeta.name,
          bot_emoji: botMeta.emoji,
          title: taskTitle(task),
          summary: task.headline || task.result || task.summary || url,
          url,
          ...(task.project ? { project: task.project } : {}),
          source: kind === "media" ? "media_recording" : "task_artifact",
          task_id: task.id,
          created_at: createdAt,
          updated_at: createdAt,
          reviewed: reviewedAt !== undefined,
          ...(reviewedAt ? { reviewed_at: reviewedAt } : {}),
        });
      });
    }
  }

  return [...byKey.values()].toSorted((a, b) => {
    const ta = Date.parse(a.updated_at || a.created_at) || 0;
    const tb = Date.parse(b.updated_at || b.created_at) || 0;
    if (tb !== ta) return tb - ta;
    return b.id.localeCompare(a.id);
  });
}

export function useBotDeliverables(input: {
  readonly bots: readonly BotProfile[];
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly botId?: string | null | undefined;
  readonly enabled?: boolean;
}) {
  const enabled = input.enabled ?? true;
  const proactivity = useFeatureFlag("proactivity");
  const docsQuery = useAllBotDocs(enabled ? input.bots : []);
  const liveShelf = useDeliverablesShelf(
    input.botId ? { bot_id: input.botId } : {},
    { enabled: enabled && proactivity },
  );
  const markRemote = useMarkDeliverableReviewed();
  const rev = useSyncExternalStore(subscribeReviewed, getReviewedRevision, getReviewedRevision);

  const items = useMemo(() => {
    void rev;
    return collectBotDeliverables({
      bots: input.bots,
      docsByBot: docsQuery.data ?? [],
      tasksByBot: input.tasksByBot,
      reviewedMap: readLocalReviewedMap(),
      liveItems: proactivity ? liveShelf.data?.items : undefined,
      botId: input.botId,
    });
  }, [docsQuery.data, input.botId, input.bots, input.tasksByBot, liveShelf.data?.items, proactivity, rev]);

  const unreviewedCount = useMemo(
    () => items.reduce((sum, item) => sum + (item.reviewed ? 0 : 1), 0),
    [items],
  );

  const toggleReviewed = useCallback(
    async (item: DeliverableItem) => {
      const next = !item.reviewed;
      toggleLocalDeliverableReviewed(item.id, next);
      if (proactivity) {
        await markRemote.mutateAsync({ id: item.id, reviewed: next }).catch(() => undefined);
      }
    },
    [markRemote, proactivity],
  );

  return {
    items,
    unreviewedCount,
    isLoading: docsQuery.isLoading && items.length === 0,
    toggleReviewed,
  };
}

/**
 * One-click preview of any deliverable in the right panel:
 * BotDocs open natively editable right beside the chat without navigation jumps;
 * task reports open in a dedicated Report tab; sites/media/files open in the panel;
 * fallback returns `false` so the caller can show the inline reader.
 */
export function useOpenDeliverable(input?: {
  readonly currentBotId?: string | null | undefined;
  readonly onCloseOverlay?: (() => void) | undefined;
}): (item: DeliverableItem) => boolean {
  const navigate = useNavigate();
  const pane = useOptionalPreviewPane();
  const openDoc = useOpenBotDoc();
  const openArtifact = useOpenArtifact();

  return useCallback(
    (item: DeliverableItem): boolean => {
      if (!item.reviewed) toggleLocalDeliverableReviewed(item.id, true);
      if (item.doc_id) {
        if (openDoc && (!input?.currentBotId || input.currentBotId === item.bot_id)) {
          void openDoc(item.bot_id, item.doc_id, "person");
          input?.onCloseOverlay?.();
          return true;
        }
        input?.onCloseOverlay?.();
        void navigate({
          to: "/bots/$botId",
          params: { botId: item.bot_id },
          search: { doc: item.doc_id },
        });
        return true;
      }
      if (item.task_id && item.source === "report_card" && openArtifact) {
        openArtifact(
          { id: item.task_id, bot_id: item.bot_id },
          { title: item.title, target: { type: "report" } },
        );
        input?.onCloseOverlay?.();
        return true;
      }
      if (item.url) {
        if (item.task_id && openArtifact && item.url.startsWith("/v1/")) {
          openArtifact(
            { id: item.task_id, bot_id: item.bot_id },
            {
              title: item.title,
              target: { type: "file", url: item.url, fileName: item.title },
            },
          );
          input?.onCloseOverlay?.();
          return true;
        }
        if (pane && !item.url.startsWith("/v1/")) {
          pane.openAppTab(makeAppFile({ url: absoluteUrl(item.url), name: item.title }));
          input?.onCloseOverlay?.();
          return true;
        }
        if (/^https?:\/\//i.test(item.url)) {
          openExternal(item.url);
          return true;
        }
      }
      return false;
    },
    [input, navigate, openArtifact, openDoc, pane],
  );
}
