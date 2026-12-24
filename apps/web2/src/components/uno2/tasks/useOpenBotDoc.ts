/**
 * Opens a bot's doc as a tab of that bot's panel: at once from what is already
 * loaded, with the newest version following in the background.
 *
 * @module components/uno2/tasks/useOpenBotDoc
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import {
  receiveExternalDocumentContent,
  useDocumentBufferStore,
} from "../../../documentBuffer/documentBufferStore";
import { botDocId } from "../../../documentBuffer/draftJournal";
import { botErrorText } from "../../../uno2/botErrorText";
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import type { BotDoc, BotDocSummary } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import {
  makeBotDocFile,
  type PanelOpenSource,
  type PreviewFile,
  useOptionalPreviewPaneActions,
} from "../../preview/PreviewPaneContext";
import { toastManager } from "../../ui/toast";
import { botScope } from "./taskTabs";

function summaryToOptimisticDoc(summary: BotDocSummary): BotDoc {
  return {
    id: summary.id,
    bot_id: summary.bot_id,
    title: summary.title,
    kind: summary.kind,
    ...(summary.language ? { language: summary.language } : {}),
    content: summary.excerpt,
    version: summary.version,
    updated_by: summary.updated_by,
    created_at: summary.updated_at,
    updated_at: summary.updated_at,
  };
}

/** `place` puts the tab into the panel in its own way; without it the tab comes on top. */
export type OpenBotDoc = (
  botId: string,
  docId: string,
  source: PanelOpenSource,
  place?: (tab: PreviewFile) => void,
) => Promise<void>;

/** Null outside the panel (isolated views): there is nowhere to open it. */
export function useOpenBotDoc(): OpenBotDoc | null {
  const pane = useOptionalPreviewPaneActions();
  const queryClient = useQueryClient();
  const open = useCallback<OpenBotDoc>(
    async (botId, docId, source, place) => {
      if (!pane) return;
      const show =
        place ??
        ((tab: PreviewFile) => pane.openFileForTarget(botScope(botId), "chat", tab, source));

      // Open immediately from React Query cache (or optimistic summary) — zero blocking wait!
      const cachedDoc = queryClient.getQueryData<BotDoc>(uno2QueryKeys.botDoc(botId, docId));
      const summary = cachedDoc
        ? null
        : (queryClient
            .getQueryData<readonly BotDocSummary[]>(uno2QueryKeys.botDocs(botId))
            ?.find((item) => item.id === docId) ?? null);
      const optimisticDoc = cachedDoc ?? (summary ? summaryToOptimisticDoc(summary) : null);
      if (optimisticDoc) show(makeBotDocFile(optimisticDoc));

      // Refresh in background (or await initial fetch if nothing was cached).
      const refreshPromise = queryClient
        .fetchQuery({
          queryKey: uno2QueryKeys.botDoc(botId, docId),
          queryFn: () => getSharedFluidBotsClient().getDoc(botId, docId),
          staleTime: 0,
        })
        .then((freshDoc) => {
          const bufferKey = botDocId(freshDoc.bot_id, freshDoc.id);
          const existingBuffer = useDocumentBufferStore.getState().entries[bufferKey];
          if (existingBuffer) {
            receiveExternalDocumentContent(bufferKey, {
              content: freshDoc.content,
              version: freshDoc.version,
            });
          }
          if (!optimisticDoc) {
            show(makeBotDocFile(freshDoc));
          } else if (!existingBuffer?.dirty) {
            pane.updateFile(makeBotDocFile(freshDoc).id, () => makeBotDocFile(freshDoc));
          }
        })
        .catch((error) => {
          if (!optimisticDoc && source === "person") {
            toastManager.add({
              type: "error",
              title: "Couldn't open the doc",
              description: botErrorText(error),
            });
          }
        });

      if (!optimisticDoc) await refreshPromise;
    },
    [pane, queryClient],
  );
  return pane ? open : null;
}
