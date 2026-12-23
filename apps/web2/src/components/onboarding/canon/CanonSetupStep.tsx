/**
 * The space is being set up. First a moment of calm, then a few questions made
 * from what was just found, one at a time; what goes on meanwhile is a quiet
 * line under the button. A read that really failed says so, with Try again.
 *
 * @module components/onboarding/canon/CanonSetupStep
 */
import { ArrowRightIcon, RotateCcwIcon } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { cn } from "../../../lib/utils";
import {
  type CanonQuestion,
  type CanonQuestionId,
  SKIP,
  type SetupFinds,
  type SetupScreen,
} from "../../../uno2/onboarding/canon/canonQuestions";
import { Kbd } from "../../ui/kbd";
import { PrimaryButton, QuietButton, TextAction } from "../../uno2/uno2Layout";
import { CanonScreen, CanonTitle } from "./CanonShell";

function Breath() {
  return (
    <span
      className="uno-onb-breathe mx-auto block size-2.5 rounded-full bg-primary"
      aria-hidden
    />
  );
}

/** What was found and what goes on now: a line, never a list to watch. */
export function CanonFinds(props: { readonly finds: SetupFinds }) {
  const { found, now } = props.finds;
  if (found.length === 0 && !now) return null;
  return (
    <span
      className="flex flex-wrap items-center justify-center gap-x-2 tabular-nums"
      aria-live="polite"
      data-testid="canon-finds"
    >
      {found.map((one) => (
        <span key={one} className="uno-onb-enter after:ml-2 after:content-['·'] last:after:hidden">
          {one}
        </span>
      ))}
      {now ? (
        <span key={now} className="uno-onb-enter">
          {now}
        </span>
      ) : null}
    </span>
  );
}

function CanonQuestionScreen(props: {
  readonly question: CanonQuestion;
  readonly onAnswer: (id: CanonQuestionId, value: string) => void;
}) {
  const { question } = props;
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("");
  const answered = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);

  const answer = (value: string) => {
    if (answered.current) return;
    answered.current = true;
    setPicked(value);
    props.onAnswer(question.id, value);
  };
  // 1…9 answer without the mouse.
  const answerRef = useRef(answer);
  answerRef.current = answer;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable], [role=dialog]")) return;
      const option = question.options[Number.parseInt(event.key, 10) - 1];
      if (!option) return;
      event.preventDefault();
      answerRef.current(option.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [question]);

  return (
    <CanonScreen testId={`canon-question-${question.id}`}>
      <CanonTitle title={question.prompt} lead={question.why} />
      {question.text ? (
        <form
          className="mx-auto flex w-full max-w-md items-center gap-2 rounded-2xl border border-border bg-card py-2 pr-2 pl-5 transition-colors focus-within:border-primary/60"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (text.trim()) answer(text);
          }}
        >
          <input
            ref={inputRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={question.text.placeholder}
            aria-label={question.prompt}
            maxLength={120}
            className="h-10 min-w-0 flex-1 bg-transparent text-base text-foreground caret-primary outline-none placeholder:text-muted-foreground"
            data-testid="canon-answer-text"
          />
          <PrimaryButton
            type="submit"
            disabled={!text.trim()}
            aria-label="Answer"
            className="size-10 rounded-xl px-0 [&_svg]:size-4"
            data-testid="canon-answer-send"
          >
            <ArrowRightIcon />
          </PrimaryButton>
        </form>
      ) : (
        <div
          className="mx-auto flex w-full max-w-md flex-col gap-2.5"
          role="group"
          aria-label={question.prompt}
        >
          {question.options.map((option, idx) => (
            <button
              key={option.id}
              type="button"
              onClick={() => answer(option.id)}
              data-testid={`canon-answer-${option.id}`}
              className={cn(
                "group flex min-h-14 w-full cursor-pointer items-center gap-3 rounded-2xl border px-5 py-3.5 text-left text-base transition-[background-color,border-color,scale] duration-200 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                picked === option.id
                  ? "border-primary bg-primary/10"
                  : "border-border bg-card hover:border-foreground/25",
              )}
            >
              <span className="min-w-0 flex-1 text-pretty">{option.label}</span>
              {option.hint ? (
                <span className="shrink-0 text-[0.8125rem] text-muted-foreground tabular-nums">
                  {option.hint}
                </span>
              ) : null}
              {question.options.length > 1 ? (
                <Kbd className="hidden shrink-0 sm:inline-flex">{idx + 1}</Kbd>
              ) : null}
            </button>
          ))}
        </div>
      )}
      <TextAction
        className="mx-auto px-3 py-1 text-[0.8125rem]"
        onClick={() => answer(SKIP)}
        data-testid="canon-answer-skip"
      >
        Skip
      </TextAction>
    </CanonScreen>
  );
}

