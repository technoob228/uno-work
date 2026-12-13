/**
 * Interactive cards inside bot messages (WORK_V2_OVERHAUL.md §2.1):
 *
 * - `choice` — a crisp question with clickable options. The recommended one
 *   is quietly emphasised; a click answers at once (resuming the waiting task)
 *   and the card shows what was chosen.
 * - `report` — title, one-line summary, a hairline metrics strip, optional
 *   sections (Markdown and small tables), links (`open_in: "panel"` opens in
 *   Uno Work's right panel) and follow-up actions that send a prompt.
 *
 * One bordered card, monochrome, no side stripes, no pills.
 *
 * @module components/uno2/BotCards
 */
import { CheckIcon, ExternalLinkIcon, PanelRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type {
  BotCard,
  BotChoiceCard,
  BotChoiceOption,
  BotReportAction,
  BotReportCard,
  BotReportSection,
} from "../../uno2/types";
import { BotMarkdownTable, BotMessageContent, withContentKeys } from "./BotMessageContent";
import { openExternal, usePanelOpener } from "./usePanelOpener";
import { StatusDot } from "./uno2Layout";

/** Sends a follow-up to the bot (a report action, a form, a page in a card). */
export type BotPromptSender = (text: string) => Promise<void> | void;

/** What an option sends back: its value, else its label. */
export function choiceAnswer(option: BotChoiceOption): string {
  return option.value?.trim() || option.label;
}

/** Recommended first, keeping the bot's order otherwise. */
export function orderedOptions(options: readonly BotChoiceOption[]): readonly BotChoiceOption[] {
  return options.toSorted(
    (a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)),
  );
}

/**
 * The option buttons, shared by the chat card, the Inbox and the task bar.
 * Options with descriptions stack as rows; short ones sit in one line.
 */
