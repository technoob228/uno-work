/**
 * Files waiting in a box that writes to a bot, by box: they stay with their bot
 * when another one is opened before the message goes out, also the ones still
 * being read at that moment.
 *
 * @module components/uno2/botBoxFiles
 */
import type { SetStateAction } from "react";
import { useCallback } from "react";
import { create } from "zustand";

import type { ComposerAttachment } from "./BotComposer";
import type { BotAttachment } from "./useBotAttachments";

interface BotBoxFiles {
  /** Saved on the computer; the message says where they are. */
  readonly saved: Readonly<Record<string, readonly BotAttachment[]>>;
  /** Short texts that go inside the message. */
  readonly texts: Readonly<Record<string, readonly ComposerAttachment[]>>;
}

type Kind = keyof BotBoxFiles;
type FilesOf<K extends Kind> = BotBoxFiles[K][string];

const NONE: readonly never[] = [];

export const useBotBoxFiles = create<BotBoxFiles>(() => ({ saved: {}, texts: {} }));

/** `useState` for one kind of files of one box, except that it outlives the box on the screen. */
export function useBoxFiles<K extends Kind>(
  kind: K,
  box: string,
): readonly [FilesOf<K>, (next: SetStateAction<FilesOf<K>>) => void] {
  const files = useBotBoxFiles((state) => (state[kind][box] ?? NONE) as FilesOf<K>);
  const setFiles = useCallback(
    (next: SetStateAction<FilesOf<K>>) =>
      useBotBoxFiles.setState((state) => {
        const current = (state[kind][box] ?? NONE) as FilesOf<K>;
        const changed =
          typeof next === "function" ? (next as (prev: FilesOf<K>) => FilesOf<K>)(current) : next;
        const { [box]: _before, ...others } = state[kind] as Record<string, FilesOf<K>>;
        return { [kind]: changed.length > 0 ? { ...others, [box]: changed } : others };
      }),
    [box, kind],
  );
  return [files, setFiles];
}
