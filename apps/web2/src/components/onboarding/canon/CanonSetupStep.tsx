/**
 * Step 4 · Auto-setup. Left: what the frontier model is doing, with real
 * finds on every line and an honest error + Try again when a read really
 * failed (a computer that can't read the setup yet is skipped calmly). Right: a short personal quiz that runs meanwhile (and a
 * nudge to connect a subscription the history shows in use).
 *
 * @module components/onboarding/canon/CanonSetupStep
 */
import {
  AlertCircleIcon,
  CheckIcon,
  CircleIcon,
  Loader2Icon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import { cn } from "../../../lib/utils";
import type {
  CanonAiFamily,
  CanonPhase,
  CanonQuizId,
  CanonQuizQuestion,
  CanonReadChipState,
  SubscriptionNudge,
} from "../../../uno2/onboarding/canon/canonFlow";
import { Input } from "../../ui/input";
import { ProviderLogo } from "../../uno2/AISourcesView";
import { PrimaryButton, QuietButton, TextAction, Uno2Section } from "../../uno2/uno2Layout";
import { CanonStepTitle } from "./CanonShell";

function PhaseIcon(props: { readonly state: CanonPhase["state"] }) {
  if (props.state === "running") {
    return <Loader2Icon className="size-4 animate-spin text-primary" aria-label="In progress" />;
  }
  if (props.state === "done") {
    return (
      <span
        className="grid size-4 place-items-center rounded-full bg-success/15 text-success"
        aria-label="Done"
      >
        <CheckIcon className="size-3" strokeWidth={3} />
      </span>
    );
  }
  if (props.state === "attention") {
    return <AlertCircleIcon className="size-4 text-warning" aria-label="Needs attention" />;
  }
  return <CircleIcon className="size-4 text-muted-foreground/40" aria-label="Waiting" />;
}

export interface CanonComputerChip {
  readonly id: string;
  readonly label: string;
  readonly state: CanonReadChipState;
}

export interface CanonQuizView {
  /** null = all answered. */
  readonly question: CanonQuizQuestion | null;
  readonly index: number;
  readonly total: number;
  readonly summary: readonly {
    readonly id: CanonQuizId;
    readonly label: string;
    readonly value: string;
  }[];
  /** The option currently picked for the shown question. */
  readonly picked: string | null;
}

function QuizCard(props: {
  readonly quiz: CanonQuizView;
  readonly onAnswer: (id: CanonQuizId, optionId: string | null, text?: string) => void;
  readonly onChange: (id: CanonQuizId) => void;
}) {
  const q = props.quiz.question;
  const [text, setText] = useState("");
  useEffect(() => setText(""), [q?.id]);

  if (!q) {
    return (
      <div className="flex flex-col gap-3 px-5 py-4" data-testid="canon-quiz-done">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <SparklesIcon className="size-4 text-primary" />
          Your bots will work this way
        </div>
        <dl className="flex flex-col gap-2">
          {props.quiz.summary.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3 text-[0.8125rem]">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-foreground">{row.value}</span>
                <TextAction onClick={() => props.onChange(row.id)}>Change</TextAction>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  const submitText = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    props.onAnswer(q.id, null, text.trim());
  };

  return (
    <div className="flex flex-col gap-3.5 px-5 py-4" data-testid={`canon-quiz-${q.id}`}>
      <div className="text-base font-semibold tracking-tight text-foreground">{q.title}</div>
      <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={q.title}>
        {q.options.map((option) => {
          const on = props.quiz.picked === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => props.onAnswer(q.id, option.id)}
              data-testid={`canon-quiz-option-${option.id}`}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors",
                on
                  ? "border-primary/60 bg-primary/8 text-foreground"
                  : "border-border bg-background hover:border-foreground/20 hover:bg-muted/40",
              )}
            >
              <span className="text-[0.8125rem] font-medium text-foreground">{option.label}</span>
              {option.hint ? (
                <span className="text-xs text-muted-foreground">{option.hint}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {q.allowText ? (
        <form onSubmit={submitText} className="flex items-center gap-2">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              q.options.length > 0 ? "Something else…" : "e.g. Launch the new pricing page"
            }
            aria-label="Your answer"
            data-testid="canon-quiz-text"
          />
          <QuietButton type="submit" disabled={!text.trim()}>
            Save
          </QuietButton>
        </form>
      ) : null}
    </div>
  );
}

function NudgeCard(props: {
  readonly nudge: SubscriptionNudge;
  readonly onConnect: (family: CanonAiFamily) => void;
  readonly onDismiss: (family: CanonAiFamily) => void;
}) {
  return (
    <div
      className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3.5"
      data-testid={`canon-nudge-${props.nudge.family}`}
    >
      <div className="flex items-start gap-3">
        <ProviderLogo family={props.nudge.family} />
        <p className="text-[0.8125rem] leading-snug text-foreground">{props.nudge.text}</p>
      </div>
      <div className="flex items-center justify-end gap-3">
        <TextAction onClick={() => props.onDismiss(props.nudge.family)}>Not now</TextAction>
        <PrimaryButton onClick={() => props.onConnect(props.nudge.family)}>Connect</PrimaryButton>
      </div>
    </div>
  );
}

export function CanonSetupStep(props: {
  readonly phases: readonly CanonPhase[];
  readonly computers: readonly CanonComputerChip[];
  /** Human sentences for every computer whose read really failed. */
  readonly failures: readonly string[];
  /** Nothing was read and a read failed: the run waits for Try again or Continue without it. */
  readonly blocked: boolean;
  readonly designError: string | null;
  readonly auditLine: string | null;
  readonly nudges: readonly SubscriptionNudge[];
  readonly quiz: CanonQuizView;
  readonly onAnswer: (id: CanonQuizId, optionId: string | null, text?: string) => void;
  readonly onChangeAnswer: (id: CanonQuizId) => void;
  readonly onRetry: () => void;
  readonly onContinueWithout: () => void;
  readonly onConnectNudge: (family: CanonAiFamily) => void;
  readonly onDismissNudge: (family: CanonAiFamily) => void;
}) {
  const problem = props.failures.length > 0 || props.designError !== null;
  return (
    <div className="flex flex-col gap-7" data-testid="canon-step-setup">
      <CanonStepTitle
        title="Setting up your workspace"
        lead="Uno reads how you already work and builds your team of bots. It takes up to 5 minutes. Answer a few questions meanwhile."
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-4">
          <Uno2Section label="Progress" testId="canon-setup-progress">
            {props.phases.map((phase) => (
              <div
                key={phase.id}
                className="flex items-start gap-3 px-5 py-3.5"
                data-testid={`canon-phase-${phase.id}`}
              >
                <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
                  <PhaseIcon state={phase.state} />
                </span>
                <div className="min-w-0">
                  <div
                    className={cn(
                      "text-sm font-medium",
                      phase.state === "waiting" ? "text-muted-foreground" : "text-foreground",
                    )}
                  >
                    {phase.title}
                  </div>
                  <div className="mt-0.5 text-[0.8125rem] leading-snug text-muted-foreground">
                    {phase.detail}
                  </div>
                </div>
              </div>
            ))}
          </Uno2Section>

          {problem ? (
            <div
              className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/8 px-4 py-3.5"
              role="alert"
              data-testid="canon-setup-error"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" />
                <div className="flex flex-col gap-1 text-[0.8125rem] leading-snug text-foreground">
                  {props.blocked ? (
                    <span className="font-medium">
                      Your setup isn’t empty, Uno just couldn’t read it yet.
                    </span>
                  ) : null}
                  {props.failures.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                  {props.designError ? <span>{props.designError}</span> : null}
                </div>
              </div>
              <div className="flex items-center justify-end gap-3">
                {props.blocked ? (
                  <TextAction
                    onClick={props.onContinueWithout}
                    data-testid="canon-continue-without"
                  >
                    Continue without it
                  </TextAction>
                ) : null}
                <QuietButton onClick={props.onRetry} data-testid="canon-retry">
                  <RotateCcwIcon />
                  Try again
                </QuietButton>
              </div>
            </div>
          ) : null}

          {props.computers.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-1.5 px-1 text-xs text-muted-foreground"
              data-testid="canon-read-from"
            >
              <span>Reading from</span>
              {props.computers.map((c) => (
                <span
                  key={c.id}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5",
                    c.state === "failed"
                      ? "border-warning/40 text-foreground"
                      : c.state === "skipped"
                        ? "border-border/60 text-muted-foreground/70"
                        : "border-border",
                  )}
                  {...(c.state === "skipped" ? { title: "Nothing to read here yet" } : {})}
                  data-testid={`canon-read-chip-${c.state}`}
                >
                  {c.state === "reading" ? (
                    <Loader2Icon className="size-3 animate-spin" />
                  ) : c.state === "read" ? (
                    <CheckIcon className="size-3 text-success" />
                  ) : c.state === "failed" ? (
                    <AlertCircleIcon className="size-3 text-warning" />
                  ) : null}
                  {c.label}
                </span>
              ))}
            </div>
          ) : null}

          <p className="flex items-start gap-2 px-1 text-xs leading-relaxed text-muted-foreground">
            <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0" />
            <span>
              Uno reads project folders and session titles, never the whole disk. No .env files,
              keys or passwords leave your computers; a bot asks for a key by name when a task needs
              it.
              {props.auditLine ? ` ${props.auditLine}` : ""}
            </span>
          </p>
        </div>

        <div className="flex flex-col gap-4">
          {props.nudges.map((nudge) => (
            <NudgeCard
              key={nudge.family}
              nudge={nudge}
              onConnect={props.onConnectNudge}
              onDismiss={props.onDismissNudge}
            />
          ))}
          <Uno2Section
            label="While you wait"
            aside={
              props.quiz.question ? (
                <span className="tabular-nums">
                  {props.quiz.index + 1} of {props.quiz.total}
                </span>
              ) : null
            }
            testId="canon-quiz"
          >
            <QuizCard quiz={props.quiz} onAnswer={props.onAnswer} onChange={props.onChangeAnswer} />
          </Uno2Section>
        </div>
      </div>
    </div>
  );
}
