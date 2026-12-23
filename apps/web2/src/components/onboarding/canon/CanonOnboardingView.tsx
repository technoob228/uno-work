/**
 * The canonical first-run setup as a pure view: everything it shows comes
 * in as props, so the container stays the only place with network and the
 * screens render the same on mocks (tests, screenshots).
 *
 * @module components/onboarding/canon/CanonOnboardingView
 */
import { ArrowRightIcon, Loader2Icon } from "lucide-react";
import type { ComponentProps } from "react";

import {
  CANON_STEPS,
  type CanonGateInput,
  type CanonStepId,
  aiStepHint,
  canLeaveStep,
  canonStepIndex,
  canReachStep,
} from "../../../uno2/onboarding/canon/canonFlow";
import { newBotsIn } from "../../../uno2/onboarding/teamDesign";
import { PrimaryButton } from "../../uno2/uno2Layout";
import { CanonAiStep } from "./CanonAiStep";
import { CanonComputersStep } from "./CanonComputersStep";
import { CanonConnectorsStep } from "./CanonConnectorsStep";
import { CanonSetupStep } from "./CanonSetupStep";
import { CanonShell } from "./CanonShell";
import { CanonTeamStep } from "./CanonTeamStep";

export interface CanonOnboardingViewProps {
  readonly step: CanonStepId;
  readonly desktop: boolean;
  readonly rerun: boolean;
  readonly gate: CanonGateInput;
  readonly onGo: (step: CanonStepId) => void;
  readonly onLater: () => void;
  readonly ai: ComponentProps<typeof CanonAiStep>;
  readonly computers: ComponentProps<typeof CanonComputersStep>;
  readonly connectors: ComponentProps<typeof CanonConnectorsStep>;
  readonly setup: ComponentProps<typeof CanonSetupStep> & { readonly designing: boolean };
  /** null until the setup produced a proposal. */
  readonly review: ComponentProps<typeof CanonTeamStep> | null;
}

function footerFor(props: CanonOnboardingViewProps): {
  readonly label: string | null;
  readonly hint: string | null;
  readonly busy: boolean;
} {
  switch (props.step) {
    case "ai":
      return {
        label: "Continue",
        hint: aiStepHint(props.ai.unoAi.state, props.gate.aiReady),
        busy: false,
      };
    case "computers":
      return { label: "Continue", hint: null, busy: false };
    case "connectors":
      return { label: "Start setup", hint: null, busy: false };
    case "setup":
      return props.gate.proposalReady
        ? { label: "See your bots", hint: null, busy: false }
        : {
            label: "See your bots",
            hint: props.setup.blocked ? "Try again, or continue without it" : null,
            busy: !props.setup.blocked && props.setup.designing,
          };
    case "review": {
      const review = props.review;
      if (!review) return { label: null, hint: null, busy: false };
      const count = newBotsIn(review.proposal.bots, review.existingBotNames).filter(
        (bot) => bot.is_main || review.selections.bots[bot.temp_id]?.included !== false,
      ).length;
      return {
        label: count === 0 ? "Finish" : `Create ${count} ${count === 1 ? "bot" : "bots"}`,
        hint: review.launching ? (review.applyProgress?.label ?? null) : null,
        busy: review.launching,
      };
    }
  }
}

export function CanonOnboardingView(props: CanonOnboardingViewProps) {
  const idx = canonStepIndex(props.step);
  const next = CANON_STEPS[idx + 1]?.id ?? null;
  const prev = idx > 0 ? CANON_STEPS[idx - 1]!.id : null;
  const footer = footerFor(props);
  const review = props.step === "review" ? props.review : null;
  const canContinue = review
    ? !review.launching && review.modelsLoading !== true
    : canLeaveStep(props.step, props.gate);

  return (
    <CanonShell
      step={props.step}
      canReach={(target) => canReachStep(target, props.gate)}
      onGo={props.onGo}
      desktop={props.desktop}
      rerun={props.rerun}
      onLater={props.onLater}
      onBack={prev && !(props.review?.launching ?? false) ? () => props.onGo(prev) : null}
      hint={footer.hint}
      wide={props.step === "setup"}
      primary={
        footer.label && (next || review) ? (
          <PrimaryButton
            disabled={!canContinue}
            onClick={() => (review ? review.onLaunch() : next ? props.onGo(next) : undefined)}
            data-testid={review ? "canon-launch" : "canon-continue"}
          >
            {footer.busy ? <Loader2Icon className="animate-spin" /> : null}
            {footer.label}
            {footer.busy ? null : <ArrowRightIcon />}
          </PrimaryButton>
        ) : null
      }
    >
      {props.step === "ai" ? (
        <CanonAiStep {...props.ai} />
      ) : props.step === "computers" ? (
        <CanonComputersStep {...props.computers} />
      ) : props.step === "connectors" ? (
        <CanonConnectorsStep {...props.connectors} />
      ) : props.step === "setup" ? (
        <CanonSetupStep {...props.setup} />
      ) : props.review ? (
        <CanonTeamStep {...props.review} />
      ) : null}
    </CanonShell>
  );
}
