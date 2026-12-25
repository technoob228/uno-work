/**
 * The conversation itself, row by row. A long chat stays quick because a row is
 * drawn again only when something in that very row changes: not when the person
 * types, not when a task moves on, not when the newest answer grows by a word.
 *
 * @module components/uno2/BotStreamRows
 */
import { memo } from "react";

import type { BotTask } from "../../uno2/types";
import type { BotSpeaker } from "./BotLivingFace";
import { type BotRowActions, MessageItem } from "./BotMessageItem";
import { type BotRow, type RowGap, rowGap } from "./botRows.logic";
import type { UnsentActions } from "./BotUserMessage";

const NO_TASKS: ReadonlyMap<string, BotTask> = new Map();

/** An answer stands close to its question, the next question further away. */
export const ROW_GAP: Readonly<Record<RowGap, string>> = {
  none: "",
  // The person's bubble has room for its time below it already.
  answer: "pt-2",
  more: "pt-7",
  question: "pt-9",
  aside: "pt-8",
};

const RowView = memo(MessageItem);

export const BotStreamRows = memo(function BotStreamRows(props: {
  readonly rows: readonly BotRow[];
  readonly botId: string;
  readonly actions: BotRowActions;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly openDocId: string | null;
  readonly botOnboardingStatus: string | null | undefined;
  /** Streamed prose shown before a card-only reply arrived, by that reply's id. */
  readonly leadIns: ReadonlyMap<string, string>;
  /** The person's own lines that didn't go out, by id. */
  readonly unsent: ReadonlyMap<string, UnsentActions>;
  readonly speaker: BotSpeaker | null;
}) {
  return props.rows.map(({ message, kind, words, startsTurn }, index) => {
    // A row gets only what it can show: the rest would redraw it for nothing.
    const tasks = Boolean(message.cards?.length || "digest" in message);
    return (
      <div key={message.id} className={ROW_GAP[rowGap(props.rows[index - 1]?.kind, kind)]}>
        <RowView
          message={message}
          kind={kind}
          words={words || (props.leadIns.get(message.id) ?? "")}
          actions={props.actions}
          taskById={tasks ? props.taskById : NO_TASKS}
          openDocId={message.blocks?.length ? props.openDocId : null}
          botId={props.botId}
          botOnboardingStatus={message.cards?.length ? props.botOnboardingStatus : null}
          notSent={props.unsent.get(message.id)}
          speaker={startsTurn ? props.speaker : null}
        />
      </div>
    );
  });
});
