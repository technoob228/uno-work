/**
 * Rich visual cards and live step-progress strip for Uno Work's Quick Bar.
 *
 * Reuses the exact same calm monochrome card primitives as Work 2.0 bot chats
 * (`ChoiceOptions`, `BotMessageContent`, zero side stripes, zero px font sizes)
 * so the Quick Bar can display choice cards, clickable link previews, compact
 * lists, and zoomable images right inside the floating bar.
 *
 * @module components/uno2/SummonRichCards
 */
import { ExternalLinkIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { useState } from "react";

import type { BotChoiceOption } from "../../uno2/types";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { withContentKeys } from "./BotMessageContent";
import { openExternal } from "./usePanelOpener";
import type { JarvisRichCard } from "./jarvisContract";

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
  readonly onChooseOption: (answer: string) => void;
}) {
  const [chosenById, setChosenById] = useState<Readonly<Record<string, string>>>({});
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);

  if (props.cards.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="summon-rich-cards">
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
            <div
              key={card.id}
              data-testid="summon-choice-card"
              className="rounded-xl border border-border bg-background/80 px-3 py-2.5"
            >
              <div className="mb-2 text-xs font-medium text-foreground">{card.question}</div>
              <ChoiceOptions
                options={options}
                selected={selected}
                busy={props.busy ?? false}
                testId="summon-choice-options"
                onChoose={(option) => {
                  const answer = choiceAnswer(option);
                  setChosenById((prev) => ({ ...prev, [card.id]: answer }));
                  props.onChooseOption(answer);
                }}
              />
            </div>
          );
        }

        return (
          <div
            key={card.id}
            data-testid="summon-report-card"
            className="rounded-xl border border-border bg-background/80 px-3 py-2.5"
          >
            <div className="text-xs font-semibold text-foreground">{card.title}</div>
            {card.summary ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{card.summary}</p>
            ) : null}

            {card.imageUrl ? (
              <button
                type="button"
                onClick={() => setZoomImageUrl(card.imageUrl ?? null)}
                className="mt-2 block w-full overflow-hidden rounded-lg border border-border bg-muted/40 text-left transition-opacity hover:opacity-95"
              >
                <img
                  src={card.imageUrl}
                  alt={card.imageAlt ?? card.title}
                  className="max-h-44 w-full object-contain"
                />
              </button>
            ) : null}

            {card.items && card.items.length > 0 ? (
              <ul className="mt-2 space-y-1 text-xs text-foreground">
                {withContentKeys(card.items, (entry) => entry).map(({ key, item }) => (
                  <li key={`${card.id}-${key}`} className="flex items-start gap-2">
                    <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                    <span className="min-w-0 flex-1">{item}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {card.links && card.links.length > 0 ? (
              <div className="mt-2 flex flex-col gap-1.5">
                {card.links.map((link) => (
                  <button
                    key={link.url}
                    type="button"
                    onClick={() => openExternal(link.url)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-2.5 py-1.5 text-left transition-colors hover:bg-muted/70"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-foreground">
                        {link.label}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {link.description ? `${link.description} · ` : ""}
                        {hostnameOf(link.url)}
                      </span>
                    </span>
                    <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}

      {zoomImageUrl ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setZoomImageUrl(null)}
        >
          <div
            className="relative max-h-full max-w-full overflow-hidden rounded-xl border border-border bg-background p-2"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Close preview"
              onClick={() => setZoomImageUrl(null)}
              className="absolute top-3 right-3 inline-flex size-7 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm"
            >
              <XIcon className="size-4" />
            </button>
            <img
              src={zoomImageUrl}
              alt="Preview"
              className="max-h-96 max-w-full rounded-lg object-contain"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function SummonActionStatusLine(props: {
  readonly label: string | null;
  readonly onStop: () => void;
}) {
  if (!props.label) return null;
  return (
    <div
      data-testid="summon-action-status"
      className="mx-3 mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/45 px-2.5 py-1.5 text-xs text-foreground"
    >
      <span className="flex min-w-0 items-center gap-1.5 truncate">
        <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-primary" />
        <span className="truncate">{props.label}</span>
      </span>
      <button
        type="button"
        onClick={props.onStop}
        className="shrink-0 rounded-md border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        Esc · Stop
      </button>
    </div>
  );
}
