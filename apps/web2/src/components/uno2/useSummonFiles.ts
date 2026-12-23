/**
 * Files in the quick bar: a screenshot pasted or dropped on it waits as a
 * thumbnail and goes to the bot with the words, the same way as from the
 * bot's own chat.
 *
 * @module components/uno2/useSummonFiles
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { appendImagesToMessage } from "./botComposerImages";
import { savedAttachments, useBotAttachments } from "./useBotAttachments";
import { useWorkspaceEnvironmentId } from "./WorkspaceComputerControls";

const carriesFiles = (data: DataTransfer | null) => data?.types.includes("Files") === true;

interface SendOptions<Pictures> {
  readonly forceBotDirect?: boolean;
  readonly includeScreen?: boolean;
  readonly pictures?: Pictures | null;
}

export function useSummonFiles<Pictures>(
  send: (text: string, options?: SendOptions<Pictures>) => Promise<boolean>,
) {
  const { items, setItems, add, remove } = useBotAttachments({
    box: "quick-bar",
    environmentId: useWorkspaceEnvironmentId(),
    projectCwd: null,
  });
  const [dragging, setDragging] = useState(false);
  const addRef = useRef(add);
  addRef.current = add;

  useEffect(() => {
    const take = (event: DragEvent | ClipboardEvent, data: DataTransfer | null) => {
      const files = Array.from(data?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      addRef.current(files);
    };
    const onDragOver = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      setDragging(false);
      take(event, event.dataTransfer);
    };
    const onPaste = (event: ClipboardEvent) => take(event, event.clipboardData);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, []);

  // One press is one message, also while the files are still being saved.
  const busyRef = useRef(false);
  const sendWithFiles = useCallback(
    async (
      text: string,
      take?: {
        /** What a failed take had seen. */
        readonly pictures?: Pictures | null;
        /** The person asked to look at the screen: with a file they get both. */
        readonly eyesOpen?: boolean;
      },
    ): Promise<boolean> => {
      if (busyRef.current) return false;
      const pictures = take?.pictures ? { pictures: take.pictures } : {};
      if (items.length === 0) return send(text, pictures);
      busyRef.current = true;
      try {
        const saved = await savedAttachments(items);
        if (saved.length === 0) return text.trim() ? await send(text, pictures) : false;
        setItems([]);
        // The bot opens the files itself: straight to it, not to the quick bar's own brain.
        const sent = await send(appendImagesToMessage(text, saved), {
          forceBotDirect: true,
          includeScreen: take?.eyesOpen === true,
          ...pictures,
        });
        if (!sent) setItems((prev) => (prev.length === 0 ? items : prev));
        return sent;
      } finally {
        busyRef.current = false;
      }
    },
    [items, send, setItems],
  );

  return { items, remove, dragging, sendWithFiles };
}
