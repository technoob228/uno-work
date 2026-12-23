/**
 * Work 2.0 onboarding — the screens. Presentational only: every value and
 * callback comes from `MagicOnboarding` (which owns the hooks), so each screen
 * renders in tests and screenshots without a backend.
 *
 * One thought per screen. No machines, no modes, no jargon. Light & dark.
 *
 * @module components/onboarding/magic/MagicOnboardingView
 */
import { ArrowRightIcon, CheckIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { cn } from "../../../lib/utils";
import type { ConnectorProvider } from "../../../lib/setupApi";
import type { ImportRow, ImportRowId } from "../../../uno2/onboarding/magic/importPlan";
import type {
  InterviewQuestion,
  InterviewQuestionId,
} from "../../../uno2/onboarding/magic/interview";
import { UnoIcon } from "../../Icons";
import { Kbd } from "../../ui/kbd";
import { Switch } from "../../ui/switch";
import { NewBotsComputers, type OwnComputersGrant } from "../../uno2/OwnComputersChoice";
import { BotMonogram, PrimaryButton, QuietButton, TextAction } from "../../uno2/uno2Layout";
import type { FeedItem, MagicStep } from "./useMagicOnboarding";

const IS_MAC =
  typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform || "");

/** ⌃1 on a Mac, Ctrl+1 elsewhere — the in-app key that opens the Nth bot. */
export function botKeyLabel(index: number, mac: boolean = IS_MAC): string {
  return mac ? `⌃${index + 1}` : `Ctrl+${index + 1}`;
}

export interface PickDeal {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly included: boolean;
}

export interface LessonBot {
  readonly id: string;
  readonly name: string;
  readonly keyLabel: string;
}

export interface MagicOnboardingViewProps {
  readonly step: MagicStep;
  readonly rerun?: boolean | undefined;
  readonly feed: readonly FeedItem[];
  readonly progress: { readonly done: number; readonly total: number };
  /** Interview: the question to show, or null while the rest is still being sorted. */
  readonly question: InterviewQuestion | null;
  readonly pickDeals: readonly PickDeal[];
  readonly facts: readonly string[];
  readonly rows: readonly ImportRow[];
  readonly enabledRows: ReadonlySet<ImportRowId>;
  readonly summaryReady: boolean;
  /** The person's own computers the new bots get, each with one press to take it off. */
  readonly ownComputers?: Pick<OwnComputersGrant, "computers" | "off" | "setOff"> | undefined;
  readonly summon: {
    readonly keyLabel: string;
    readonly needsPermission: boolean;
    readonly shown: boolean;
  };
  readonly bots: readonly LessonBot[];
  readonly litBotId: string | null;
  readonly applying: boolean;
  readonly applyError: string | null;
  /** false until existing bots are known — starting earlier could duplicate the main bot. */
  readonly startReady?: boolean | undefined;
  readonly onStart: () => void;
  readonly onSkip: () => void;
  readonly onSkipQuestions: () => void;
  readonly onAnswer: (id: InterviewQuestionId, optionId: string, text?: string) => void;
  readonly onToggleDeal: (id: string, included: boolean) => void;
  readonly onDonePicking: () => void;
  readonly onToggleRow: (id: ImportRowId, on: boolean) => void;
  readonly onConnect: (provider: ConnectorProvider) => void;
  readonly onKeepNothing: () => void;
  readonly onConfirm: () => void;
  readonly onSummonLater: () => void;
  readonly onOpenKeyPermission: () => void;
  readonly onPickBot: (botId: string) => void;
  readonly onRetryApply: () => void;
}

function Heading(props: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <h1
      className={cn(
        "text-balance text-[1.75rem] font-semibold leading-[1.15] tracking-[-0.022em] text-foreground",
        props.className,
      )}
    >
      {props.children}
    </h1>
  );
}

function Quiet(props: { readonly children: ReactNode; readonly className?: string }) {
  return <p className={cn("text-[0.9375rem] leading-relaxed text-muted-foreground", props.className)}>{props.children}</p>;
}

function Breathing(props: { readonly children: ReactNode; readonly testId?: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid={props.testId}>
      <span className="uno-onb-breathe size-1.5 rounded-full bg-primary" aria-hidden />
      {props.children}
    </p>
  );
}

