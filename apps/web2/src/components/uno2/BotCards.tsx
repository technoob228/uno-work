/**
 * Interactive cards inside bot messages (WORK_V2_OVERHAUL.md §2.1):
 *
 * - `choice` — a crisp question with clickable options. The recommended one
 *   is quietly emphasised; a click answers at once (resuming the waiting task)
 *   and the card shows what was chosen. Historical cards whose task is no
 *   longer waiting (or marked `closed`) are locked and labeled "Closed".
 * - `report` — title, one-line summary, a wrapping metrics strip, optional
 *   sections (Markdown and small tables), links (`open_in: "panel"` opens in
 *   Uno Work's right panel) and follow-up actions that send a prompt.
 *
 * One bordered card, monochrome, no side stripes, no pills.
 *
 * @module components/uno2/BotCards
 */
import { CalendarClockIcon, CheckIcon, ExternalLinkIcon, KeyRoundIcon, PanelRightIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { ACTION_TEXT, actionShownOf } from "../../uno2/actionShown";
import {
  formatScheduleTimezone,
  sanitizeScheduleLabel,
  scheduleWhen,
} from "../../uno2/botSchedules.logic";
import { hasPreviews } from "../../uno2/choicePreviews";
import type { BotPageRef } from "../../uno2/pageWords";
import { undisguised } from "../../uno2/personalMessage";
import { answerLabel, isAnswer } from "../../uno2/questionNumber";
import type {
  BotCard,
  BotChoiceCard,
  BotChoiceOption,
  BotReportAction,
  BotReportCard,
  BotReportSection,
  BotTask,
} from "../../uno2/types";
import { Textarea } from "../ui/textarea";
import { AccessCard } from "./AccessCard";
import { ACCESS_CARD, accessCardAsk } from "./accessCard.logic";
import { ActionShown } from "./ActionShown";
import { SendKeptKey } from "../projectKeys/SendKeptKey";
import { BotMarkdownTable, BotMessageContent, withContentKeys } from "./BotMessageContent";
import { BotPreviewChoice } from "./BotPreviewChoice";
import { PersonalText } from "./PersonalText";
import { preparedBot } from "./preparedBot.logic";
import { PreparedBotCard } from "./PreparedBotCard";
import { openExternal, usePanelOpener } from "./usePanelOpener";
import { PrimaryButton, StatusDot, TextAction } from "./uno2Layout";

/** Sends a follow-up to the bot (a report action, a form, a page in a card). */
/** `from`: what the person pressed in. */
export type BotPromptSender = (text: string, from?: BotPageRef) => Promise<void> | void;

/** What an option sends back: its value, else its label. */
export function choiceAnswer(option: BotChoiceOption): string {
  return option.value?.trim() || option.label;
}

/** The button pressed here, if it is one of these: the next question's buttons are free. */
export function pressedAmong(
  options: readonly BotChoiceOption[] | undefined,
  pressed: string | null,
): string | null {
  return options?.some((option) => choiceAnswer(option) === pressed) ? pressed : null;
}

/** Recommended first, keeping the bot's order otherwise. */
export function orderedOptions(options: readonly BotChoiceOption[]): readonly BotChoiceOption[] {
  return options.toSorted(
    (a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)),
  );
}

/** "Wait, or go on with your other plan?": the work itself doesn't stop for it (the engine's limitMove.ts). */
const LIMIT_ANSWER = "other_model:";
const OVER: ReadonlySet<BotTask["status"]> = new Set(["done", "failed", "cancelled"]);

/**
 * True when a choice card can no longer be answered (explicitly closed or its
 * task moved on). A question about a limit comes while the task waits for the
 * reset by itself: it stays open until the engine closes it or the task is over.
 */
export function isChoiceCardClosed(
  card: Pick<BotChoiceCard, "closed" | "task_id" | "options">,
  taskById?: ReadonlyMap<string, BotTask>,
): boolean {
  if (card.closed === true) return true;
  if (!card.task_id || !taskById) return false;
  const task = taskById.get(card.task_id);
  if (task === undefined) return false;
  return card.options.some((option) => option.value?.startsWith(LIMIT_ANSWER))
    ? OVER.has(task.status)
    : task.status !== "waiting_user";
}

