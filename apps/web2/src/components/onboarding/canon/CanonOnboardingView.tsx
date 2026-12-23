/**
 * The canonical first-run setup as a pure view: everything it shows comes
 * in as props, so the container stays the only place with network and the
 * screens render the same on mocks (tests, screenshots).
 *
 * @module components/onboarding/canon/CanonOnboardingView
 */
import type { ComponentProps, ReactNode } from "react";

import {
  aiStepHint,
  CANON_STEPS,
  type CanonGateInput,
  type CanonStepId,
  canLeaveStep,
  canonStepIndex,
  canReachStep,
} from "../../../uno2/onboarding/canon/canonFlow";
import { CanonAiStep } from "./CanonAiStep";
import { CanonComputersStep } from "./CanonComputersStep";
import { CanonConnectorsStep } from "./CanonConnectorsStep";
import { CanonHelloStep } from "./CanonHelloStep";
import { CanonKeysStep } from "./CanonKeysStep";
import {
  CanonFinds,
  CanonSetupStep,
  type CanonSetupStepProps,
  setupScreenId,
} from "./CanonSetupStep";
import { CanonDots, CanonShell, type CanonShellPrimary } from "./CanonShell";
import { CanonStartStep, type CanonStartStepProps } from "./CanonStartStep";
import { CanonTeamStep, type CanonTeamStepProps } from "./CanonTeamStep";
import type { CanonKeysLesson } from "./useCanonKeys";

export interface CanonOnboardingViewProps {
  readonly step: CanonStepId;
  readonly desktop: boolean;
  readonly rerun: boolean;
  readonly gate: CanonGateInput;
  readonly onGo: (step: CanonStepId) => void;
  readonly onLater: () => void;
  /** What the account calls the person; null while it isn't known. */
  readonly name: string | null;
  readonly ai: ComponentProps<typeof CanonAiStep>;
  readonly computers: ComponentProps<typeof CanonComputersStep>;
  readonly connectors: ComponentProps<typeof CanonConnectorsStep>;
  readonly setup: CanonSetupStepProps & {
    /** The bots come up in a moment: a button here would only flash by. */
    readonly goesOn: boolean;
  };
  /** null until the setup produced a proposal. */
  readonly review: CanonTeamStepProps | null;
  /** Same: what will be done, shown before it is done. */
  readonly start: CanonStartStepProps | null;
  /** The bots are in: their keys, and then the first chat. */
  readonly keys: CanonKeysLesson | null;
}

interface Screen {
  /** A new id slides in. */
  readonly id: string;
  /** Short screens sit in the middle; lists always start at the same height. */
  readonly centered: boolean;
  readonly body: ReactNode;
  readonly primary: CanonShellPrimary | null;
  readonly hint: ReactNode;
}

function screenFor(props: CanonOnboardingViewProps): Screen {
  const { step, gate } = props;
  const next = CANON_STEPS[canonStepIndex(step) + 1]?.id ?? null;
  const go = (label: string): CanonShellPrimary => ({
    label,
    disabled: !canLeaveStep(step, gate),
    testId: "canon-continue",
    onPress: () => (next ? props.onGo(next) : undefined),
    onReturn: true,
  });

  if (props.keys) {
    const { step: lesson, button } = props.keys;
    return {
      id: `keys:${lesson.kind}`,
      centered: true,
      body: <CanonKeysStep {...lesson} />,
      primary: { ...button, disabled: false, testId: "canon-keys-next", onReturn: true },
      hint: null,
    };
  }

  switch (step) {
    case "hello":
      return {
        id: step,
        centered: true,
        body: <CanonHelloStep name={props.name} rerun={props.rerun} />,
        primary: go("Get started"),
        hint: null,
      };
    case "ai":
      return {
        id: step,
        centered: false,
        body: <CanonAiStep {...props.ai} />,
        primary: go("Continue"),
        hint: aiStepHint(props.ai.unoAi.state, gate.aiReady),
      };
    case "computers":
      return {
        id: step,
        centered: false,
        body: <CanonComputersStep {...props.computers} />,
        primary: go("Continue"),
        hint: null,
      };
    case "connectors":
      return {
        id: step,
        centered: false,
        body: <CanonConnectorsStep {...props.connectors} />,
        primary: go(props.rerun ? "Look at what’s new" : "Set up my space"),
        hint: null,
      };
    case "setup": {
      const { goesOn, ...setup } = props.setup;
      const { kind } = setup.screen;
      return {
        id: setupScreenId(setup.screen),
        centered: true,
        body: <CanonSetupStep {...setup} />,
        // Ready before the last answer: the person may go on, nobody has to finish the questions.
        primary: gate.proposalReady && !goesOn && kind !== "problem" ? go("Meet your bots") : null,
        hint:
          kind === "problem" || kind === "ready" ? null : gate.proposalReady ? (
            "Your bots are ready."
          ) : (
            <CanonFinds finds={setup.finds} />
          ),
      };
    }
    case "review":
      return {
        id: step,
        centered: true,
        body: props.review ? <CanonTeamStep {...props.review} /> : null,
        primary: props.review ? go("Continue") : null,
        hint: props.review ? "Open a bot to see or change what it does." : null,
      };
    case "start": {
      const { start } = props;
      const launching = start?.launching === true;
      return {
        id: launching ? "starting" : step,
        centered: true,
        body: start ? <CanonStartStep {...start} /> : null,
        primary:
          start && !launching
            ? {
                label: "Start",
                disabled: props.review?.modelsLoading === true,
                testId: "canon-launch",
                onPress: start.onLaunch,
                onReturn: false,
              }
            : null,
        hint: launching ? (start?.applyProgress?.label ?? null) : null,
      };
    }
  }
}

export function CanonOnboardingView(props: CanonOnboardingViewProps) {
  const screen = screenFor(props);
  const idx = canonStepIndex(props.step);
  const prev = idx > 0 ? CANON_STEPS[idx - 1]!.id : null;
  const launching = props.start?.launching === true;
  const settled = props.keys !== null;

  return (
    <CanonShell
      screen={screen.id}
      centered={screen.centered}
      desktop={props.desktop}
      dots={
        <CanonDots
          step={settled ? null : props.step}
          canReach={(target) => !launching && canReachStep(target, props.gate)}
          onGo={props.onGo}
        />
      }
      later={settled ? null : { label: props.rerun ? "Close" : "Later", onPress: props.onLater }}
      onBack={prev && !launching && !settled ? () => props.onGo(prev) : null}
      primary={screen.primary}
      hint={screen.hint}
    >
      {screen.body}
    </CanonShell>
  );
}
