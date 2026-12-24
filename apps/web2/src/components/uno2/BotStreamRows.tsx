/**
 * The conversation itself, row by row. A long chat stays quick because a row is
 * drawn again only when something in that very row changes: not when the person
 * types, not when a task moves on, not when the newest answer grows by a word.
 *
 * @module components/uno2/BotStreamRows
 */
import { memo } from "react";

import type { BotTask } from "../../uno2/types";
import { type BotRowActions, MessageItem } from "./BotMessageItem";
import type { BotRow } from "./botRows.logic";
import type { UnsentActions } from "./BotUserMessage";

const NO_TASKS: ReadonlyMap<string, BotTask> = new Map();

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
}) {
  return props.rows.map(({ message, kind, words }) => {
    // A row gets only what it can show: the rest would redraw it for nothing.
    const tasks = Boolean(message.cards?.length || "digest" in message);
    return (
      <RowView
        key={message.id}
        message={message}
        kind={kind}
        words={words || (props.leadIns.get(message.id) ?? "")}
        actions={props.actions}
        taskById={tasks ? props.taskById : NO_TASKS}
        openDocId={message.blocks?.length ? props.openDocId : null}
        botId={props.botId}
        botOnboardingStatus={message.cards?.length ? props.botOnboardingStatus : null}
        notSent={props.unsent.get(message.id)}
      />
    );
  });
});