export interface CanonSetupStepProps {
  readonly screen: SetupScreen;
  readonly finds: SetupFinds;
  /** Bots of their own: the space is there already, setup adds to it. */
  readonly hadBots: boolean;
  /** Human sentences for every computer whose read really failed. */
  readonly failures: readonly string[];
  readonly designError: string | null;
  readonly onAnswer: (id: CanonQuestionId, value: string) => void;
  readonly onRetry: () => void;
  /** Nobody is signed in to Uno: trying again won't help, signing in will. */
  readonly signIn?: { readonly onSignIn: () => void; readonly busy: boolean } | null;
  /** null when there is nothing to go on without: only Try again helps. */
  readonly onContinueWithout: (() => void) | null;
}

export function CanonSetupStep(props: CanonSetupStepProps) {
  const { screen } = props;
  switch (screen.kind) {
    case "question":
      return <CanonQuestionScreen question={screen.question} onAnswer={props.onAnswer} />;
    case "problem":
      if (props.signIn) {
        return (
          <CanonScreen testId="canon-setup-sign-in">
            <CanonTitle title="Sign in to Uno." lead="Your bots live in your Uno account." />
            <PrimaryButton
              onClick={props.signIn.onSignIn}
              disabled={props.signIn.busy}
              className="mx-auto h-11 min-w-60 rounded-xl text-[0.9375rem]"
              data-testid="canon-sign-in"
            >
              {props.signIn.busy ? "Waiting for the browser…" : "Sign in"}
            </PrimaryButton>
          </CanonScreen>
        );
      }
      return (
        <CanonScreen testId="canon-setup-error">
          <CanonTitle
            title={
              props.failures.length > 0
                ? "Uno couldn’t look at your work."
                : "Your bots didn’t come together."
            }
            lead={props.failures.length > 0 ? props.failures.join(" ") : props.designError}
          />
          <div className="flex flex-col items-center gap-5" role="alert">
            <QuietButton
              onClick={props.onRetry}
              className="h-11 min-w-60 rounded-xl text-[0.9375rem]"
              data-testid="canon-retry"
            >
              <RotateCcwIcon />
              Try again
            </QuietButton>
            {props.onContinueWithout ? (
              <TextAction
                onClick={props.onContinueWithout}
                className="text-[0.8125rem]"
                data-testid="canon-continue-without"
              >
                Continue without it
              </TextAction>
            ) : null}
          </div>
        </CanonScreen>
      );
    case "ready":
      return (
        <CanonScreen testId="canon-setup-ready">
          <CanonTitle
            title={props.hadBots ? "All set." : "Your space is ready."}
            lead={props.failures.length > 0 ? props.failures.join(" ") : null}
          />
          {props.failures.length > 0 ? (
            <TextAction
              onClick={props.onRetry}
              className="mx-auto text-[0.8125rem]"
              data-testid="canon-retry"
            >
              Try again
            </TextAction>
          ) : null}
        </CanonScreen>
      );
    case "waiting":
      return (
        <CanonScreen testId="canon-setup-waiting">
          <Breath />
          <CanonTitle title="Almost there." lead="Uno is putting your bots together." />
        </CanonScreen>
      );
    case "intro":
      return (
        <CanonScreen testId="canon-setup-intro">
          <Breath />
          <CanonTitle
            title={props.hadBots ? "Looking at what’s new." : "Setting up your space."}
            lead="Give it a minute. A few quick questions meanwhile, so it fits you better."
          />
        </CanonScreen>
      );
  }
}

/** The id of what is on the screen: a new one slides in. */
export const setupScreenId = (screen: SetupScreen): string =>
  screen.kind === "question" ? `setup:${screen.question.id}` : `setup:${screen.kind}`;