function ProgressDots(props: { readonly done: number; readonly total: number }) {
  return (
    <div
      className="flex items-center gap-1.5"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={props.total}
      aria-valuenow={props.done}
      aria-label="Questions"
      data-testid="magic-progress"
    >
      {Array.from({ length: props.total }, (_, i) => (
        <span
          key={i}
          className={cn(
            "h-1.5 rounded-full transition-all duration-500",
            i < props.done ? "w-1.5 bg-primary" : i === props.done ? "w-4 bg-primary/70" : "w-1.5 bg-border",
          )}
        />
      ))}
    </div>
  );
}

function Feed(props: { readonly items: readonly FeedItem[]; readonly live: boolean }) {
  if (props.items.length === 0 && !props.live) return null;
  return (
    <div
      className="flex min-h-12 flex-wrap items-center justify-center gap-x-2 gap-y-1.5 px-6 pb-6 text-xs text-muted-foreground"
      aria-live="polite"
      data-testid="magic-feed"
    >
      {props.live ? <span className="uno-onb-breathe size-1.5 rounded-full bg-emerald-500" aria-hidden /> : null}
      {props.items.map((item) => (
        <span
          key={item.id}
          className="uno-onb-enter whitespace-nowrap rounded-full border border-border bg-muted/40 px-2.5 py-0.5 tabular-nums"
        >
          {item.label}
        </span>
      ))}
    </div>
  );
}

// ── Screens ─────────────────────────────────────────────────────────────────

function HelloScreen(
  props: Pick<MagicOnboardingViewProps, "onStart" | "onSkip" | "rerun" | "startReady">,
) {
  return (
    <div className="flex flex-col gap-6" data-testid="magic-hello">
      <span className="grid size-10 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm">
        <UnoIcon className="size-5" />
      </span>
      <div className="flex flex-col gap-3">
        <Heading>
          {props.rerun ? "Bring your setup into Uno again." : "Let’s set Uno up around how you already work."}
        </Heading>
        <Quiet>
          While we talk, I’ll read your chats and agent setup, and Uno AI will sum them up. Keys and
          passwords stay where they are.
        </Quiet>
      </div>
      <div className="flex items-center gap-4">
        <PrimaryButton
          className="h-10 px-4 text-sm"
          onClick={props.onStart}
          disabled={props.startReady === false}
          autoFocus
          data-testid="magic-start"
        >
          Get started
          <ArrowRightIcon />
        </PrimaryButton>
        <TextAction className="text-sm" onClick={props.onSkip} data-testid="magic-skip">
          {props.rerun ? "Close" : "Skip for now"}
        </TextAction>
      </div>
    </div>
  );
}

function QuestionScreen(props: {
  readonly question: InterviewQuestion;
  readonly onAnswer: MagicOnboardingViewProps["onAnswer"];
}) {
  const { question } = props;
  const [textOpen, setTextOpen] = useState(false);
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTextOpen(false);
    setText("");
  }, [question.id]);

  useEffect(() => {
    if (textOpen) inputRef.current?.focus();
  }, [textOpen]);

  // 1…9 answer without the mouse.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (textOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number.parseInt(e.key, 10);
      if (!Number.isFinite(n) || n < 1 || n > question.options.length) return;
      const option = question.options[n - 1]!;
      e.preventDefault();
      if (option.kind === "text") setTextOpen(true);
      else props.onAnswer(question.id, option.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props, question, textOpen]);

  return (
    <div className="flex flex-col gap-6" data-testid={`magic-question-${question.id}`}>
      <div className="flex flex-col gap-3">
        <Heading>{question.prompt}</Heading>
        {question.evidence ? (
          <p className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground" data-testid="magic-evidence">
            <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
            {question.evidence}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2" role="group" aria-label={question.prompt}>
        {question.options.map((option, i) =>
          option.kind === "text" && textOpen ? (
            <form
              key={option.id}
              className="flex items-center gap-2 rounded-xl border border-primary/50 px-3 py-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) props.onAnswer(question.id, option.id, text.trim());
              }}
            >
              <input
                ref={inputRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setTextOpen(false);
                }}
                placeholder="In a few words"
                maxLength={120}
                className="h-8 min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-muted-foreground/70"
                data-testid="magic-other-input"
              />
              <PrimaryButton type="submit" disabled={!text.trim()} data-testid="magic-other-submit">
                <CheckIcon />
              </PrimaryButton>
            </form>
          ) : (
            <button
              key={option.id}
              type="button"
              onClick={() =>
                option.kind === "text" ? setTextOpen(true) : props.onAnswer(question.id, option.id)
              }
              className={cn(
                "group flex min-h-13 w-full cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-left text-[0.9375rem] transition-[background-color,border-color,transform] duration-150 active:scale-[0.995] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                option.recommended
                  ? "border-primary/40 bg-primary/[0.06] hover:bg-primary/[0.1]"
                  : "border-border hover:bg-muted/60",
                option.kind === "text" && "text-muted-foreground",
              )}
              data-testid={`magic-option-${option.id}`}
              data-recommended={option.recommended ? "true" : undefined}
            >
              <span className={cn("min-w-0 flex-1 truncate", option.recommended && "font-medium")}>
                {option.label}
              </span>
              {option.hint ? (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{option.hint}</span>
              ) : null}
              <Kbd className="hidden opacity-0 transition-opacity group-hover:opacity-100 sm:inline-flex">
                {i + 1}
              </Kbd>
            </button>
          ),
        )}
      </div>
    </div>
  );
}

