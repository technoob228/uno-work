/**
 * A chat's row in the sidebar as a drag source and a drop target: drag it on
 * another chat (or a selection of them) and the agent there gets their
 * transcript; drop files on it and they wait in that chat's box.
 */
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { type DragEvent, useCallback, useMemo, useState } from "react";

import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import {
  acceptsChatDrop,
  botComposerDropKey,
  readComposerDrop,
  useComposerDropStore,
  writeChatDrag,
} from "../chat/chatDrop";

/** The chat being dragged, or the whole selection when it is part of one. */
function chatsToDrag(threadRef: ScopedThreadRef): ScopedThreadRef[] {
  const selection = useThreadSelectionStore.getState().selectedThreadKeys;
  if (!selection.has(scopedThreadKey(threadRef))) return [threadRef];
  return [...selection].flatMap((key) => parseScopedThreadKey(key) ?? []);
}

export function useSidebarChatDrag(threadRef: ScopedThreadRef) {
  const navigate = useNavigate();
  const [dropTarget, setDropTarget] = useState(false);

  const onDragStart = useCallback(
    (event: DragEvent<HTMLElement>) => writeChatDrag(event.dataTransfer, chatsToDrag(threadRef)),
    [threadRef],
  );
  const onDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!acceptsChatDrop(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropTarget(true);
  }, []);
  const onDragLeave = useCallback(() => setDropTarget(false), []);
  const onDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      setDropTarget(false);
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const targetKey = scopedThreadKey(threadRef);
      const drop = readComposerDrop(event.dataTransfer);
      if (!drop) return;
      const chats = drop.chats.filter((chat) => scopedThreadKey(chat) !== targetKey);
      if (chats.length === 0 && drop.files.length === 0 && !drop.computerFiles) return;
      useComposerDropStore.getState().offer(targetKey, { ...drop, chats });
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
    },
    [navigate, threadRef],
  );

  return useMemo(
    () => ({
      draggable: true,
      onDragStart,
      onDragOver,
      onDragLeave,
      onDrop,
      "data-chat-drop-target": dropTarget ? "" : undefined,
    }),
    [dropTarget, onDragLeave, onDragOver, onDragStart, onDrop],
  );
}

/** A bot's row takes the same drops: they wait in that bot's message box. */
export function useBotChatDrop(botId: string, onOpen: () => void) {
  const [dropTarget, setDropTarget] = useState(false);
  return {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDropTarget(true);
    },
    onDragLeave: () => setDropTarget(false),
    onDrop: (event: DragEvent<HTMLElement>) => {
      setDropTarget(false);
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const drop = readComposerDrop(event.dataTransfer);
      if (!drop) return;
      useComposerDropStore.getState().offer(botComposerDropKey(botId), drop);
      onOpen();
    },
    "data-chat-drop-target": dropTarget ? "" : undefined,
  };
}
