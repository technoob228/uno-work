/**
 * What a connected service will do, drawn for the person who allows it: who
 * gets it, about what, and the text to the letter. A long text is folded and
 * says so; it is never cut.
 *
 * @module components/uno2/ActionShown
 */
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { ACTION_TEXT, isLongText, linkOfRow } from "../../uno2/actionShown";
import type { BotActionShown } from "../../uno2/types";
import { withContentKeys } from "./BotMessageContent";
import { TextAction } from "./uno2Layout";

function OutgoingText(props: {
  readonly name: string;
  readonly text: string;
  readonly lang: "ru" | "en";
  readonly tight: boolean;
}) {
  const { name, text } = props;
  const [open, setOpen] = useState(false);
  const id = useId();
  const words = ACTION_TEXT[props.lang];
  const long = isLongText(text, props.tight);
  return (
    <div className="mt-3">
      <p className="text-xs text-muted-foreground">{name}</p>
      <div className="mt-1 rounded-lg border border-border bg-background px-3.5 py-3">
        <p
          id={id}
          className={cn(
            "whitespace-pre-wrap text-[0.8125rem] leading-relaxed text-foreground [overflow-wrap:anywhere]",
            long &&
              !open &&
              "overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]",
            long && !open && (props.tight ? "max-h-22" : "max-h-44"),
          )}
          data-testid="action-text"
        >
          {text}
        </p>
        {long ? (
          <TextAction
            className="mt-2 text-foreground hover:text-primary"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
            data-testid="action-text-toggle"
          >
            {open ? words.fold : words.whole(text.length.toLocaleString(props.lang))}
          </TextAction>
        ) : null}
      </div>
    </div>
  );
}

export function ActionShown(props: {
  readonly shows: BotActionShown;
  /** In the panel: a text is folded sooner, so that the buttons are in sight. */
  readonly tight?: boolean;
}) {
  const { shows } = props;
  const lang = shows.lang ?? "en";
  return (
    <div data-testid="action-shown">
      <dl className="mt-2.5 grid grid-cols-[fit-content(38%)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[0.8125rem] leading-snug">
        {withContentKeys(shows.rows, ([name, value]) => `${name}|${value}`).map(
          ({ key, item: [name, value] }) => {
            const link = linkOfRow(value);
            return (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="text-foreground [overflow-wrap:anywhere]">
                  {link ? (
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-primary"
                    >
                      {value}
                    </a>
                  ) : (
                    value
                  )}
                </dd>
              </div>
            );
          },
        )}
      </dl>
      {withContentKeys(shows.texts ?? [], ([name, text]) => `${name}|${text}`).map(
        ({ key, item: [name, text] }) => (
          <OutgoingText
            key={key}
            name={name}
            text={text}
            lang={lang}
            tight={props.tight === true}
          />
        ),
      )}
    </div>
  );
}
