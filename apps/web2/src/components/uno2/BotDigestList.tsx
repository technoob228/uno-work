/**
 * The summary a bot keeps up to date in one message while the person is away
 * (`digest`): what came of each task, and once for all of them why several fell
 * or wait. A click on a name opens that task in the right panel. The rows
 * change in place, in the order the bot gave.
 *
 * @module components/uno2/BotDigestList
 */
import { CheckIcon, CircleAlertIcon, CircleDashedIcon, CircleHelpIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "../../lib/utils";
import {
  digestAtAGlance,
  type DigestItem,
  type DigestRow,
  type DigestState,
} from "../../uno2/botDigest";
import { Button } from "../ui/button";
import { BotMessageContent } from "./BotMessageContent";

const MARK: Readonly<
  Record<
    DigestState,
    { readonly label: string; readonly icon: typeof CheckIcon; readonly tone: string }
  >
> = {
  needs_you: { label: "Needs you", icon: CircleHelpIcon, tone: "text-warning" },
  done: { label: "Done", icon: CheckIcon, tone: "text-success" },
  failed: { label: "Didn't finish", icon: CircleAlertIcon, tone: "text-destructive" },
  working: { label: "Working", icon: CircleDashedIcon, tone: "text-muted-foreground" },
};

/** So many names of one row are read at a glance; one or two more are not worth hiding. */
const NAMES = 6;
/** Longer names don't run on in one line of text: each stands on its own. */
const LONG_NAME = 32;

interface Opens {
  /** Which of these tasks the panel can open: the rest are only read. */
  readonly canOpen: (taskId: string) => boolean;
  readonly onOpen: (taskId: string) => void;
  readonly onUnfold?: (() => void) | undefined;
}

function Name(props: Opens & { readonly item: DigestItem; readonly alone: boolean }) {
  const { item } = props;
  if (!props.canOpen(item.taskId)) return item.title;
  return (
    <button
      type="button"
      onClick={() => props.onOpen(item.taskId)}
      data-testid={`bot-digest-${item.taskId}`}
      // ui-primitives-ok: a name in a line of text that opens its task
      className={cn(
        "cursor-pointer text-left",
        // Alone in its row it is pressed anywhere in the row, but for a link of the line.
        props.alone
          ? "after:absolute after:inset-0 after:rounded-md"
          : "decoration-foreground/40 underline-offset-[3px] hover:underline",
      )}
    >
      {item.title}
    </button>
  );
}

function Row(props: Opens & { readonly row: DigestRow }) {
  const { row, onUnfold } = props;
  const { items } = row;
  const [whole, setWhole] = useState(false);
  const mark = row.state ? MARK[row.state] : null;
  const Icon = mark?.icon;
  const shown = whole || items.length <= NAMES + 2 ? items : items.slice(0, NAMES);
  const alone = items.length === 1;
  const stacked = !alone && shown.some(({ title }) => title.length > LONG_NAME);
  return (
    <li
      data-state={row.state ?? undefined}
      className={cn(
        "relative flex items-start gap-2.5 rounded-md px-2 py-1.5",
        alone && props.canOpen(items[0]!.taskId) && "transition-colors hover:bg-muted/60",
      )}
    >
      <span className="grid size-5 shrink-0 place-items-center" title={mark?.label}>
        {Icon ? <Icon aria-hidden className={`size-4 ${mark.tone}`} /> : null}
        {mark ? <span className="sr-only">{mark.label}: </span> : null}
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "text-[0.9375rem] leading-snug wrap-anywhere",
            // What is at work is no news: it is only there to be complete.
            row.state === "working" ? "text-muted-foreground" : "font-medium text-foreground",
          )}
        >
          {shown.map((item, index) =>
            stacked ? (
              <span key={item.taskId} className="mt-1.5 block first:mt-0">
                <Name {...props} item={item} alone={false} />
              </span>
            ) : (
              <Fragment key={item.taskId}>
                {index > 0 ? ", " : null}
                <Name {...props} item={item} alone={alone} />
              </Fragment>
            ),
          )}
          {shown.length < items.length ? (
            <>
              {" "}
              <button
                type="button"
                onClick={() => {
                  onUnfold?.();
                  setWhole(true);
                }}
                data-testid="bot-digest-names"
                // ui-primitives-ok: the end of a line of text
                className="cursor-pointer font-normal text-muted-foreground transition-colors hover:text-foreground"
              >
                and {items.length - shown.length} more
              </button>
            </>
          ) : null}
        </p>
        {row.linked ? (
          <BotMessageContent
            text={row.linked}
            className="mt-0.5 text-sm leading-snug text-muted-foreground [&_a]:relative [&>p]:my-0 [&>p]:first-letter:uppercase"
          />
        ) : row.line ? (
          <p className="mt-0.5 text-sm leading-snug text-muted-foreground wrap-anywhere">
            {row.line}
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function BotDigestList(props: Opens & { readonly rows: readonly DigestRow[] }) {
  const [whole, setWhole] = useState(false);
  const { rows, ...opens } = props;
  const glance = digestAtAGlance(rows);
  const shown = whole ? rows : glance;
  const list = (
    <ul className="-mx-2 mt-3 flex flex-col first:mt-0" data-testid="bot-digest">
      {shown.map((row) => (
        <Row key={row.items[0]!.taskId} {...opens} row={row} />
      ))}
    </ul>
  );
  if (glance.length === rows.length) return list;
  const folded = rows.filter((row) => !glance.includes(row));
  const more = folded.reduce((sum, { items }) => sum + items.length, 0);
  return (
    <>
      {list}
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={whole}
        onClick={() => {
          if (!whole) props.onUnfold?.();
          setWhole(!whole);
        }}
        className="mt-1 ml-5.5 text-muted-foreground"
        data-testid="bot-digest-more"
      >
        {whole ? "Show less" : `Show ${more} more`}
      </Button>
    </>
  );
}
