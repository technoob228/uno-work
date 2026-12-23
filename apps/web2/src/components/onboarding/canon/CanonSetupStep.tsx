/**
 * Step 4 · Auto-setup: what the frontier model is doing, with real
 * finds on every line and an honest error + Try again when a read really
 * failed (a computer that can't read the setup yet is skipped calmly), and an
 * offer to connect a subscription the history shows in use. No question: the
 * bots show up by themselves once they are ready.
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
} from "lucide-react";

import { cn } from "../../../lib/utils";
import {
  type CanonAiFamily,
  type CanonPhase,
  type CanonReadChipState,
  type SubscriptionNudge,
  WHAT_SETUP_READS,
} from "../../../uno2/onboarding/canon/canonFlow";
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
  readonly nudges: readonly SubscriptionNudge[];
  readonly onRetry: () => void;
  readonly onContinueWithout: () => void;
  readonly onConnectNudge: (family: CanonAiFamily) => void;
  readonly onDismissNudge: (family: CanonAiFamily) => void;
}) {
  // A computer that can't be read yet is not news: it just isn't in the line.
  const computers = props.computers.filter((c) => c.state !== "skipped");
  const problem = props.failures.length > 0 || props.designError !== null;
  return (
    <div className="flex flex-col gap-7" data-testid="canon-step-setup">
      <CanonStepTitle
        title="Picking your bots"
        lead="Uno looks at your projects and chats to see which bots would help you."
      />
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

          {computers.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-1.5 px-1 text-xs text-muted-foreground"
              data-testid="canon-read-from"
            >
              <span>Reading from</span>
              {computers.map((c) => (
                <span
                  key={c.id}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5",
                    c.state === "failed"
                      ? "border-warning/40 text-foreground"
                      : "border-border",
                  )}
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
            <span data-testid="canon-what-it-reads">{WHAT_SETUP_READS}</span>
          </p>
        {props.nudges.map((nudge) => (
          <NudgeCard
            key={nudge.family}
            nudge={nudge}
            onConnect={props.onConnectNudge}
            onDismiss={props.onDismissNudge}
          />
        ))}
      </div>
    </div>
  );
}
