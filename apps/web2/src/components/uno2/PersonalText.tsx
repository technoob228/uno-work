/**
 * Words read on the person's own computer, as plain text: no Markdown, no
 * pictures, no pages, nothing that loads by itself. An address is shown whole
 * and opens only when pressed. It is a button and not a link: a browser may
 * look up the host of a link before anybody presses it.
 *
 * @module components/uno2/PersonalText
 */
import { useEffect } from "react";

import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { personalParts, rememberPersonal } from "../../uno2/personalMessage";
import { withContentKeys } from "./BotMessageContent";

function openAddress(href: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(href).catch(() => undefined);
  else window.open(href, "_blank", "noopener,noreferrer");
}

export function PersonalText(props: { readonly text: string; readonly className?: string }) {
  const { text } = props;
  useEffect(() => rememberPersonal(text), [text]);
  return (
    <div
      className={cn(
        "whitespace-pre-wrap text-[0.9375rem] leading-7 text-foreground [overflow-wrap:anywhere]",
        props.className,
      )}
      data-testid="personal-text"
    >
      {withContentKeys(personalParts(text), (part) => part.text).map(({ key, item: part }) =>
        part.href ? (
          <button
            key={key}
            type="button"
            onClick={() => openAddress(part.href!)}
            className="inline cursor-pointer text-start underline decoration-foreground/25 underline-offset-[3px] transition-colors [overflow-wrap:anywhere] hover:decoration-foreground/60"
          >
            {part.text}
          </button>
        ) : (
          <span key={key}>{part.text}</span>
        ),
      )}
    </div>
  );
}
