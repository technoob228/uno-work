/**
 * Words on screen while the person speaks, for a plain text box (a bot's chat,
 * Home): the live words are written over their own earlier version at the
 * caret, the final text takes their place, a cancel takes them away. The rules
 * are `dictationDraft.ts`, the same as in a chat's composer.
 */
import { useMemo, useRef } from "react";

import {
  type DictationDraft,
  type DictationLiveAnchor,
  resolveLiveDictationRevert,
  resolveLiveDictationUpdate,
  startLiveDictation,
} from "./dictationDraft";

export function useLiveDictationDraft(box: {
  /** The box right now, not as of the last render: live words come faster than renders. */
  readonly capture: () => DictationDraft;
  readonly write: (text: string, caret: number) => void;
}) {
  const boxRef = useRef(box);
  boxRef.current = box;
  return useMemo(() => {
    let anchor: DictationLiveAnchor | null = null;
    /** False: the words belong to another box now. */
    const show = (words: string): boolean => {
      const current = boxRef.current.capture();
      const update = resolveLiveDictationUpdate(anchor, current, words);
      if (update.kind === "elsewhere") return false;
      if (update.kind === "replace") {
        const { start, end, insertion } = update;
        // The person may be fixing a word elsewhere in the box: their caret stays with it.
        const caret =
          current.cursor < start
            ? current.cursor
            : current.cursor > end
              ? current.cursor + insertion.length - (end - start)
              : start + insertion.length;
        boxRef.current.write(
          current.text.slice(0, start) + insertion + current.text.slice(end),
          caret,
        );
        anchor = update.nextAnchor;
      }
      return true;
    };
    const drop = () => {
      const current = boxRef.current.capture();
      const revert = resolveLiveDictationRevert(anchor, current);
      anchor = null;
      if (revert.kind !== "revert") return;
      boxRef.current.write(
        current.text.slice(0, revert.start) + current.text.slice(revert.end),
        revert.start,
      );
    };
    return {
      start: (captured: DictationDraft | null) => {
        anchor = startLiveDictation(captured);
      },
      show: (words: string) => void show(words),
      /** Takes the live words away: cancelled, or they were a command and not a text. */
      drop,
      /** The final text over the live words; false when none were shown (insert it as usual). */
      settle: (words: string): boolean => {
        if (!anchor || anchor.lastInsertion.length === 0) {
          anchor = null;
          return false;
        }
        const done = show(words);
        anchor = null;
        return done;
      },
    };
  }, []);
}
