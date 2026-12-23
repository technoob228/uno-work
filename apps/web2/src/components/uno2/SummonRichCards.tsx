/**
 * Cards shown inside the Quick Bar reply column: a choice, a report (summary,
 * list, image, links). One quiet style for all of them, the same choice
 * primitives as Work 2.0 bot chats, no side stripes.
 *
 * @module components/uno2/SummonRichCards
 */
import { ArrowUpRightIcon, XIcon } from "lucide-react";
import { useState } from "react";

import type { BotChoiceOption } from "../../uno2/types";
import { Button } from "../ui/button";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { withContentKeys } from "./BotMessageContent";
import type { JarvisRichCard } from "./jarvisContract";
import { openExternal } from "./usePanelOpener";

const CARD_CLASS = "summon-rich-card rounded-xl border border-border/80 bg-muted/35 px-3.5 py-3";

function hostnameOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

export function SummonRichCards(props: {
  readonly cards: readonly JarvisRichCard[];
  readonly busy?: boolean;
  readonly onChooseOption: (answer: string, label: string) => void;
}) {
  const [chosenById, setChosenById] = useState<Readonly<Record<string, string>>>({});
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);

  if (props.cards.length === 0) return null;

  return (
    <div className="mt-1.5 flex flex-col gap-2" data-testid="summon-rich-cards">
      {props.cards.map((card) => {
        if (card.kind === "choice") {
          const selected = chosenById[card.id] ?? null;
          const options: BotChoiceOption[] = card.options.map((opt) => ({
            label: opt.label,
            ...(opt.value ? { value: opt.value } : {}),
            ...(opt.description ? { description: opt.description } : {}),
            ...(opt.recommended ? { recommended: true } : {}),
          }));
          return (
            <div key={card.id} data-testid="summon-choice-card" className={CARD_CLASS}>
              <div className="mb-2 text-[0.8125rem] font-medium whitespace-pre-line text-foreground">
                {card.question}
              </div>
              <ChoiceOptions
                options={options}
                selected={selected}
                busy={props.busy ?? false}
                testId="summon-choice-options"
                onChoose={(option) => {
                  const answer = choiceAnswer(option);
                  setChosenById((prev) => ({ ...prev, [card.id]: answer }));
                  props.onChooseOption(answer, option.label);
                }}
              />
            </div>
          );
        }

        return (
          <div key={card.id} data-testid="summon-report-card" className={CARD_CLASS}>
            <div className="text-[0.8125rem] font-medium text-foreground">{card.title}</div>
            {card.summary ? (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{card.summary}</p>
            ) : null}

            {card.imageUrl ? (
              <button
                type="button"
                onClick={() => setZoomImageUrl(card.imageUrl ?? null)}
                className="mt-2.5 block w-full cursor-zoom-in overflow-hidden rounded-lg border border-border/80 bg-background text-left"
              >
                <img
                  src={card.imageUrl}
                  alt={card.imageAlt ?? card.title}
                  className="max-h-48 w-full object-contain"
                />
              </button>
            ) : null}

            {card.items && card.items.length > 0 ? (
              <ul className="mt-2 flex flex-col gap-1 text-xs leading-relaxed text-foreground">
                {withContentKeys(card.items, (entry) => entry).map(({ key, item }) => (
                  <li key={`${card.id}-${key}`} className="flex items-start gap-2">
                    <span
                      aria-hidden
                      className="mt-[0.45rem] size-1 shrink-0 rounded-full bg-muted-foreground/60"
                    />
                    <span className="min-w-0 flex-1">{item}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {card.links && card.links.length > 0 ? (
              <div className="mt-2 flex flex-col">
                {card.links.map((link) => (
                  <button
                    key={link.url}
                    type="button"
                    onClick={() => openExternal(link.url)}
                    className="group/link -mx-1.5 flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-background/80"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs">
                      <span className="font-medium text-foreground">{link.label}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        · {link.description ? `${link.description} · ` : ""}
                        {hostnameOf(link.url)}
                      </span>
                    </span>
                    <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground group-hover/link:text-foreground" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}

      {zoomImageUrl ? (
        <div
          className="fixed inset-3 z-50 flex items-center justify-center rounded-2xl bg-popover/98 p-3"
          onClick={() => setZoomImageUrl(null)}
        >
          <img
            src={zoomImageUrl}
            alt="Preview"
            className="max-h-full max-w-full rounded-lg object-contain"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Close preview"
            onClick={() => setZoomImageUrl(null)}
            className="absolute top-3 right-3"
          >
            <XIcon className="size-4" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
