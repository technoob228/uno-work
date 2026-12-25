/**
 * The lines the bot service puts under the bot's words, one per task: how it
 * goes, its name, why. Said as a list, with the reason once for all the tasks
 * that share it. The words are the service's own (`botAnswerText`).
 *
 * @module components/uno2/BotWorkNotes
 */
import { cn } from "../../lib/utils";
import type { WorkNoteGroup } from "../../uno2/botAnswerText";
import { BotMessageContent, withContentKeys } from "./BotMessageContent";

export function BotWorkNotes(props: { readonly groups: readonly WorkNoteGroup[] }) {
  return (
    <div className="@container" data-testid="bot-work-notes">
      <dl className="flex flex-col gap-4">
        {props.groups.map((group) => (
          <div
            key={`${group.notes[0]?.label ?? ""} ${group.reason}`}
            className="grid gap-x-5 @lg:grid-cols-[9.5rem_minmax(0,1fr)]"
          >
            {group.notes.map((note, index) => (
              <div key={note.label} className="contents">
                <dt
                  className={cn(
                    "text-[0.8125rem] leading-6 text-muted-foreground",
                    index > 0 && "mt-2.5 @lg:mt-1.5",
                  )}
                >
                  {note.label}
                </dt>
                <dd
                  className={cn(
                    "text-[0.9375rem] leading-6 font-medium text-foreground",
                    index > 0 && "@lg:mt-1.5",
                  )}
                >
                  {withContentKeys(note.names, (name) => name).map(({ key, item: name }) => (
                    // A long name takes two lines: the next one must not read as its third.
                    <span key={key} className="mt-1 block leading-5.5 first:mt-0">
                      {name}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
            {group.reason ? (
              <dd className="mt-1 @lg:col-start-2">
                <BotMessageContent
                  text={group.reason}
                  className="text-sm leading-6 text-muted-foreground [&>p]:first-letter:uppercase"
                />
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </div>
  );
}