/**
 * The question of a card and what the bot adds under it. A permission always
 * says on its next lines what exactly opens: that is read, but it is not the
 * question. Null details: there is only the question.
 */
export function questionParts(card: Pick<BotChoiceCard, "question" | "meta">): {
  readonly ask: string;
  readonly details: string | null;
} {
  const [first = "", ...rest] = card.question.trim().split("\n");
  const details = rest.join("\n").trim();
  const ask = first.trim();
  const isAsk = card.meta?.kind === ACCESS_CARD || /[?？]$/.test(ask);
  return ask && details && isAsk ? { ask, details } : { ask: card.question, details: null };
}

/**
 * The option buttons, shared by the chat card, the Inbox and the task bar.
 * Options with descriptions stack as rows; short ones sit in one line.
 */
export function ChoiceOptions(props: {
  readonly options: readonly BotChoiceOption[];
  readonly selected: string | null;
  readonly closed?: boolean;
  readonly busy?: boolean;
  readonly onChoose: (option: BotChoiceOption) => void;
  readonly testId?: string;
  /** A permission between the bot's words: small buttons. */
  readonly compact?: boolean;
  /** Something goes out on it: no "Recommended" beside Allow. */
  readonly noAdvice?: boolean;
}) {
  const options = withContentKeys(
    orderedOptions(props.options),
    (option) => `${option.label}|${option.value ?? ""}`,
  );
  const answered = props.selected !== null;
  const locked = answered || props.closed === true;
  const isChosen = (option: BotChoiceOption) =>
    props.selected !== null && isAnswer(option, props.selected);
  const stacked = props.options.some((option) => option.description);

  if (stacked) {
    return (
      <div className="flex flex-col gap-1.5" data-testid={props.testId}>
        {options.map(({ key, item: option }) => {
          const chosen = isChosen(option);
          return (
            <button
              key={key}
              type="button"
              disabled={props.busy || locked}
              onClick={() => props.onChoose(option)}
              aria-pressed={chosen}
              className={cn(
                "flex w-full items-start gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors",
                chosen
                  ? "border-primary/40 bg-primary/8"
                  : option.recommended && !locked
                    ? "border-primary/30 bg-primary/5 hover:bg-primary/10"
                    : "border-border bg-background hover:bg-muted",
                locked && !chosen && "opacity-50",
                !locked && !props.busy ? "cursor-pointer" : "cursor-default",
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
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-primary" />
              ) : option.recommended && !locked && !props.noAdvice ? (
                <span className="mt-0.5 shrink-0 rounded-full bg-primary/12 px-2 py-0.5 text-[10.5px] font-medium text-primary">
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
      {options.map(({ key, item: option }) => {
        const chosen = isChosen(option);
        const solid = chosen || (option.recommended && !locked);
        return (
          <button
            key={key}
            type="button"
            disabled={props.busy || locked}
            onClick={() => props.onChoose(option)}
            aria-pressed={chosen}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg font-medium transition-colors [&_svg]:size-3.5",
              props.compact ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-[13px]",
              solid
                ? "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90"
                : "border border-border bg-background text-foreground hover:bg-muted",
              locked && !chosen && "opacity-50",
              !locked && !props.busy ? "cursor-pointer" : "cursor-default",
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

function ScheduleConfirmSummary(props: {
  readonly schedule: NonNullable<NonNullable<BotChoiceCard["meta"]>["schedule"]>;
}) {
  const { schedule } = props;
  const cadence = schedule.cron
    ? scheduleWhen({
        cron: schedule.cron,
        ...(schedule.label ? { label: schedule.label } : {}),
        ...(schedule.rhythm !== undefined ? { rhythm: schedule.rhythm } : {}),
      })
    : sanitizeScheduleLabel(schedule.label);
  const remoteZone = formatScheduleTimezone(schedule.timezone);
  const includeZone = Boolean(
    remoteZone && !cadence.toLowerCase().includes(remoteZone.toLowerCase()),
  );
  const metaParts = [
    cadence || null,
    includeZone ? remoteZone : null,
    schedule.quiet_when_empty !== false ? "Quiet if nothing new" : null,
  ].filter(Boolean);
  if (metaParts.length === 0) return null;
  return (
    <p
      className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="schedule-confirm-details"
    >
      <CalendarClockIcon className="size-3.5 shrink-0" />
      <span className="min-w-0">{metaParts.join(" · ")}</span>
    </p>
  );
}

function GrantSecretsSummary(props: {
  readonly project: string;
  readonly names: readonly string[];
}) {
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="grant-secrets-details"
    >
      <KeyRoundIcon className="size-3.5 shrink-0" />
      <span className="font-medium text-foreground">{props.project}</span>
      {props.names.map((name) => (
        <span
          key={name}
          className="inline-flex items-center rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-foreground"
        >
          {name}
        </span>
      ))}
    </div>
  );
}

/** Keys a bot lacks: each with the way to send just that one from the computer that has it. */
function MissingKeys(props: {
  readonly project: string;
  readonly names: readonly string[];
  readonly disabled: boolean;
  readonly onSent: () => Promise<void>;
}) {
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  return props.names
    .filter((name) => !sent.has(name))
    .map((name) => (
      <SendKeptKey
        key={name}
        project={props.project}
        name={name}
        disabled={props.disabled}
        onSent={async () => {
          const now = new Set([...sent, name]);
          setSent(now);
          // The bot goes on once it has all it asked for.
          if (props.names.every((one) => now.has(one))) await props.onSent();
        }}
      />
    ));
}

function isOnboardingEditOption(option: BotChoiceOption): boolean {
  const value = (option.value ?? "").trim().toLowerCase();
  if (value === "edit_onboarding") return true;
  return /^(edit|поправить|изменить)$/i.test(option.label.trim());
}

function isOnboardingSaveOption(option: BotChoiceOption): boolean {
  const value = (option.value ?? "").trim().toLowerCase();
  if (value === "save_onboarding") return true;
  return /^(save|сохранить)$/i.test(option.label.trim());
}

function ChoiceCardView(props: {
  readonly card: BotChoiceCard;
  readonly messageText?: string | undefined;
  readonly personal?: boolean | undefined;
  readonly botOnboardingStatus?: string | null | undefined;
  readonly taskById?: ReadonlyMap<string, BotTask> | undefined;
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onConfirmOnboarding?:
    | ((card: BotChoiceCard, instruction: string) => Promise<void>)
    | undefined;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Two presses can come before the first one is drawn: only one of them answers.
  const sendingRef = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const isOnboardingCard = props.card.meta?.kind === "confirm_onboarding";
  // Real server (`uno-fluid-bot` onboarding.ts) puts the draft instruction in `message.text`,
  // while `card.meta` only carries `{ kind: "confirm_onboarding" }`.
  const metaInstruction = props.card.meta?.instruction?.trim() ?? "";
  const messageInstruction = isOnboardingCard ? (props.messageText?.trim() ?? "") : "";
  const initialInstruction = metaInstruction || messageInstruction;
  const showSeparateOnboardingPreview =
    isOnboardingCard &&
    Boolean(metaInstruction) &&
    metaInstruction !== messageInstruction;
  const [editingOnboarding, setEditingOnboarding] = useState(false);
  const [onboardingDraft, setOnboardingDraft] = useState(initialInstruction);
  const selected = props.card.selected ?? picked;
  const closed =
    isChoiceCardClosed(props.card, props.taskById) ||
    (isOnboardingCard && props.botOnboardingStatus === "completed");
  const locked = selected !== null || closed;

  const choose = async (option: BotChoiceOption) => {
    if (busy || locked) return;
    if (isOnboardingCard && isOnboardingEditOption(option)) {
      setOnboardingDraft(initialInstruction);
      setEditingOnboarding(true);
      return;
    }
    if (isOnboardingCard && isOnboardingSaveOption(option) && props.onConfirmOnboarding) {
      setBusy(true);
      setPicked(option.label);
      try {
        await props.onConfirmOnboarding(props.card, initialInstruction);
      } catch {
        setPicked(null);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (sendingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    setFailed(false);
    setPicked(choiceAnswer(option));
    try {
      await props.onChoose(props.card, option);
    } catch {
      setPicked(null);
      setFailed(true);
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  };

  const saveEditedOnboarding = async () => {
    const trimmed = onboardingDraft.trim();
    if (busy || locked || !trimmed) return;
    setBusy(true);
    setPicked("Saved");
    try {
      if (props.onConfirmOnboarding) {
        await props.onConfirmOnboarding(props.card, trimmed);
      } else {
        const saveOpt = props.card.options.find(isOnboardingSaveOption) ?? {
          label: "Save",
          value: "save_onboarding",
        };
        await props.onChoose(props.card, saveOpt);
      }
      setEditingOnboarding(false);
    } catch {
      setPicked(null);
    } finally {
      setBusy(false);
    }
  };

  const shows = props.personal ? null : actionShownOf(props.card);
  const words = ACTION_TEXT[shows?.lang ?? "en"];

  // Words read on the person's computer come without anything drawn beside them.
  if (!props.personal && hasPreviews(props.card)) {
    return (
      <div data-testid={`bot-choice-card-${props.card.id}`}>
        <BotPreviewChoice
          question={props.card.question}
          options={props.card.options}
          selected={selected}
          closed={closed}
          busy={busy}
          failed={failed && !locked}
          onChoose={(option) => void choose(option)}
        />
      </div>
    );
  }

  // Historical answered or closed cards collapse to one clean, scannable row
  // unless explicitly expanded (prevents old choice walls from cluttering chat).
  if (locked && !busy && !expanded) {
    const selectedLabel =
      selected !== null
        ? answerLabel(props.card.options, selected)
        : null;
    return (
      <div
        className="flex items-center gap-2.5 rounded-xl border border-border/80 bg-muted/35 px-3.5 py-2 text-xs"
        data-testid={`bot-choice-card-${props.card.id}`}
      >
        {selectedLabel ? (
          <CheckIcon className="size-3.5 shrink-0 text-primary" />
        ) : (
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
        )}
        {props.personal ? (
          <PersonalText
            text={props.card.question}
            className="min-w-0 flex-1 truncate text-xs leading-normal text-muted-foreground"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {shows
              ? [shows.ask, shows.rows[0]?.join(": ")].filter(Boolean).join(" ")
              : questionParts(props.card).ask}
          </span>
        )}
        {selectedLabel ? (
          <span className="shrink-0 rounded-md bg-background px-2 py-0.5 font-medium text-foreground ring-1 ring-border">
            {selectedLabel}
          </span>
        ) : (
          <span className="shrink-0 text-muted-foreground" data-testid="bot-choice-closed">
            {words.closed}
          </span>
        )}
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="shrink-0 cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          {words.details}
        </button>
      </div>
    );
  }

  const { ask, details } = questionParts(props.card);
  const scheduled = props.card.meta?.kind === "confirm_schedule" && props.card.meta.schedule;
  const displayQuestion = props.personal
    ? props.card.question
    : scheduled
      ? props.card.question.split("\n")[0]?.trim() || props.card.question
      : ask;
  const permission = props.card.meta?.kind === ACCESS_CARD;

  return (
    <section
      className={cn(
        "rounded-xl border border-border bg-card shadow-2xs",
        permission ? "max-w-[33rem] px-4 py-3.5" : "p-4",
      )}
      data-testid={`bot-choice-card-${props.card.id}`}
    >
      <div className="flex items-start justify-between gap-2">
        {props.personal ? (
          <PersonalText
            text={displayQuestion}
            className="text-sm font-medium leading-snug text-foreground"
          />
        ) : (
          <p className="whitespace-pre-line text-sm font-medium leading-snug text-foreground">
            {shows ? shows.ask : displayQuestion}
          </p>
        )}
        {locked && expanded ? (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="shrink-0 cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
          >
            {words.hide}
          </button>
        ) : null}
      </div>
      {shows ? <ActionShown shows={shows} /> : null}
      {details && !shows && !props.personal && !scheduled ? (
        <p className="mt-1 max-w-prose whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
          {details}
        </p>
      ) : null}
      {props.card.meta?.kind === "confirm_schedule" && props.card.meta.schedule ? (
        <ScheduleConfirmSummary schedule={props.card.meta.schedule} />
      ) : null}
      {props.card.meta?.kind === "grant_secrets" &&
      props.card.meta.project &&
      props.card.meta.names &&
      props.card.meta.names.length > 0 ? (
        <GrantSecretsSummary project={props.card.meta.project} names={props.card.meta.names} />
      ) : null}
      {props.card.meta?.kind === "missing_key" && props.card.meta.project && !closed ? (
        <MissingKeys
          project={props.card.meta.project}
          names={props.card.meta.names ?? []}
          disabled={busy}
          onSent={async () => {
            const goOn = props.card.options.find((option) => option.value === "key_sent");
            if (goOn) await choose(goOn);
          }}
        />
      ) : null}
      {showSeparateOnboardingPreview && !editingOnboarding ? (
        <div
          className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
          data-testid="onboarding-draft-preview"
        >
          {props.personal ? (
            <PersonalText
              text={metaInstruction}
              className="text-xs leading-relaxed text-muted-foreground"
            />
          ) : (
            metaInstruction
          )}
        </div>
      ) : null}
      {isOnboardingCard && editingOnboarding && !locked ? (
        <div className="mt-3 flex flex-col gap-2.5" data-testid="onboarding-edit-panel">
          <Textarea
            value={onboardingDraft}
            onChange={(event) => setOnboardingDraft(event.target.value)}
            rows={5}
            aria-label="What this bot should know"
            placeholder="Write what this bot should know about you and your work"
            autoFocus
            data-testid="onboarding-edit-textarea"
          />
          <div className="flex items-center justify-end gap-3">
            <TextAction
              disabled={busy}
              onClick={() => {
                setOnboardingDraft(initialInstruction);
                setEditingOnboarding(false);
              }}
            >
              Cancel
            </TextAction>
            <PrimaryButton
              type="button"
              disabled={busy || !onboardingDraft.trim()}
              onClick={() => void saveEditedOnboarding()}
              data-testid="onboarding-edit-save"
            >
              {busy ? "Saving…" : "Save"}
            </PrimaryButton>
          </div>
        </div>
      ) : (
        <div className="mt-3">
          <ChoiceOptions
            options={
              props.personal
                ? // What is sent is what is read on the button.
                  props.card.options.map((option) => ({ label: undisguised(option.label) }))
                : props.card.options
            }
            selected={selected}
            closed={closed}
            busy={busy}
            compact={permission}
            noAdvice={shows !== null}
            onChoose={(option) => void choose(option)}
          />
        </div>
      )}
      {selected && !busy ? (
        <p className="mt-2.5 text-xs text-muted-foreground">
          {props.card.task_id ? words.answeredTask : words.answered}
        </p>
      ) : closed && !selected ? (
        <p className="mt-2.5 text-xs text-muted-foreground" data-testid="bot-choice-closed">
          {words.closed}
        </p>
      ) : null}
    </section>
  );
}

function ReportSectionView(props: {
  readonly section: BotReportSection;
  readonly personal?: boolean | undefined;
}) {
  const { section, personal } = props;
  return (
    <div className="flex flex-col gap-2.5 border-t border-border px-4 py-3.5">
      {section.heading ? (
        personal ? (
          <PersonalText
            text={section.heading}
            className="text-[0.8125rem] font-medium leading-snug text-foreground"
          />
        ) : (
          <p className="text-[13px] font-medium text-foreground">{section.heading}</p>
        )
      ) : null}
      {section.markdown?.trim() ? (
        personal ? (
          <PersonalText
            text={section.markdown}
            className="text-[0.84375rem] leading-6 text-foreground/90"
          />
        ) : (
          <BotMessageContent
            text={section.markdown}
            className="text-[13.5px] leading-6 text-foreground/90"
          />
        )
      ) : null}
      {section.table && section.table.columns.length > 0 ? (
        <BotMarkdownTable
          headers={section.table.columns}
          rows={section.table.rows}
          personal={personal}
        />
      ) : null}
    </div>
  );
}

function ReportActions(props: {
  readonly actions: readonly BotReportAction[];
  readonly reportId: string;
  readonly onSendPrompt: BotPromptSender;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [clickedKeys, setClickedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const actions = withContentKeys(
    props.actions,
    (action) => `${action.label}|${action.prompt ?? ""}`,
  );

  const send = async (key: string, action: BotReportAction) => {
    if (busyKey !== null) return;
    setBusyKey(key);
    try {
      await props.onSendPrompt(action.prompt?.trim() || action.label, {
        block_id: props.reportId,
      });
      setClickedKeys((prev) => new Set(prev).add(key));
    } catch {
      // Error toast is already surfaced by onSendPrompt.
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3"
      data-testid="bot-report-actions"
    >
      {actions.map(({ key, item: action }) => {
        const clicked = clickedKeys.has(key);
        const isSending = busyKey === key;
        return (
          <button
            key={key}
            type="button"
            disabled={busyKey !== null}
            onClick={() => void send(key, action)}
            aria-pressed={clicked}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors disabled:cursor-default disabled:opacity-60 [&_svg]:size-3.5",
              action.recommended && !clicked
                ? "bg-foreground text-background hover:bg-foreground/90"
                : "border border-border bg-background text-foreground hover:bg-muted",
            )}
          >
            {clicked ? <CheckIcon /> : null}
            {isSending ? "Sending…" : action.label}
          </button>
        );
      })}
    </div>
  );
}

function ReportCardView(props: {
  readonly card: BotReportCard;
  readonly personal?: boolean | undefined;
  readonly onSendPrompt?: BotPromptSender | undefined;
}) {
  const openInPanel = usePanelOpener();
  const { personal } = props;
  const metrics = withContentKeys(
    props.card.metrics ?? [],
    (metric) => `${metric.label}|${metric.value}`,
  );
  const links = withContentKeys(props.card.links ?? [], (link) => `${link.url}|${link.label}`);
  const sections = withContentKeys(props.card.sections ?? [], (section) => JSON.stringify(section));
  const actions = props.card.actions ?? [];
  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-testid={`bot-report-card-${props.card.id}`}
    >
      <div className="px-4 py-3.5">
        {personal ? (
          <>
            <PersonalText
              text={props.card.title}
              className="text-sm font-medium leading-snug text-foreground"
            />
            {props.card.summary ? (
              <PersonalText
                text={props.card.summary}
                className="mt-0.5 text-[0.8125rem] leading-snug text-muted-foreground"
              />
            ) : null}
          </>
        ) : (
          <>
            <p className="text-[14px] font-medium text-foreground">{props.card.title}</p>
            <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
              {props.card.summary}
            </p>
          </>
        )}
      </div>
      {metrics.length > 0 ? (
        <dl
          className={cn(
            "grid border-t border-border",
            metrics.length === 1
              ? "grid-cols-1"
              : metrics.length === 2
                ? "grid-cols-2"
                : "grid-cols-2 sm:grid-cols-3",
          )}
        >
          {metrics.map(({ key, item: metric }) => (
            <div
              key={key}
              className="min-w-0 border-b border-border/50 px-4 py-2.5 last:border-b-0"
            >
              <dd className="truncate text-[15px] font-semibold tabular-nums text-foreground">
                {personal ? (
                  <PersonalText
                    text={metric.value}
                    className="text-[0.9375rem] font-semibold leading-snug text-foreground"
                  />
                ) : (
                  metric.value
                )}
              </dd>
              <dt className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                {metric.tone === "good" || metric.tone === "bad" ? (
                  <StatusDot tone={metric.tone === "good" ? "ok" : "attention"} />
                ) : null}
                {personal ? (
                  <PersonalText
                    text={metric.label}
                    className="text-xs leading-normal text-muted-foreground"
                  />
                ) : (
                  metric.label
                )}
              </dt>
            </div>
          ))}
        </dl>
      ) : null}
      {sections.map(({ key, item }) => (
        <ReportSectionView key={key} section={item} personal={personal} />
      ))}
      {links.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2.5">
          {links.map(({ key, item: link }) => {
            if (personal) {
              const line = link.label.trim() ? `${link.label}: ${link.url}` : link.url;
              return (
                <PersonalText
                  key={key}
                  text={line}
                  className="text-[0.8125rem] leading-5 text-foreground/80"
                />
              );
            }
            const inPanel = link.open_in === "panel";
            return (
              <button
                key={key}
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
      {/* A button sends words that are not on it: none beside what was read on the computer. */}
      {actions.length > 0 && props.onSendPrompt && !personal ? (
        <ReportActions
          actions={actions}
          reportId={props.card.id}
          onSendPrompt={props.onSendPrompt}
        />
      ) : null}
    </section>
  );
}

export function BotCards(props: {
  readonly cards: readonly BotCard[];
  /** Bot id of the chat showing these cards. Access cards check against it. */
  readonly botId?: string | null | undefined;
  /** True when the message carries personal words from the person's computer. */
  readonly personal?: boolean | undefined;
  readonly messageText?: string | undefined;
  readonly botOnboardingStatus?: string | null | undefined;
  readonly taskById?: ReadonlyMap<string, BotTask> | undefined;
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onConfirmOnboarding?:
    | ((card: BotChoiceCard, instruction: string) => Promise<void>)
    | undefined;
  readonly onSendPrompt?: BotPromptSender;
  /** Goes to a bot's chat (a bot made from a card). Absent where there is nowhere to go. */
  readonly onOpenBot?: ((botId: string) => void) | undefined;
  /** Goes to Settings → AI, where subscriptions are signed in. Absent where there is nowhere to go. */
  readonly onOpenAiSettings?: (() => void) | undefined;
}) {
  if (props.cards.length === 0) return null;
  return (
    <div className="mt-4 flex flex-col gap-3">
      {props.cards.map((card) => {
        const prepared = card.kind === "choice" ? preparedBot(card) : null;
        const access = card.kind === "choice" ? accessCardAsk(card) : null;
        if (card.kind === "choice" && access) {
          return (
            <div key={card.id} className="max-w-[33rem]">
              <AccessCard
                card={card}
                ask={access}
                chatBotId={props.botId}
                onAnswer={props.onChoose}
                onOpenAiSettings={props.onOpenAiSettings}
              />
            </div>
          );
        }
        return card.kind === "choice" && prepared ? (
          <PreparedBotCard
            key={card.id}
            card={card}
            bot={prepared}
            onAnswer={props.onChoose}
            onOpenBot={props.onOpenBot}
          />
        ) : card.kind === "choice" ? (
          <ChoiceCardView
            key={card.id}
            card={card}
            messageText={props.messageText}
            personal={props.personal}
            botOnboardingStatus={props.botOnboardingStatus}
            taskById={props.taskById}
            onChoose={props.onChoose}
            onConfirmOnboarding={props.onConfirmOnboarding}
          />
        ) : (
          <ReportCardView
            key={card.id}
            card={card}
            personal={props.personal}
            onSendPrompt={props.onSendPrompt}
          />
        );
      })}
    </div>
  );
}