function PickScreen(props: Pick<MagicOnboardingViewProps, "pickDeals" | "onToggleDeal" | "onDonePicking">) {
  const count = props.pickDeals.filter((d) => d.included).length;
  return (
    <div className="flex flex-col gap-6" data-testid="magic-pick">
      <Heading>Which ones should bots carry on?</Heading>
      <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-border">
        {props.pickDeals.map((deal) => (
          <label
            key={deal.id}
            className="flex cursor-pointer items-center gap-3 border-t border-border px-4 py-3 first:border-t-0 hover:bg-muted/40"
            data-testid={`magic-pick-${deal.id}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{deal.title}</span>
              {deal.detail ? (
                <span className="block truncate text-xs text-muted-foreground">{deal.detail}</span>
              ) : null}
            </span>
            <Switch
              checked={deal.included}
              onCheckedChange={(on) => props.onToggleDeal(deal.id, on)}
              aria-label={deal.title}
            />
          </label>
        ))}
      </div>
      <div>
        <PrimaryButton className="h-10 px-4 text-sm" onClick={props.onDonePicking} data-testid="magic-pick-done">
          {count === 0 ? "None for now" : count === 1 ? "Carry on 1" : `Carry on ${count}`}
        </PrimaryButton>
      </div>
    </div>
  );
}

function SummaryScreen(
  props: Pick<
    MagicOnboardingViewProps,
    | "facts"
    | "rows"
    | "enabledRows"
    | "summaryReady"
    | "ownComputers"
    | "onToggleRow"
    | "onConnect"
    | "onKeepNothing"
    | "onConfirm"
  >,
) {
  const anyOn = props.rows.some((r) => r.ready && props.enabledRows.has(r.id));
  return (
    <div className="flex flex-col gap-6" data-testid="magic-summary">
      <Heading>Here’s what I’m bringing over.</Heading>
      {props.facts.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="magic-facts" aria-label="What Uno learned">
          {props.facts.map((fact) => (
            <li key={fact} className="uno-onb-enter flex gap-2.5 text-[0.9375rem] leading-snug text-foreground">
              <span className="select-none font-semibold text-primary" aria-hidden>
                “
              </span>
              <span>{fact}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {props.rows.length > 0 ? (
        <div className="overflow-hidden rounded-xl border border-border" data-testid="magic-rows">
          {props.rows.map((row) => {
            const on = props.enabledRows.has(row.id);
            return (
              <div
                key={row.id}
                className="flex items-center gap-3 border-t border-border px-4 py-3 first:border-t-0"
                data-testid={`magic-row-${row.id}`}
              >
                <div className={cn("min-w-0 flex-1 transition-opacity", !on && row.ready && "opacity-45")}>
                  <div className="truncate text-sm font-medium">{row.title}</div>
                  {row.ready ? (
                    <div className="truncate text-xs text-muted-foreground">{row.detail}</div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="uno-onb-breathe size-1 rounded-full bg-primary" aria-hidden />
                      {row.detail}
                    </div>
                  )}
                </div>
                {row.ready && on && row.connect
                  ? row.connect.slice(0, 2).map((c) => (
                      <QuietButton
                        key={c.provider}
                        className="h-7 px-2.5 text-xs"
                        onClick={() => props.onConnect(c.provider)}
                        data-testid={`magic-connect-${c.provider}`}
                      >
                        Connect {c.label}
                      </QuietButton>
                    ))
                  : null}
                {row.ready ? (
                  <Switch
                    checked={on}
                    onCheckedChange={(next) => props.onToggleRow(row.id, next)}
                    aria-label={row.title}
                    data-testid={`magic-row-switch-${row.id}`}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <Quiet>Nothing to bring over — you’re starting fresh.</Quiet>
      )}
      {props.ownComputers ? <NewBotsComputers grant={props.ownComputers} /> : null}
      <div className="flex items-center gap-4">
        <PrimaryButton
          className="h-10 px-4 text-sm"
          onClick={props.onConfirm}
          disabled={!props.summaryReady}
          data-testid="magic-confirm"
        >
          {anyOn || props.rows.length === 0 ? "Looks good" : "Continue"}
          <ArrowRightIcon />
        </PrimaryButton>
        {anyOn ? (
          <TextAction className="text-sm" onClick={props.onKeepNothing} data-testid="magic-keep-nothing">
            Bring nothing over
          </TextAction>
        ) : null}
      </div>
    </div>
  );
}

function Keycap(props: { readonly label: string; readonly pressed: boolean }) {
  return (
    <span
      className={cn(
        "inline-grid min-w-20 place-items-center rounded-2xl border px-5 py-4 text-xl font-semibold transition-all duration-200",
        props.pressed
          ? "translate-y-0.5 border-transparent bg-primary text-primary-foreground shadow-none"
          : "border-border bg-card shadow-[0_2px_0_var(--border),0_12px_24px_-14px_rgb(0_0_0/0.45)]",
      )}
      data-testid="magic-keycap"
      data-pressed={props.pressed ? "true" : undefined}
    >
      {props.label}
    </span>
  );
}

function SummonScreen(
  props: Pick<MagicOnboardingViewProps, "summon" | "onSummonLater" | "onOpenKeyPermission">,
) {
  const { summon } = props;
  return (
    <div className="flex flex-col items-center gap-8 text-center" data-testid="magic-key-summon">
      <Heading className={cn("transition-opacity duration-300", summon.shown && "opacity-100")}>
        {summon.shown ? "That’s Uno — one key away, from any app." : `Press ${summon.keyLabel}.`}
      </Heading>
      <Keycap label={summon.keyLabel} pressed={summon.shown} />
      {summon.needsPermission && !summon.shown ? (
        <div className="flex flex-col items-center gap-3">
          <Quiet className="text-sm">Uno needs permission to notice this key.</Quiet>
          <QuietButton onClick={props.onOpenKeyPermission} data-testid="magic-key-permission">
            Allow in Settings
          </QuietButton>
        </div>
      ) : null}
      {!summon.shown ? (
        <TextAction className="text-sm" onClick={props.onSummonLater} data-testid="magic-summon-later">
          Later
        </TextAction>
      ) : null}
    </div>
  );
}

function BotsScreen(
  props: Pick<
    MagicOnboardingViewProps,
    "bots" | "litBotId" | "applying" | "applyError" | "onPickBot" | "onRetryApply"
  >,
) {
  const first = props.bots[0];
  return (
    <div className="flex flex-col gap-8" data-testid="magic-key-bots">
      <Heading>
        {first ? (
          <>
            Each bot has its own key. Try <span className="whitespace-nowrap">{first.keyLabel}</span>.
          </>
        ) : (
          "Getting your bots ready…"
        )}
      </Heading>
      {props.bots.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {props.bots.slice(0, 6).map((bot) => {
            const lit = props.litBotId === bot.id;
            return (
              <button
                key={bot.id}
                type="button"
                onClick={() => props.onPickBot(bot.id)}
                className={cn(
                  "flex cursor-pointer flex-col items-start gap-3 rounded-xl border p-3.5 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  lit
                    ? "border-primary bg-primary/[0.06] shadow-[0_0_0_3px_color-mix(in_srgb,var(--primary)_18%,transparent)]"
                    : "border-border hover:bg-muted/50",
                )}
                data-testid={`magic-bot-${bot.id}`}
                data-lit={lit ? "true" : undefined}
              >
                <BotMonogram name={bot.name} size="md" />
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{bot.name}</span>
                  <Kbd>{bot.keyLabel}</Kbd>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {props.applyError ? (
        <div className="flex flex-col items-start gap-3" data-testid="magic-apply-error">
          <Quiet className="text-sm">Setup didn’t finish: {props.applyError}</Quiet>
          <QuietButton onClick={props.onRetryApply} data-testid="magic-apply-retry">
            Try again
          </QuietButton>
        </div>
      ) : props.applying ? (
        <Breathing testId="magic-applying">Putting it all in place…</Breathing>
      ) : null}
    </div>
  );
}

function WaitingScreen(props: { readonly warmingUp: boolean }) {
  return (
    <div className="flex flex-col gap-4" data-testid="magic-waiting">
      <Heading>
        {props.warmingUp ? "Getting to know how you work…" : "Sorting what’s still in progress…"}
      </Heading>
      <Breathing>{props.warmingUp ? "A few seconds." : "Almost there."}</Breathing>
    </div>
  );
}

// ── Shell ───────────────────────────────────────────────────────────────────

export function MagicOnboardingView(props: MagicOnboardingViewProps) {
  const { step } = props;
  const screenKey =
    step === "interview" ? `q:${props.question?.id ?? "waiting"}` : step;
  const live = step !== "hello" && step !== "key_summon" && step !== "key_bots";
  return (
    <div
      className="relative flex h-dvh min-h-0 flex-col bg-background text-foreground selection:bg-primary/20"
      data-testid="magic-onboarding"
      data-step={step}
    >
      <header className="flex h-14 shrink-0 items-center justify-between px-6">
        {step === "hello" ? (
          <span />
        ) : (
          <span className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <UnoIcon className="size-4" />
            Uno
          </span>
        )}
        {step === "interview" ? <ProgressDots done={props.progress.done} total={props.progress.total} /> : <span />}
        {step === "interview" || step === "pick" ? (
          <TextAction className="text-xs" onClick={props.onSkipQuestions} data-testid="magic-skip-questions">
            Skip questions
          </TextAction>
        ) : (
          <span className="w-16" />
        )}
      </header>

      <main className="flex min-h-0 flex-1 overflow-y-auto px-6">
        <div key={screenKey} className="uno-onb-enter m-auto w-full max-w-[34rem] py-10">
          {step === "hello" ? (
            <HelloScreen
              onStart={props.onStart}
              onSkip={props.onSkip}
              rerun={props.rerun}
              startReady={props.startReady}
            />
          ) : step === "interview" ? (
            props.question ? (
              <QuestionScreen question={props.question} onAnswer={props.onAnswer} />
            ) : (
              <WaitingScreen warmingUp={props.progress.done === 0} />
            )
          ) : step === "pick" ? (
            <PickScreen
              pickDeals={props.pickDeals}
              onToggleDeal={props.onToggleDeal}
              onDonePicking={props.onDonePicking}
            />
          ) : step === "summary" ? (
            <SummaryScreen
              facts={props.facts}
              rows={props.rows}
              enabledRows={props.enabledRows}
              summaryReady={props.summaryReady}
              ownComputers={props.ownComputers}
              onToggleRow={props.onToggleRow}
              onConnect={props.onConnect}
              onKeepNothing={props.onKeepNothing}
              onConfirm={props.onConfirm}
            />
          ) : step === "key_summon" ? (
            <SummonScreen
              summon={props.summon}
              onSummonLater={props.onSummonLater}
              onOpenKeyPermission={props.onOpenKeyPermission}
            />
          ) : (
            <BotsScreen
              bots={props.bots}
              litBotId={props.litBotId}
              applying={props.applying}
              applyError={props.applyError}
              onPickBot={props.onPickBot}
              onRetryApply={props.onRetryApply}
            />
          )}
        </div>
      </main>

      {step === "interview" || step === "pick" || step === "summary" ? (
        <Feed items={props.feed} live={live && step !== "summary"} />
      ) : null}
    </div>
  );
}