export function ChoiceOptions(props: {
  readonly options: readonly BotChoiceOption[];
  readonly selected: string | null;
  readonly busy?: boolean;
  readonly onChoose: (option: BotChoiceOption) => void;
  readonly testId?: string;
}) {
  const options = orderedOptions(props.options);
  const answered = props.selected !== null;
  const isChosen = (option: BotChoiceOption) =>
    answered && (props.selected === choiceAnswer(option) || props.selected === option.label);
  const stacked = options.some((option) => option.description);

  if (stacked) {
    return (
      <div className="flex flex-col gap-1.5" data-testid={props.testId}>
        {options.map((option) => {
          const chosen = isChosen(option);
          return (
            <button
              key={option.label}
              type="button"
              disabled={props.busy || answered}
              onClick={() => props.onChoose(option)}
              aria-pressed={chosen}
              className={cn(
                "flex w-full items-start gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors",
                chosen
                  ? "border-foreground/35 bg-muted/60"
                  : option.recommended && !answered
                    ? "border-foreground/25 bg-muted/30 hover:bg-muted/60"
                    : "border-border bg-background hover:bg-muted/40",
                answered && !chosen && "opacity-45",
                !answered && !props.busy ? "cursor-pointer" : "cursor-default",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium text-foreground">
                  {option.label}
                </span>
                {option.description ? (
                  <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                    {option.description}
                  </span>
                ) : null}
              </span>
              {chosen ? (
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
              ) : option.recommended && !answered ? (
                <span className="mt-0.5 shrink-0 text-[11px] text-muted-foreground">
                  Recommended
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2" data-testid={props.testId}>
      {options.map((option) => {
        const chosen = isChosen(option);
        const solid = chosen || (option.recommended && !answered);
        return (
          <button
            key={option.label}
            type="button"
            disabled={props.busy || answered}
            onClick={() => props.onChoose(option)}
            aria-pressed={chosen}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors [&_svg]:size-3.5",
              solid
                ? "bg-foreground text-background hover:bg-foreground/90"
                : "border border-border bg-background text-foreground hover:bg-muted/50",
              answered && !chosen && "opacity-45",
              !answered && !props.busy ? "cursor-pointer" : "cursor-default",
            )}
          >
            {chosen ? <CheckIcon /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function ChoiceCardView(props: {
  readonly card: BotChoiceCard;
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = props.card.selected ?? picked;

  const choose = async (option: BotChoiceOption) => {
    if (busy || selected) return;
    setBusy(true);
    setPicked(choiceAnswer(option));
    try {
      await props.onChoose(props.card, option);
    } catch {
      setPicked(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="rounded-xl border border-border bg-card p-4"
      data-testid={`bot-choice-card-${props.card.id}`}
    >
      <p className="text-[14px] font-medium leading-snug text-foreground">{props.card.question}</p>
      <div className="mt-3">
        <ChoiceOptions
          options={props.card.options}
          selected={selected}
          busy={busy}
          onChoose={(option) => void choose(option)}
        />
      </div>
      {selected && !busy ? (
        <p className="mt-2.5 text-xs text-muted-foreground">
          {props.card.task_id ? "Answered · the task picked up from here." : "Answered."}
        </p>
      ) : null}
    </section>
  );
}

function ReportSectionView(props: { readonly section: BotReportSection }) {
  const { section } = props;
  return (
    <div className="flex flex-col gap-2.5 border-t border-border px-4 py-3.5">
      {section.heading ? (
        <p className="text-[13px] font-medium text-foreground">{section.heading}</p>
      ) : null}
      {section.markdown?.trim() ? (
        <div className="text-[13.5px] [&>div]:gap-2 [&>div]:text-[13.5px] [&>div]:leading-6">
          <BotMessageContent text={section.markdown} />
        </div>
      ) : null}
      {section.table && section.table.columns.length > 0 ? (
        <BotMarkdownTable headers={section.table.columns} rows={section.table.rows} />
      ) : null}
    </div>
  );
}

function ReportActions(props: {
  readonly actions: readonly BotReportAction[];
  readonly onSendPrompt: BotPromptSender;
}) {
  const [sent, setSent] = useState<string | null>(null);
  const send = async (action: BotReportAction) => {
    if (sent) return;
    setSent(action.label);
    try {
      await props.onSendPrompt(action.prompt?.trim() || action.label);
    } catch {
      setSent(null);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3"
      data-testid="bot-report-actions"
    >
      {props.actions.map((action) => (
        <button
          key={action.label}
          type="button"
          disabled={sent !== null}
          onClick={() => void send(action)}
          aria-pressed={sent === action.label}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors disabled:cursor-default [&_svg]:size-3.5",
            action.recommended
              ? "bg-foreground text-background hover:bg-foreground/90"
              : "border border-border bg-background text-foreground hover:bg-muted/50",
            sent !== null && sent !== action.label && "opacity-45",
          )}
        >
          {sent === action.label ? <CheckIcon /> : null}
          {action.label}
        </button>
      ))}
    </div>
  );
}

function ReportCardView(props: {
  readonly card: BotReportCard;
  readonly onSendPrompt?: BotPromptSender | undefined;
}) {
  const openInPanel = usePanelOpener();
  const metrics = props.card.metrics ?? [];
  const links = props.card.links ?? [];
  const sections = withContentKeys(props.card.sections ?? [], (section) => JSON.stringify(section));
  const actions = props.card.actions ?? [];
  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-testid={`bot-report-card-${props.card.id}`}
    >
      <div className="px-4 py-3.5">
        <p className="text-[14px] font-medium text-foreground">{props.card.title}</p>
        <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
          {props.card.summary}
        </p>
      </div>
      {metrics.length > 0 ? (
        <dl className="grid auto-cols-fr grid-flow-col divide-x divide-border border-t border-border">
          {metrics.map((metric) => (
            <div key={metric.label} className="min-w-0 px-4 py-2.5">
              <dd className="truncate text-[15px] font-semibold tabular-nums text-foreground">
                {metric.value}
              </dd>
              <dt className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                {metric.tone === "good" || metric.tone === "bad" ? (
                  <StatusDot tone={metric.tone === "good" ? "ok" : "attention"} />
                ) : null}
                {metric.label}
              </dt>
            </div>
          ))}
        </dl>
      ) : null}
      {sections.map(({ key, item }) => (
        <ReportSectionView key={key} section={item} />
      ))}
      {links.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2.5">
          {links.map((link) => {
            const inPanel = link.open_in === "panel";
            return (
              <button
                key={link.url}
                type="button"
                onClick={() =>
                  inPanel
                    ? openInPanel({ url: link.url, name: link.label })
                    : openExternal(link.url)
                }
                className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:text-foreground [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
              >
                {inPanel ? <PanelRightIcon /> : <ExternalLinkIcon />}
                {link.label}
              </button>
            );
          })}
        </div>
      ) : null}
      {actions.length > 0 && props.onSendPrompt ? (
        <ReportActions actions={actions} onSendPrompt={props.onSendPrompt} />
      ) : null}
    </section>
  );
}

export function BotCards(props: {
  readonly cards: readonly BotCard[];
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onSendPrompt?: BotPromptSender;
}) {
  if (props.cards.length === 0) return null;
  return (
    <div className="mt-4 flex flex-col gap-3">
      {props.cards.map((card) =>
        card.kind === "choice" ? (
          <ChoiceCardView key={card.id} card={card} onChoose={props.onChoose} />
        ) : (
          <ReportCardView key={card.id} card={card} onSendPrompt={props.onSendPrompt} />
        ),
      )}
    </div>
  );
}
